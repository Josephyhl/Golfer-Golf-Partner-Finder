import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { API, dateKey } from "../shared/contracts.js";
import { openDatabase } from "./data.js";
import { removeOldWorlds } from "./demo.js";
import { createApp } from "./index.js";

const earlyToday = () => new Date(dateKey() + "T05:00:00-05:00");

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "golfer-demo-"));
  const database = join(directory, "test.sqlite");
  const server = createApp({ database, clock: earlyToday });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, payload: await response.json(), cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
  }
  return { call, database };
}

test("the demo signs you into a filled-in world of your own", async (t) => {
  const { call } = await setup(t);
  const demo = await call(API.demo, { method: "POST" });
  assert.equal(demo.status, 201);
  const { profile, posts, played, scores } = demo.payload;
  assert.equal(profile.demo, true);
  assert.equal(profile.email, null);
  assert.equal(profile.name, "Jordan Lee");
  assert.equal(profile.unread, 2);
  assert.equal(posts.length, 6);
  assert.equal(posts.filter((post) => post.own).length, 1);
  assert.equal(posts.filter((post) => post.joined).length, 1);
  assert.ok(posts.every((post) => typeof post.lat === "number"));
  assert.equal(played.length, 3);
  assert.equal(played[0].score, null);
  assert.equal(scores.total, 8);

  const { conversations } = (await call(API.messages, { cookie: demo.cookie })).payload;
  assert.equal(conversations.length, 3);
  const sam = conversations.find((item) => item.golfer.name === "Sam Rivera");
  assert.equal(sam.canSend, true);
  const reply = await call(API.thread(sam.golfer.id), { method: "POST", cookie: demo.cookie, body: { body: "See you there!" } });
  assert.equal(reply.status, 201);
  const golfer = await call(API.golfer(sam.golfer.id), { cookie: demo.cookie });
  assert.equal(golfer.status, 200);
  assert.ok(golfer.payload.scores.total > 0);
});

test("demo worlds and real golfers never see each other", async (t) => {
  const { call } = await setup(t);
  const real = await call(API.register, { method: "POST",
    body: { name: "Real", email: "real@example.test", password: "test pass 1" } });
  const tomorrow = dateKey(new Date(earlyToday().getTime() + 86_400_000));
  const realPost = await call(API.posts, { method: "POST", cookie: real.cookie,
    body: { course: "Fresh Pond Golf Course", date: tomorrow, time: "09:00", holes: 9, spots: 2, note: "" } });
  assert.equal(realPost.status, 201);

  const first = await call(API.demo, { method: "POST" });
  const second = await call(API.demo, { method: "POST" });
  // Each demo visitor sees only their own world's six rounds, not the real round.
  for (const demo of [first, second]) {
    const { posts } = demo.payload;
    assert.equal(posts.length, 6);
    assert.ok(posts.every((post) => post.host !== "Real"));
  }
  const firstIds = new Set(first.payload.posts.map((post) => post.id));
  assert.ok(second.payload.posts.every((post) => !firstIds.has(post.id)));

  // Guests and real golfers see only the real round.
  assert.equal((await call(API.home)).payload.posts.length, 1);
  assert.equal((await call(API.home, { cookie: real.cookie })).payload.posts.length, 1);

  const { conversations } = (await call(API.messages, { cookie: first.cookie })).payload;
  const maya = conversations.find((item) => item.golfer.name === "Maya Chen").golfer.id;
  assert.equal((await call(API.golfer(maya), { cookie: real.cookie })).status, 404);
  assert.equal((await call(API.thread(maya), { method: "POST", cookie: real.cookie, body: { body: "Hi" } })).status, 403);
  assert.equal((await call(API.golfer(maya), { cookie: second.cookie })).status, 404);
  assert.equal((await call(API.join(first.payload.posts[0].id), { method: "PUT", cookie: real.cookie })).status, 404);
  assert.equal((await call(API.block(maya), { method: "PUT", cookie: real.cookie })).status, 404);
});

test("demo accounts can't change the password, delete the account or file reports", async (t) => {
  const { call } = await setup(t);
  const demo = await call(API.demo, { method: "POST" });
  const blocked = [
    [API.password, "PUT", { current: "", password: "new password 1" }],
    [API.account, "DELETE", { password: "" }],
    [API.reports, "POST", { golfer: 1, reason: "spam", details: "" }],
  ];
  for (const [path, method, body] of blocked) {
    const response = await call(path, { method, body, cookie: demo.cookie });
    assert.equal(response.status, 403, path);
    assert.match(response.payload.error, /demo/);
  }
  // Signing out ends the demo: there's no password to sign back in with.
  await call(API.logout, { method: "POST", cookie: demo.cookie });
  assert.equal((await call(API.home, { cookie: demo.cookie })).payload.profile, null);
});

test("demo worlds are removed after a day, leaving nothing behind", async (t) => {
  const { call, database } = await setup(t);
  const real = await call(API.register, { method: "POST",
    body: { name: "Real", email: "real@example.test", password: "test pass 1" } });
  const demo = await call(API.demo, { method: "POST" });
  assert.equal(demo.status, 201);
  const db = openDatabase(database);
  t.after(() => db.close());
  const count = (sql) => db.prepare(sql).get().n;
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE world > 0"), 5);
  assert.equal(removeOldWorlds(db, earlyToday().getTime() + 23 * 3_600_000), 0);
  assert.equal(removeOldWorlds(db, earlyToday().getTime() + 25 * 3_600_000), 1);
  for (const table of ["posts", "messages", "scores", "photos", "memberships", "demo_worlds"]) {
    assert.equal(count("SELECT COUNT(*) AS n FROM " + table), 0, table);
  }
  assert.equal(count("SELECT COUNT(*) AS n FROM users"), 1);
  assert.equal((await call(API.home, { cookie: demo.cookie })).payload.profile, null);
  assert.equal((await call(API.home, { cookie: real.cookie })).payload.profile.name, "Real");
});
