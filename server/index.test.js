import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { API, bagCount, dateKey, emptyBag, ironRange } from "../shared/contracts.js";
import { createApp } from "./index.js";

// Tests that post rounds for today run at 5 AM Eastern, so those tee times are still ahead.
const earlyToday = () => new Date(dateKey() + "T05:00:00-05:00");

test("accounts share posts, reserve one spot, and keep scores private across restarts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const database = join(directory, "test.sqlite");
  let server;
  let base;
  async function start() {
    server = createApp({ database, clock: earlyToday });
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

  const password = "test pass 1";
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

test("guests see stored courses only; signed-in golfers fetch new areas once, sorted by distance", async (t) => {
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
  // Guests never trigger a download: an unknown area is empty, the bundled Boston seed works.
  assert.deepEqual(await (await fetch(base + query)).json(), { courses: [], missing: 4 });
  assert.ok((await (await fetch(base + API.courses + "?lat=42.3601&lng=-71.0589")).json()).courses.length > 10);
  assert.equal(lookups.length, 0);
  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Map", email: "map@example.test", password: "test pass 1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  const get = (path) => fetch(base + path, { headers: { Cookie: cookie } });
  assert.equal((await get(API.courses + "?lat=95&lng=0")).status, 400);
  assert.equal((await get(API.courses + "?lat=42")).status, 400);
  const boston = await (await get(API.courses + "?lat=42.3601&lng=-71.0589")).json();
  assert.ok(boston.courses.length > 10);
  assert.ok(boston.courses.every((course, i, all) => i === 0 || all[i - 1].km <= course.km));
  assert.equal(lookups.length, 0);
  const { courses, missing } = await (await get(query)).json();
  assert.deepEqual(courses.map(({ name }) => name), ["Near Park", "Far Links"]);
  assert.equal(missing, 0);
  // The four map cells around the point are looked up with one combined query.
  const fetched = lookups.length;
  assert.equal(fetched, 1);
  assert.deepEqual(lookups[0], { south: 39.5, west: -100.5, north: 40.5, east: -99.5 });
  await get(query);
  assert.equal(lookups.length, fetched);
  // Once stored, guests see the area too.
  assert.equal((await (await fetch(base + query)).json()).courses.length, 2);
  // A wider radius covers every cell in the box (capped at 60 km) in one more query.
  assert.equal((await (await get(query + "&radius=500")).json()).missing, 0);
  assert.equal(lookups.length, fetched + 1);
  assert.deepEqual(lookups.at(-1), { south: 39.5, west: -101, north: 41, east: -99 });
  assert.equal((await get(API.courses + "?lat=40.1&lng=-119.8")).status, 502);
});

test("round details show the course location, members to signed-in golfers, and golfer profiles", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const server = createApp({ database: join(directory, "test.sqlite"), courseSource: async () => [], clock: earlyToday });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, payload: await response.json(), cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
  }
  async function register(name) {
    return (await call(API.register, { method: "POST", body: { name, email: name + "@example.test", password: "test pass 1" } })).cookie;
  }
  const host = await register("Hosty");
  const player = await register("Playa");
  const round = { course: "Fresh Pond Golf Course", date: dateKey(), time: "09:00", holes: 18, spots: 2, note: "" };
  assert.equal((await call(API.posts, { method: "POST", cookie: host, body: { ...round, lat: 95, lng: 0 } })).status, 400);
  const pinned = (await call(API.posts, { method: "POST", cookie: host, body: { ...round, lat: 42.3857, lng: -71.1555 } }))
    .payload.posts[0];
  const typed = (await call(API.posts, { method: "POST", cookie: host, body: { ...round, course: "Nowhere Links" } }))
    .payload.posts.find((post) => post.course === "Nowhere Links");
  await call(API.join(pinned.id), { method: "PUT", cookie: player });

  const guest = (await call(API.round(pinned.id))).payload;
  assert.equal(guest.round.course, "Fresh Pond Golf Course");
  assert.equal(guest.round.lat, 42.3857);
  assert.equal(guest.members, null);
  const seen = (await call(API.round(pinned.id), { cookie: player })).payload;
  assert.deepEqual(seen.members.map(({ name, host: isHost, you }) => [name, isHost, you]),
    [["Hosty", true, false], ["Playa", false, true]]);
  assert.equal(seen.round.joined, 1);
  assert.equal(seen.round.available, 1);
  assert.equal((await call(API.round(typed.id))).payload.round.lat, null);
  // The home feed carries positions for the map: saved, looked up by name (seeded course), or none.
  const named = (await call(API.posts, { method: "POST", cookie: host, body: { ...round, course: "fresh pond golf course" } }))
    .payload.posts.find((post) => post.course === "fresh pond golf course");
  const feed = (await call(API.home)).payload.posts;
  assert.deepEqual([pinned, named, typed].map(({ id }) => feed.find((post) => post.id === id)).map(({ lat }) => typeof lat),
    ["number", "number", "object"]);
  assert.equal((await call(API.round(9999))).status, 404);

  const hostId = seen.members[0].id;
  assert.equal((await call(API.golfer(hostId))).status, 401);
  const profile = (await call(API.golfer(hostId), { cookie: player })).payload.golfer;
  assert.deepEqual(Object.keys(profile).sort(), ["avatar", "bag", "bio", "blockedByYou", "cover", "id", "location", "name", "roundsPlayed", "skill"]);
  assert.equal(profile.name, "Hosty");
  // Your own email is in your home data (for Settings) but never in another golfer's profile.
  assert.equal((await call(API.home, { cookie: player })).payload.profile.email.toLowerCase(), "playa@example.test");
  assert.ok(!("email" in profile));
  assert.equal((await call(API.golfer(9999), { cookie: player })).status, 404);
});

