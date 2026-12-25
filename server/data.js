import { existsSync, mkdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const defaultDbPath = fileURLToPath(new URL("./data/golfer.sqlite", import.meta.url));

// GOLFER_DB picks the database file. FAIRWAY_DB is its name from before the rename to Golfer.
export function databasePath(env = process.env) {
  const path = env.GOLFER_DB ?? env.FAIRWAY_DB ?? defaultDbPath;
  moveLegacyDatabase(path);
  return path;
}

// Earlier builds wrote fairway.sqlite; when golfer.sqlite doesn't exist yet, the old file becomes it.
function moveLegacyDatabase(path) {
  if (basename(path) !== "golfer.sqlite" || existsSync(path)) return;
  const legacy = join(dirname(path), "fairway.sqlite");
  if (!existsSync(legacy)) return;
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(legacy + suffix)) renameSync(legacy + suffix, path + suffix);
  }
}

export function openDatabase(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      name TEXT NOT NULL, location TEXT NOT NULL DEFAULT 'Boston, MA',
      skill TEXT NOT NULL DEFAULT 'Beginner', style TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
      course TEXT NOT NULL, town TEXT NOT NULL, distance INTEGER NOT NULL,
      date TEXT NOT NULL, time TEXT NOT NULL, holes INTEGER NOT NULL CHECK(holes IN (9, 18)),
      style TEXT NOT NULL, spots INTEGER NOT NULL CHECK(spots BETWEEN 1 AND 3), note TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memberships (
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(post_id, user_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS scores (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      course TEXT NOT NULL, date TEXT NOT NULL, holes INTEGER NOT NULL CHECK(holes IN (9, 18)),
      strokes INTEGER NOT NULL CHECK(strokes BETWEEN holes AND 999)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS scores_user_date ON scores(user_id, date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS posts_date_time ON posts(date, time);
  `);
  // Added later: where the round's course is, when the host picked it on the map.
  const postColumns = db.prepare("PRAGMA table_info(posts)").all().map(({ name }) => name);
  if (!postColumns.includes("lat")) db.exec("ALTER TABLE posts ADD COLUMN lat REAL; ALTER TABLE posts ADD COLUMN lng REAL;");
  // Added later: the golfer's clubs as JSON (see bagInput).
  const userColumns = db.prepare("PRAGMA table_info(users)").all().map(({ name }) => name);
  if (!userColumns.includes("bag")) db.exec("ALTER TABLE users ADD COLUMN bag TEXT NOT NULL DEFAULT ''");
  // Added later: suspended by a moderator (see admin.js), and deleted by the golfer. A deleted
  // account keeps only its id and the name "Deleted golfer", so rounds it played in still add up.
  if (!userColumns.includes("suspended")) {
    db.exec("ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0; ALTER TABLE users ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;");
  }
  // Added later: the demo world a golfer belongs to (see demo.js); 0 for real golfers.
  if (!userColumns.includes("world")) db.exec("ALTER TABLE users ADD COLUMN world INTEGER NOT NULL DEFAULT 0");
  // Added later: the round a score was logged from, so each round gets one score per golfer.
  const scoreColumns = db.prepare("PRAGMA table_info(scores)").all().map(({ name }) => name);
  if (!scoreColumns.includes("post_id")) {
    db.exec("ALTER TABLE scores ADD COLUMN post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS scores_user_post ON scores(user_id, post_id) WHERE post_id IS NOT NULL");
  return db;
}
