import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { API } from "../shared/contracts.js";
import { cleanPhone, cleanWebsite } from "./courses.js";
import { openDatabase } from "./data.js";
import { createApp } from "./index.js";

test("course websites and phone numbers are cleaned up or dropped", () => {
  assert.equal(cleanWebsite("www.freshpondgolf.com"), "https://www.freshpondgolf.com/");
  assert.equal(cleanWebsite(" http://club.example/tee-times "), "http://club.example/tee-times");
  assert.equal(cleanWebsite("https://a.example; https://b.example"), "https://a.example/");
  for (const bad of ["javascript:alert(1)", "ftp://club.example", "localhost", "", null, 42]) assert.equal(cleanWebsite(bad), null);
  assert.equal(cleanPhone("+1 617 349 6282"), "+1 617 349 6282");
  assert.equal(cleanPhone("+1-781-828-4242;+1-781-000-0000"), "+1-781-828-4242");
  for (const bad of ["call us", "12", "<b>617</b>", undefined]) assert.equal(cleanPhone(bad), null);
});

async function start(t, database, courseSource) {
  const server = createApp({ database, courseSource });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("course lookups include the website, phone and hours the course lists", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "golfer-courses-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const base = await start(t, join(directory, "test.sqlite"), async () => [
    { id: "way/1", name: "Listed Links", lat: 40.11, lng: -100.06, website: "listed.example", phone: "+1 555 010 0100",
      hours: "Mo-Fr 07:00-dusk" },
    { id: "way/2", name: "Quiet Park", lat: 40.12, lng: -100.06, website: "javascript:alert(1)" },
  ]);
  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Map", email: "map@example.test", password: "test pass 1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  const { courses } = await (await fetch(base + API.courses + "?lat=40.1&lng=-100.06", { headers: { Cookie: cookie } })).json();
  const pick = ({ name, website, phone, hours }) => ({ name, website, phone, hours });
  assert.deepEqual(courses.map(pick), [
    { name: "Listed Links", website: "https://listed.example/", phone: "+1 555 010 0100", hours: "Mo-Fr 07:00-dusk" },
    { name: "Quiet Park", website: null, phone: null, hours: null },
  ]);
  // The bundled Boston courses carry them too.
  const boston = await (await fetch(base + API.courses + "?lat=42.19&lng=-71.1")).json();
  const ponkapoag = boston.courses.find((course) => course.name === "Ponkapoag Golf Course");
  assert.equal(ponkapoag.hours, "06:00-dusk");
  assert.match(ponkapoag.website, /^https:\/\//);
});

test("courses stored before details existed are refreshed, and the Boston seed is stored again", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "golfer-courses-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "test.sqlite");
  const old = openDatabase(database);
  old.exec(`
    CREATE TABLE course_cells (cell TEXT PRIMARY KEY, fetched INTEGER NOT NULL) STRICT;
    CREATE TABLE courses (id TEXT PRIMARY KEY, cell TEXT NOT NULL, name TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL) STRICT;
    INSERT INTO course_cells VALUES ('40,-100.5', ${Date.now()}), ('42,-71.5', ${Date.now()});
    INSERT INTO courses VALUES ('way/1', '40,-100.5', 'Old Links', 40.11, -100.06),
      ('relation/11918441', '42,-71.5', 'Ponkapoag Golf Course', 42.19, -71.1);
  `);
  old.close();
  const lookups = [];
  const base = await start(t, database, async (bounds) => {
    lookups.push(bounds);
    return [{ id: "way/1", name: "Old Links", lat: 40.11, lng: -100.06, website: "https://old.example" }];
  });
  // Guests still get the old copy without a lookup...
  const guest = await (await fetch(base + API.courses + "?lat=40.1&lng=-100.06&radius=5")).json();
  assert.equal(guest.courses[0].website, null);
  assert.equal(lookups.length, 0);
  // ...and the seed cell already has the details.
  const boston = await (await fetch(base + API.courses + "?lat=42.19&lng=-71.1")).json();
  assert.equal(boston.courses.find((course) => course.name === "Ponkapoag Golf Course").hours, "06:00-dusk");
  // A signed-in golfer's lookup refreshes the old cell.
  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Map", email: "map@example.test", password: "test pass 1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  const fresh = await (await fetch(base + API.courses + "?lat=40.1&lng=-100.06&radius=5", { headers: { Cookie: cookie } })).json();
  assert.equal(lookups.length, 1);
  assert.equal(fresh.courses[0].website, "https://old.example/");
});