test("golfers can upload, see and remove photos; demo seed only fills test accounts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const database = join(directory, "test.sqlite");
  const server = createApp({ database, courseSource: async () => [] });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Pic", email: "pic@example.test", password: "test pass 1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  const real = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Real", email: "real@example.com", password: "test pass 1" }) });
  const realCookie = real.headers.get("Set-Cookie").split(";")[0];
  const put = (kind, body, type = "image/png") => fetch(base + API.photo(kind), {
    method: "PUT", headers: { Cookie: cookie, "Content-Type": type }, body });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);

  assert.equal((await fetch(base + API.photo("avatar"), { method: "PUT", body: png })).status, 401);
  assert.equal((await put("avatar", Buffer.from("not an image"))).status, 415);
  assert.equal((await put("avatar", Buffer.alloc(1_600_000))).status, 413);
  const uploaded = await (await put("avatar", png)).json();
  assert.match(uploaded.profile.avatar, /^\/api\/golfers\/\d+\/avatar\?v=\d+$/);
  assert.equal(uploaded.profile.cover, null);
  const served = await fetch(base + uploaded.profile.avatar);
  assert.equal(served.headers.get("Content-Type"), "image/png");
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
  const removed = await (await fetch(base + API.photo("avatar"), { method: "DELETE", headers: { Cookie: cookie } })).json();
  assert.equal(removed.profile.avatar, null);
  assert.equal((await fetch(base + uploaded.profile.avatar)).status, 404);

  const { openDatabase } = await import("./data.js");
  const { seedDemo } = await import("./seed-demo.js");
  const db = openDatabase(database);
  assert.equal(seedDemo(db), 1);
  db.close();
  const pic = await (await fetch(base + API.home, { headers: { Cookie: cookie } })).json();
  assert.ok(pic.profile.avatar && pic.profile.cover && pic.profile.bio);
  assert.equal(pic.scores.total, 8);
  const golfer = await (await fetch(base + API.golfer(Number(pic.profile.avatar.split("/")[3])), { headers: { Cookie: realCookie } })).json();
  assert.equal(golfer.scores.total, 8);
  assert.equal(golfer.scores.recentRounds.length, 5);
  const untouched = await (await fetch(base + API.home, { headers: { Cookie: realCookie } })).json();
  assert.equal(untouched.profile.bio, "");
  assert.equal(untouched.profile.avatar, null);
  assert.equal(untouched.scores.total, 0);
});

