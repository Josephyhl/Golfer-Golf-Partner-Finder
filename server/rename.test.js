import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { API } from "../shared/contracts.js";
import { databasePath, openDatabase } from "./data.js";
import { createApp } from "./index.js";

test("an old fairway.sqlite becomes golfer.sqlite, keeping its data", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "golfer-rename-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const old = openDatabase(join(directory, "fairway.sqlite"));
  old.prepare("INSERT INTO users (email, password, name) VALUES ('kept@example.test', '', 'Kept')").run();
  old.close();

  const path = databasePath({ GOLFER_DB: join(directory, "golfer.sqlite") });
  assert.equal(existsSync(join(directory, "fairway.sqlite")), false);
  const db = openDatabase(path);
  assert.equal(db.prepare("SELECT name FROM users").get().name, "Kept");
  db.close();
  // An old FAIRWAY_DB setting still works when GOLFER_DB isn't set.
  assert.equal(databasePath({ FAIRWAY_DB: join(directory, "other.sqlite") }), join(directory, "other.sqlite"));
});

test("an old fairway_session cookie still signs you in, and signing out clears it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "golfer-rename-"));
  const server = createApp({ database: join(directory, "test.sqlite") });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const signup = await fetch(base + API.register, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Legacy", email: "legacy@example.test", password: "test pass 1" }) });
  const cookie = signup.headers.get("Set-Cookie").split(";")[0];
  assert.match(cookie, /^golfer_session=/);

  const legacy = cookie.replace("golfer_session=", "fairway_session=");
  const home = await (await fetch(base + API.home, { headers: { Cookie: legacy } })).json();
  assert.equal(home.profile.name, "Legacy");

  const out = await fetch(base + API.logout, { method: "POST", headers: { Cookie: legacy } });
  const cleared = out.headers.getSetCookie();
  assert.ok(cleared.some((value) => value.startsWith("golfer_session=;")));
  assert.ok(cleared.some((value) => value.startsWith("fairway_session=;")));
  const after = await (await fetch(base + API.home, { headers: { Cookie: legacy } })).json();
  assert.equal(after.profile, null);
});
