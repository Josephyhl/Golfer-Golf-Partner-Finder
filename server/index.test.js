import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { API, dateKey } from "../shared/contracts.js";
import { createApp } from "./index.js";

test("accounts share posts, reserve one spot, and keep scores private across restarts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const database = join(directory, "test.sqlite");
  let server;
  let base;
  async function start() {
    server = createApp({ database });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port;
  }
  async function stop() {
    if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });
  await start();

  async function call(path, { method = "GET", body, cookie, origin } = {}) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return {
      status: response.status,
      payload: await response.json(),
      cookie: response.headers.get("Set-Cookie")?.split(";")[0],
    };
  }

  const password = "1";
  async function register(name) {
    const response = await call(API.register, { method: "POST",
      body: { name, email: name + "@example.test", password } });
    assert.equal(response.status, 201);
    assert.equal(response.payload.profile.name, name);
    assert.ok(response.cookie);
    return response.cookie;
  }

  const host = await register("Host");
  const player = await register("Player");
  const third = await register("Third");
  const updated = await call(API.profile, {method: "PUT", cookie: host, body: {
    name: "Boston Golfer", location: "Boston", skill: "Intermediate", bio: "Weekend rounds",
  }});
  assert.equal(updated.payload.profile.name, "Boston Golfer");
  const publication = {
    course: "Fresh Pond", date: dateKey(),
    time: "14:15", holes: 9, spots: 1, note: "Happy to walk",
  };
  assert.equal((await call(API.posts, { method: "POST", body: { ...publication, time: "14:20" }, cookie: host })).status, 400);
  assert.equal((await call(API.posts, { method: "POST", body: publication })).status, 401);
  assert.equal((await call(API.posts, { method: "POST", body: publication, cookie: host,
    origin: "https://example.test" })).status, 403);
  const posted = await call(API.posts, { method: "POST", body: publication, cookie: host, origin: base });
  assert.equal(posted.status, 201);
  const post = posted.payload.posts[0];
  const read = await call(API.home, { cookie: player });
  assert.equal(read.payload.posts[0].host, "Boston Golfer");
  assert.equal(read.payload.posts[0].own, 0);

  const membership = API.join(post.id);
  const entrants = [player, third];
  const joins = await Promise.all(entrants.map((cookie) => call(membership, { method: "PUT", cookie })));
  assert.deepEqual(joins.map((response) => response.status).sort(), [200, 409]);
  const winner = entrants[joins.findIndex((response) => response.status === 200)];
  assert.equal((await call(membership, { method: "PUT", cookie: winner })).status, 200);
  assert.equal((await call(API.home)).payload.posts[0].available, 0);
  assert.equal((await call(membership, { method: "DELETE", cookie: winner })).payload.posts[0].available, 1);

  for (const [course, date, holes, strokes] of [
    ["Fresh Pond", "2025-09-01", 9, 46],
    ["George Wright", "2025-10-01", 18, 92],
    ["Newton Commonwealth", "2025-08-01", 9, 48],
    ["fresh pond", "2025-07-01", 9, 44],
    ["Brookline", "2025-06-01", 9, 46],
    ["Pine Meadows", "2025-05-01", 9, 46],
    ["Sandy Burr", "2025-04-01", 9, 46],
  ]) {
    assert.equal((await call(API.scores, { method: "POST", cookie: host,
      body: { course, date, holes, strokes } })).status, 201);
  }
  const scores = (await call(API.home, { cookie: host })).payload.scores;
  assert.equal(scores.recent.course, "George Wright");
  assert.deepEqual(scores.recentRounds.map(({ course }) => course), [
    "George Wright", "Fresh Pond", "Newton Commonwealth", "fresh pond", "Brookline",
  ]);
  assert.deepEqual(scores.averages, { 9: { count: 6, average: 46 }, 18: { count: 1, average: 92 } });
  assert.deepEqual(scores.topCourses, [
    { course: "Fresh Pond", count: 2, best: { holes: 9, strokes: 44 } },
    { course: "George Wright", count: 1, best: { holes: 18, strokes: 92 } },
    { course: "Newton Commonwealth", count: 1, best: { holes: 9, strokes: 48 } },
    { course: "Brookline", count: 1, best: { holes: 9, strokes: 46 } },
    { course: "Pine Meadows", count: 1, best: { holes: 9, strokes: 46 } },
  ]);
  const playerScores = (await call(API.home, { cookie: player })).payload.scores;
  assert.equal(playerScores.recent, null);
  assert.deepEqual(playerScores.recentRounds, []);
  assert.deepEqual(playerScores.topCourses, []);
  assert.equal((await call(API.home)).payload.scores, null);

  await stop();
  await start();
  const restored = (await call(API.home, { cookie: host })).payload;
  assert.equal(restored.profile.name, "Boston Golfer");
  assert.equal(restored.posts[0].id, post.id);
  assert.deepEqual(restored.scores, scores);
  assert.equal((await call(API.logout, { method: "POST", cookie: host })).status, 200);
  assert.equal((await call(API.home, { cookie: host })).payload.profile, null);
  const login = await call(API.login, { method: "POST", body: { email: "host@example.test", password } });
  assert.equal(login.payload.profile.name, "Boston Golfer");
  assert.notEqual(login.cookie, host);
});

test("nearby courses need an account, use the seed, fetch new areas once, and sort by distance", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const lookups = [];
  const server = createApp({ database: join(directory, "test.sqlite"), courseSource: async (cell) => {
    lookups.push(cell);
    if (cell.west < -110) throw new Error("offline");
    return [
      { id: "way/1", name: "Far Links", lat: 40.2, lng: -100.06 },
      { id: "way/2", name: "Near Park", lat: 40.11, lng: -100.06 },
      { id: "way/3", name: "near park", lat: 40.111, lng: -100.06 },
      { id: "way/4", name: "", lat: 40.1, lng: -100.06 },
    ];
  } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const query = API.courses + "?lat=40.1&lng=-100.06";
  assert.equal((await fetch(base + query)).status, 401);
  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Map", email: "map@example.test", password: "1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  const get = (path) => fetch(base + path, { headers: { Cookie: cookie } });
  assert.equal((await get(API.courses + "?lat=95&lng=0")).status, 400);
  assert.equal((await get(API.courses + "?lat=42")).status, 400);
  const boston = await (await get(API.courses + "?lat=42.3601&lng=-71.0589")).json();
  assert.ok(boston.courses.length > 10);
  assert.ok(boston.courses.every((course, i, all) => i === 0 || all[i - 1].km <= course.km));
  assert.equal(lookups.length, 0);
  const { courses } = await (await get(query)).json();
  assert.deepEqual(courses.map(({ name }) => name), ["Near Park", "Far Links"]);
  const fetched = lookups.length;
  assert.ok(fetched >= 1);
  await get(query);
  assert.equal(lookups.length, fetched);
  assert.equal((await get(API.courses + "?lat=40.1&lng=-119.8")).status, 502);
});