test("golfers save a bag of up to 14 clubs, shown on their golfer profile", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const server = createApp({ database: join(directory, "test.sqlite"), courseSource: async () => [], clock: earlyToday });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const register = async (name) => (await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email: name + "@example.test", password: "test pass 1" }) })).headers.get("Set-Cookie").split(";")[0];
  const owner = await register("Owner");
  const viewer = await register("Viewer");
  const putBag = (bag) => fetch(base + API.bag, { method: "PUT", headers: { Cookie: owner, "Content-Type": "application/json" },
    body: JSON.stringify(bag) });

  const fresh = await (await fetch(base + API.home, { headers: { Cookie: owner } })).json();
  assert.deepEqual(fresh.profile.bag, emptyBag());
  const bag = {
    woods: [{ club: "3W", brand: "Ping", model: "G430" }, { club: "Driver", brand: " Ping ", model: "G430 Max" }],
    hybrids: [{ club: "4H", brand: "", model: "" }],
    irons: { clubs: ["PW", "5", "6", "7", "8", "9"], brand: "Titleist", model: "T150" },
    wedges: [{ loft: 56, brand: "Vokey", model: "SM10" }, { loft: 50, brand: "Vokey", model: "SM10" }],
    putter: { brand: "Odyssey", model: "#7" },
  };
  const saved = await (await putBag(bag)).json();
  assert.deepEqual(saved.profile.bag.woods.map(({ club, brand }) => club + " " + brand), ["Driver Ping", "3W Ping"]);
  assert.deepEqual(saved.profile.bag.irons.clubs, ["5", "6", "7", "8", "9", "PW"]);
  assert.deepEqual(saved.profile.bag.wedges.map(({ loft }) => loft), [50, 56]);
  assert.equal(bagCount(saved.profile.bag), 12);
  assert.equal(ironRange(saved.profile.bag.irons.clubs), "5–PW");
  assert.equal(ironRange(["4", "6", "7", "8"]), "4, 6–8");

  assert.equal((await putBag({ ...bag, woods: [bag.woods[0], bag.woods[0]] })).status, 400);
  assert.equal((await putBag({ ...bag, wedges: [{ loft: 57 }] })).status, 400);
  const tooMany = await putBag({ ...bag, hybrids: [{ club: "3H" }, { club: "4H" }, { club: "5H" }, { club: "6H" }] });
  assert.equal(tooMany.status, 400);
  assert.match((await tooMany.json()).error, /14 clubs/);

  const home = await (await fetch(base + API.home, { headers: { Cookie: viewer } })).json();
  assert.deepEqual(home.profile.bag, emptyBag());
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(directory, "test.sqlite"), { readOnly: true });
  const id = db.prepare("SELECT id FROM users WHERE name = 'Owner'").get().id;
  db.close();
  const profile = await (await fetch(base + API.golfer(id), { headers: { Cookie: viewer } })).json();
  assert.deepEqual(profile.golfer.bag, saved.profile.bag);
});

test("messages: one message until the other golfer replies, unread counts and conversations", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const server = createApp({ database: join(directory, "test.sqlite"), courseSource: async () => [], clock: earlyToday });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, payload: await response.json(), cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
  }
  const register = async (name) =>
    (await call(API.register, { method: "POST", body: { name, email: name + "@example.test", password: "test pass 1" } })).cookie;
  const host = await register("Host");
  const guest = await register("Guest");
  const other = await register("Other");
  const post = (await call(API.posts, { method: "POST", cookie: host,
    body: { course: "Fresh Pond", date: dateKey(), time: "10:00", holes: 9, spots: 2, note: "" } })).payload.posts[0];
  const { hostId } = (await call(API.round(post.id))).payload.round;

  assert.equal((await call(API.thread(hostId), { method: "POST", body: { body: "hi" } })).status, 401);
  assert.equal((await call(API.thread(hostId), { method: "POST", cookie: host, body: { body: "me" } })).status, 400);
  assert.equal((await call(API.thread(hostId), { method: "POST", cookie: guest, body: { body: "  " } })).status, 400);
  assert.equal((await call(API.thread(9999), { method: "POST", cookie: guest, body: { body: "hi" } })).status, 404);

  const first = await call(API.thread(hostId), { method: "POST", cookie: guest, body: { body: "Room for one more?", postId: post.id } });
  assert.equal(first.status, 201);
  assert.equal(first.payload.canSend, false);
  assert.deepEqual(first.payload.messages.map(({ body, fromMe }) => [body, fromMe]), [["Room for one more?", true]]);
  assert.equal(first.payload.messages[0].post.course, "Fresh Pond");
  const blocked = await call(API.thread(hostId), { method: "POST", cookie: guest, body: { body: "Hello??" } });
  assert.equal(blocked.status, 409);
  assert.match(blocked.payload.error, /Until Host replies, you can send only one message/);

  assert.equal((await call(API.home, { cookie: host })).payload.profile.unread, 1);
  const inbox = (await call(API.messages, { cookie: host })).payload;
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.conversations[0].golfer.name, "Guest");
  assert.equal(inbox.conversations[0].canSend, true);
  const guestId = inbox.conversations[0].golfer.id;
  const read = (await call(API.thread(guestId), { cookie: host })).payload;
  assert.equal(read.messages[0].fromMe, false);
  assert.equal(read.unread, 0);
  assert.equal((await call(API.thread(guestId), { method: "POST", cookie: host, body: { body: "Yes, join!" } })).status, 201);

  const opened = (await call(API.thread(hostId), { cookie: guest })).payload;
  assert.equal(opened.canSend, true);
  assert.equal((await call(API.thread(hostId), { method: "POST", cookie: guest, body: { body: "Great" } })).status, 201);
  assert.equal((await call(API.thread(hostId), { method: "POST", cookie: guest, body: { body: "See you" } })).status, 201);
  const thread = (await call(API.thread(guestId), { cookie: host })).payload;
  assert.deepEqual(thread.messages.map(({ body }) => body), ["Room for one more?", "Yes, join!", "Great", "See you"]);
  assert.equal((await call(API.messages, { cookie: other })).payload.conversations.length, 0);
  assert.equal((await call(API.thread(guestId), { cookie: other })).payload.messages.length, 0);
});

