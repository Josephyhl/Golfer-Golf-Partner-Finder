import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { API, dateKey } from "../shared/contracts.js";
import { commands, openModeration } from "./admin.js";
import { createApp } from "./index.js";

const earlyToday = () => new Date(dateKey() + "T05:00:00-05:00");

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "golfer-safety-"));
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
  const password = "test pass 1";
  async function register(name) {
    const response = await call(API.register, { method: "POST", body: { name, email: name + "@example.test", password } });
    assert.equal(response.status, 201);
    return { cookie: response.cookie, email: name + "@example.test" };
  }
  const idOf = async (cookie) => {
    const home = await call(API.home, { cookie });
    return home.payload.profile;
  };
  return { call, register, password, database, idOf };
}

// Tomorrow, so it's still upcoming for the moderation commands, which use the real clock.
const round = { course: "Fresh Pond", date: dateKey(new Date(Date.now() + 86_400_000)), time: "14:15", holes: 9, spots: 2,
  note: "Walking" };

test("blocking hides rounds, messages and profiles both ways, and unblocking restores them", async (t) => {
  const { call, register } = await setup(t);
  const host = await register("Host");
  const other = await register("Other");
  const posted = await call(API.posts, { method: "POST", body: round, cookie: host.cookie });
  const postId = posted.payload.posts[0].id;
  const hostId = (await call(API.round(postId), { cookie: other.cookie })).payload.round.hostId;
  assert.equal((await call(API.join(postId), { method: "PUT", cookie: other.cookie })).status, 200);
  const otherHome = await call(API.thread(hostId), { method: "POST", body: { body: "See you there" }, cookie: other.cookie });
  assert.equal(otherHome.status, 201);
  const conversations = await call(API.messages, { cookie: host.cookie });
  const otherId = conversations.payload.conversations[0].golfer.id;

  assert.equal((await call(API.block(hostId), { method: "PUT", cookie: host.cookie })).status, 400);
  const blocked = await call(API.block(otherId), { method: "PUT", cookie: host.cookie });
  assert.equal(blocked.status, 200);
  assert.deepEqual(blocked.payload.profile.blocked.map((golfer) => golfer.id), [otherId]);
  // The blocked golfer left the host's round, and neither sees the other anywhere.
  assert.equal(blocked.payload.posts[0].available, 2);
  assert.equal((await call(API.home, { cookie: other.cookie })).payload.posts.length, 0);
  assert.equal((await call(API.round(postId), { cookie: other.cookie })).status, 404);
  assert.equal((await call(API.join(postId), { method: "PUT", cookie: other.cookie })).status, 404);
  assert.equal((await call(API.messages, { cookie: host.cookie })).payload.conversations.length, 0);
  assert.equal((await call(API.messages, { cookie: other.cookie })).payload.conversations.length, 0);
  assert.equal((await call(API.messages, { cookie: host.cookie })).payload.unread, 0);
  assert.equal((await call(API.thread(hostId), { cookie: other.cookie })).status, 404);
  assert.equal((await call(API.thread(hostId), { method: "POST", body: { body: "Hello?" }, cookie: other.cookie })).status, 403);
  assert.equal((await call(API.thread(otherId), { method: "POST", body: { body: "Hi" }, cookie: host.cookie })).status, 403);
  assert.equal((await call(API.golfer(hostId), { cookie: other.cookie })).status, 404);
  // The host can still open the profile they blocked, to unblock it.
  assert.equal((await call(API.golfer(otherId), { cookie: host.cookie })).payload.golfer.blockedByYou, true);

  const unblocked = await call(API.block(otherId), { method: "DELETE", cookie: host.cookie });
  assert.deepEqual(unblocked.payload.profile.blocked, []);
  assert.equal((await call(API.home, { cookie: other.cookie })).payload.posts.length, 1);
  assert.equal((await call(API.messages, { cookie: host.cookie })).payload.conversations.length, 1);
  assert.equal((await call(API.golfer(otherId), { cookie: host.cookie })).payload.golfer.blockedByYou, false);
});