test("regions are looked up once per town, cached, and never fetched for guests", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const lookups = [];
  const server = createApp({ database: join(directory, "test.sqlite"), regionSource: async (point) => {
    lookups.push(point);
    if (point.lat > 60) throw new Error("offline");
    return point.lat > 40 ? "MA" : "";
  } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const region = async (query, cookie) =>
    (await (await fetch(base + API.region + query, { headers: cookie ? { Cookie: cookie } : {} })).json()).region;
  assert.equal(await region("?lat=42.3661&lng=-71.1043"), null);
  assert.equal(lookups.length, 0);
  assert.equal((await fetch(base + API.region + "?lat=95&lng=0")).status, 400);
  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Region", email: "region@example.test", password: "test pass 1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  assert.equal(await region("?lat=42.3661&lng=-71.1043", cookie), "MA");
  // Rounded to about 1 km, so nearby points share the stored answer.
  assert.equal(await region("?lat=42.3698&lng=-71.1038", cookie), "MA");
  assert.deepEqual(lookups, [{ lat: 42.37, lng: -71.1 }]);
  assert.equal(await region("?lat=42.3661&lng=-71.1043"), "MA");
  assert.equal(await region("?lat=30&lng=10", cookie), null);
  // A failed lookup is not stored, so it is tried again later.
  assert.equal(await region("?lat=61&lng=10", cookie), null);
  assert.equal(await region("?lat=61&lng=10", cookie), null);
  assert.equal(lookups.length, 4);
});

test("changing your password checks the current one and signs out other devices", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const server = createApp({ database: join(directory, "test.sqlite") });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = { ...(body && { "Content-Type": "application/json" }), ...(cookie && { Cookie: cookie }) };
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, payload: await response.json(), cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
  }
  const email = "pw@example.test";
  const first = "old secret 1";
  const laptop = (await call(API.register, { method: "POST", body: { name: "Pat", email, password: first } })).cookie;
  const phone = (await call(API.login, { method: "POST", body: { email, password: first } })).cookie;
  const change = (body, cookie = laptop) => call(API.password, { method: "PUT", body, cookie });

  assert.equal((await call(API.password, { method: "PUT", body: { current: first, password: "new secret 2" } })).status, 401);
  const wrong = await change({ current: "nope", password: "new secret 2" });
  assert.deepEqual([wrong.status, wrong.payload.error], [400, "Your current password is incorrect."]);
  assert.match((await change({ current: first, password: "short" })).payload.error, /at least 8 characters/);
  assert.match((await change({ current: first, password: first })).payload.error, /different from your current one/);

  const changed = await change({ current: first, password: "new secret 2" });
  assert.equal(changed.status, 200);
  assert.equal(changed.payload.profile.name, "Pat");
  // This device gets a fresh session; the old sessions, here and on the phone, stop working.
  assert.ok(changed.cookie && changed.cookie !== laptop);
  assert.equal((await call(API.home, { cookie: changed.cookie })).payload.profile.name, "Pat");
  assert.equal((await call(API.home, { cookie: phone })).payload.profile, null);
  assert.equal((await call(API.home, { cookie: laptop })).payload.profile, null);
  assert.equal((await call(API.login, { method: "POST", body: { email, password: first } })).status, 401);
  assert.equal((await call(API.login, { method: "POST", body: { email, password: "new secret 2" } })).status, 200);
});

test("hosts edit and cancel rounds with notices to players; golfers edit and delete their scores", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  const server = createApp({ database: join(directory, "test.sqlite") });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = { ...(body && { "Content-Type": "application/json" }), ...(cookie && { Cookie: cookie }) };
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, payload: await response.json(), cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
  }
  const register = async (name) =>
    (await call(API.register, { method: "POST", body: { name, email: name + "@example.test", password: "test pass 1" } })).cookie;

  const short = await call(API.register, { method: "POST", body: { name: "Short", email: "short@example.test", password: "1234567" } });
  assert.deepEqual([short.status, short.payload.error], [400, "Use at least 8 characters for your password."]);

  const host = await register("Hosty");
  const player = await register("Playa");
  const other = await register("Other");
  const day = dateKey(new Date(Date.now() + 3 * 864e5));
  const posted = await call(API.posts, { method: "POST", cookie: host,
    body: { course: "Fresh Pond Golf Course", date: day, time: "09:00", holes: 18, spots: 3, note: "Walking" } });
  const id = posted.payload.posts[0].id;
  await call(API.join(id), { method: "PUT", cookie: player });
  await call(API.join(id), { method: "PUT", cookie: other });
  const hostId = (await call(API.round(id), { cookie: player })).payload.members[0].id;
  const edit = (body, cookie = host) => call(API.round(id), { method: "PUT", cookie, body });
  const round = { date: day, time: "09:00", holes: 18, spots: 3, note: "Walking" };

  assert.equal((await edit({ ...round, time: "10:00" }, player)).status, 403);
  assert.match((await edit({ ...round, spots: 1 })).payload.error, /2 players have joined/);
  // A note-only change sends nothing; a new time notifies each player.
  assert.equal((await edit({ ...round, note: "Carts ok" })).status, 200);
  assert.equal((await call(API.messages, { cookie: player })).payload.conversations.length, 0);
  const moved = await edit({ ...round, time: "10:30", note: "Carts ok" });
  assert.equal(moved.payload.posts.find((post) => post.id === id).time, "10:30");
  const notice = (await call(API.thread(hostId), { cookie: player })).payload;
  assert.equal(notice.messages.at(-1).kind, "notice");
  assert.match(notice.messages.at(-1).body, /^Round update: Fresh Pond Golf Course is now .* at 10:30 AM ET, 18 holes\.$/);
  assert.equal(notice.messages.at(-1).post.id, id);
  // Notices don't count toward the one-message rule in either direction.
  assert.equal(notice.canSend, true);
  const playerId = (await call(API.round(id), { cookie: host })).payload.members.find((member) => member.name === "Playa").id;
  assert.equal((await call(API.thread(playerId), { method: "POST", cookie: host, body: { body: "See you there" } })).status, 201);

  assert.equal((await call(API.round(id), { method: "DELETE", cookie: player })).status, 403);
  const canceled = await call(API.round(id), { method: "DELETE", cookie: host });
  assert.equal(canceled.status, 200);
  assert.ok(!canceled.payload.posts.some((post) => post.id === id));
  assert.equal((await call(API.round(id))).status, 404);
  for (const cookie of [player, other]) {
    const last = (await call(API.thread(hostId), { cookie })).payload.messages.at(-1);
    assert.equal(last.kind, "notice");
    assert.match(last.body, /^Round canceled: Fresh Pond Golf Course on .* was canceled by the host\.$/);
  }

  const logged = await call(API.scores, { method: "POST", cookie: player,
    body: { course: "Fresh Pond", date: dateKey(), holes: 9, strokes: 45 } });
  const scoreId = logged.payload.scores.recentRounds[0].id;
  const fixed = await call(API.score(scoreId), { method: "PUT", cookie: player,
    body: { course: "Fresh Pond Golf Course", date: dateKey(), holes: 9, strokes: 43 } });
  assert.deepEqual(fixed.payload.scores.recentRounds.map(({ course, strokes }) => [course, strokes]), [["Fresh Pond Golf Course", 43]]);
  assert.equal((await call(API.score(scoreId), { method: "DELETE", cookie: other })).status, 404);
  assert.equal((await call(API.score(scoreId), { method: "PUT", cookie: other,
    body: { course: "X", date: dateKey(), holes: 9, strokes: 50 } })).status, 404);
  const removed = await call(API.score(scoreId), { method: "DELETE", cookie: player });
  assert.equal(removed.payload.scores.total, 0);
  assert.equal((await call(API.score(scoreId), { method: "DELETE", cookie: player })).status, 404);
});