test("reports keep a copy of what was reported, and suspending hides the golfer and signs them out", async (t) => {
  const { call, register, password, database } = await setup(t);
  const reporter = await register("Reporter");
  const spammer = await register("Spammer");
  const posted = await call(API.posts, { method: "POST", body: { ...round, note: "Buy cheap clubs" }, cookie: spammer.cookie });
  const postId = posted.payload.posts[0].id;
  const spammerId = (await call(API.round(postId), { cookie: reporter.cookie })).payload.round.hostId;
  await call(API.thread(spammerId), { method: "POST", body: { body: "Hi" }, cookie: reporter.cookie });
  const conversations = await call(API.messages, { cookie: spammer.cookie });
  const reporterId = conversations.payload.conversations[0].golfer.id;
  await call(API.thread(reporterId), { method: "POST", body: { body: "Visit my shop" }, cookie: spammer.cookie });

  const report = (body) => call(API.reports, { method: "POST", body, cookie: reporter.cookie });
  assert.equal((await report({ golfer: spammerId, reason: "rude" })).status, 400);
  assert.equal((await report({ golfer: reporterId, reason: "spam" })).status, 400);
  assert.equal((await report({ golfer: spammerId, reason: "spam", details: "x".repeat(501) })).status, 400);
  assert.equal((await call(API.reports, { method: "POST", body: { golfer: spammerId, reason: "spam" } })).status, 401);
  const roundReport = await report({ golfer: spammerId, post: postId, reason: "spam", details: "Selling clubs" });
  assert.equal(roundReport.status, 201);
  const chatReport = await report({ golfer: spammerId, conversation: true, reason: "spam" });
  assert.equal(chatReport.status, 201);

  const db = openModeration(database);
  t.after(() => db.close());
  assert.match(commands.reports(db), /Spammer \[golfer \d+, 2 reports\]/);
  const shown = commands.show(db, String(roundReport.payload.report));
  assert.match(shown, /Note: Buy cheap clubs/);
  assert.match(commands.show(db, String(chatReport.payload.report)), /Spammer: Visit my shop/);
  assert.match(commands.suspend(db, String(spammerId), "Spam"), /1 upcoming round\(s\) canceled, 2 report\(s\) resolved/);
  assert.equal(commands.reports(db), "No open reports.");

  assert.equal((await call(API.home, { cookie: spammer.cookie })).payload.profile, null);
  const login = await call(API.login, { method: "POST", body: { email: spammer.email, password } });
  assert.equal(login.status, 403);
  assert.equal((await call(API.golfer(spammerId), { cookie: reporter.cookie })).status, 404);
  assert.equal((await call(API.messages, { cookie: reporter.cookie })).payload.conversations.length, 0);
  commands.unsuspend(db, String(spammerId));
  assert.equal((await call(API.login, { method: "POST", body: { email: spammer.email, password } })).status, 200);
});

test("deleting an account needs the password, cancels hosted rounds and leaves no personal data", async (t) => {
  const { call, register, password, database } = await setup(t);
  const leaving = await register("Leaving");
  const player = await register("Player");
  await call(API.profile, { method: "PUT", cookie: leaving.cookie, body: { name: "Leaving", location: "Boston", skill: "Advanced", bio: "Hi there" } });
  const posted = await call(API.posts, { method: "POST", body: round, cookie: leaving.cookie });
  const postId = posted.payload.posts[0].id;
  const leavingId = (await call(API.round(postId), { cookie: player.cookie })).payload.round.hostId;
  await call(API.join(postId), { method: "PUT", cookie: player.cookie });
  await call(API.thread(leavingId), { method: "POST", body: { body: "Excited to play" }, cookie: player.cookie });
  await call(API.scores, { method: "POST", cookie: leaving.cookie, body: { course: "Fresh Pond", date: dateKey(), holes: 9, strokes: 45 } });

  assert.equal((await call(API.account, { method: "DELETE", body: { password: "wrong password" }, cookie: leaving.cookie })).status, 400);
  const deleted = await call(API.account, { method: "DELETE", body: { password }, cookie: leaving.cookie });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.payload.profile, null);
  assert.equal((await call(API.home, { cookie: leaving.cookie })).payload.profile, null);
  assert.equal((await call(API.login, { method: "POST", body: { email: leaving.email, password } })).status, 401);
  // The email is free again.
  assert.equal((await call(API.register, { method: "POST", body: { name: "Again", email: leaving.email, password } })).status, 201);

  // The round is gone; the player got a notice, and the old messages are gone.
  const home = await call(API.home, { cookie: player.cookie });
  assert.equal(home.payload.posts.length, 0);
  const thread = await call(API.thread(leavingId), { cookie: player.cookie });
  assert.equal(thread.payload.golfer.name, "Deleted golfer");
  assert.equal(thread.payload.canSend, false);
  assert.deepEqual(thread.payload.messages.map((message) => message.kind), ["notice"]);
  assert.match(thread.payload.messages[0].body, /canceled because the host deleted their account/);
  assert.equal((await call(API.golfer(leavingId), { cookie: player.cookie })).status, 404);

  const db = openModeration(database);
  t.after(() => db.close());
  const row = db.prepare("SELECT email, name, bio, location, password FROM users WHERE id = ?").get(leavingId);
  assert.deepEqual({ ...row }, { email: "deleted-" + leavingId + "@deleted.invalid", name: "Deleted golfer", bio: "", location: "", password: "" });
  for (const table of ["scores", "sessions", "photos"]) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(leavingId).n, 0);
  }
});