test("rounds move to Played at their tee time; players log one score per round from it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fairway-"));
  let now = earlyToday();
  const server = createApp({ database: join(directory, "test.sqlite"), clock: () => now });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = { ...(body && { "Content-Type": "application/json" }), ...(cookie && { Cookie: cookie }) };
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, payload: await response.json() };
  }
  const register = async (name) => (await fetch(base + API.register, { method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email: name + "@example.test", password: "test pass 1" }) })).headers.get("Set-Cookie").split(";")[0];

  const host = await register("Hoster");
  const player = await register("Player");
  const outsider = await register("Outsider");
  const round = { course: "Fresh Pond Golf Course", date: dateKey(), time: "09:00", holes: 18, spots: 2, note: "" };
  const id = (await call(API.posts, { method: "POST", cookie: host, body: round })).payload.posts[0].id;
  await call(API.join(id), { method: "PUT", cookie: player });
  assert.deepEqual((await call(API.home, { cookie: player })).payload.played, []);

  // 10 AM: the 9:00 round has been played.
  now = new Date(dateKey() + "T10:00:00-05:00");
  const home = (await call(API.home, { cookie: player })).payload;
  assert.ok(!home.posts.some((post) => post.id === id));
  assert.equal(home.played.length, 1);
  assert.deepEqual(home.played[0].players.map(({ name, host: hosting, you }) => [name, hosting, you]),
    [["Hoster", true, false], ["Player", false, true]]);
  assert.equal(home.played[0].score, null);
  assert.equal((await call(API.home, { cookie: host })).payload.played[0].own, true);
  assert.equal(home.profile.roundsPlayed, 1);
  assert.equal((await call(API.golfer(home.played[0].players[0].id), { cookie: outsider })).payload.golfer.roundsPlayed, 1);
  assert.equal((await call(API.home, { cookie: outsider })).payload.profile.roundsPlayed, 0);
  assert.deepEqual((await call(API.home, { cookie: outsider })).payload.played, []);
  assert.equal((await call(API.home)).payload.played.length, 0);

  // Played rounds can't be joined, edited or canceled, and only their players can open them.
  assert.equal((await call(API.join(id), { method: "PUT", cookie: outsider })).status, 404);
  assert.equal((await call(API.round(id), { method: "PUT", cookie: host, body: { ...round, date: dateKey() } })).status, 404);
  assert.equal((await call(API.round(id), { method: "DELETE", cookie: host })).status, 404);
  assert.equal((await call(API.round(id), { cookie: outsider })).status, 404);
  const opened = (await call(API.round(id), { cookie: player })).payload.round;
  assert.deepEqual([opened.played, opened.score], [true, null]);
  // New rounds need a tee time that is still ahead.
  const late = await call(API.posts, { method: "POST", cookie: host, body: { ...round, time: "08:00" } });
  assert.deepEqual([late.status, late.payload.error], [400, "Pick a tee time that hasn't passed yet."]);

  // Logging from the round takes its course, date and holes; once per golfer.
  assert.equal((await call(API.scores, { method: "POST", cookie: player, body: { round: id, strokes: 17 } })).status, 400);
  assert.equal((await call(API.scores, { method: "POST", cookie: outsider, body: { round: id, strokes: 90 } })).status, 404);
  const logged = await call(API.scores, { method: "POST", cookie: player, body: { round: id, strokes: 88, course: "Elsewhere" } });
  assert.equal(logged.status, 201);
  const { score } = logged.payload.played[0];
  assert.deepEqual([score.course, score.date, score.holes, score.strokes], ["Fresh Pond Golf Course", dateKey(), 18, 88]);
  assert.equal((await call(API.round(id), { cookie: player })).payload.round.score.strokes, 88);
  const again = await call(API.scores, { method: "POST", cookie: player, body: { round: id, strokes: 85 } });
  assert.deepEqual([again.status, again.payload.error], [409, "You already logged a score for this round."]);
  assert.equal((await call(API.scores, { method: "POST", cookie: host, body: { round: id, strokes: 79 } })).status, 201);
  const removed = await call(API.score(score.id), { method: "DELETE", cookie: player });
  assert.equal(removed.payload.played[0].score, null);
});
