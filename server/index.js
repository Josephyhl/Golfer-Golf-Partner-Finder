import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { API, dateKey, emptyBag, HOLES, scoreSummary } from "../shared/contracts.js";
import { clearSession, encodePassword, newSession, sessionUser, verifyPassword } from "./auth.js";
import { createCourseFinder, createRegionFinder } from "./courses.js";
import { openDatabase } from "./data.js";
import { getThread, listConversations, messageInput, sendMessage, sendNotice, setupMessages, unreadCount } from "./messages.js";
import { deletePhoto, photoUrl, photoVersion, readPhoto, savePhoto, sendPhoto, setupPhotos } from "./photos.js";
import { bagInput, credentials, HttpError, passwordChange, postInput, profileInput, roundEditInput, scoreInput } from "./validation.js";

const assets = new Map([
  ["/", ["../client/index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["../client/app.js", "text/javascript; charset=utf-8"]],
  ["/pickers.js", ["../client/pickers.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["../client/style.css", "text/css; charset=utf-8"]],
  ["/course.webp", ["../client/course.webp", "image/webp"]],
  ["/shared/contracts.js", ["../shared/contracts.js", "text/javascript; charset=utf-8"]],
  ["/vendor/maplibre-gl.mjs", ["../node_modules/maplibre-gl/dist/maplibre-gl.mjs", "text/javascript; charset=utf-8"]],
  ["/vendor/maplibre-gl-worker.mjs", ["../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "text/javascript; charset=utf-8"]],
  ["/vendor/maplibre-gl.css", ["../node_modules/maplibre-gl/dist/maplibre-gl.css", "text/css; charset=utf-8"]],
]);
const dbPath = fileURLToPath(new URL("./data/fairway.sqlite", import.meta.url));

function respond(res, status, body, cookie) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (cookie) res.setHeader("Set-Cookie", cookie);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
    throw new HttpError(415, "Send JSON for this request.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 8192) chunks.push(chunk);
  }
  if (size > 8192) throw new HttpError(413, "Request body is too large.");
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    // Invalid JSON and non-object JSON return the same error.
  }
  throw new HttpError(400, "Send a valid JSON object.");
}

// Averages, recent rounds and most-played courses from a golfer's rounds (newest first).
function summarizeScores(rounds) {
  const averages = Object.fromEntries(HOLES.map((holes) => [holes, scoreSummary(rounds, holes)]));
  const courseCounts = new Map();
  for (const { course, holes, strokes } of rounds) {
    const key = course.toLowerCase();
    const entry = courseCounts.get(key) ?? { course, count: 0, best: { holes, strokes } };
    entry.count += 1;
    if (strokes < entry.best.strokes) entry.best = { holes, strokes };
    courseCounts.set(key, entry);
  }
  const topCourses = [...courseCounts.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  const recentRounds = rounds.slice(0, 5);
  return { recent: recentRounds[0] ?? null, recentRounds, averages, topCourses, total: rounds.length };
}

const roundsOf = (db, user) =>
  db.prepare("SELECT id, course, date, holes, strokes FROM scores WHERE user_id = ? ORDER BY date DESC, id DESC").all(user);

function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// "Tue, Dec 29 at 7:30 AM ET, 18 holes", for notices sent to a round's players.
function roundSummary({ date, time, holes }) {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(date + "T00:00:00Z"));
  const [hour, minute] = time.split(":").map(Number);
  return day + " at " + (hour % 12 || 12) + ":" + String(minute).padStart(2, "0") + (hour < 12 ? " AM" : " PM") +
    " ET, " + holes + " holes";
}

// The host edits (PUT) or cancels (DELETE) an upcoming round; joined players get a notice.
async function changeRound(db, req, id, user) {
  const post = db.prepare("SELECT id, user_id, course, date, time, holes FROM posts WHERE id = ? AND date >= ?")
    .get(id, dateKey());
  if (!post) throw new HttpError(404, "This round is no longer available.");
  if (post.user_id !== user) throw new HttpError(403, "Only the host can change this round.");
  const edit = req.method === "PUT" ? roundEditInput(await readJson(req)) : null;
  transaction(db, () => {
    const players = db.prepare("SELECT user_id FROM memberships WHERE post_id = ?").all(id).map((row) => row.user_id);
    if (!edit) {
      for (const player of players) {
        sendNotice(db, user, player, "Round canceled: " + post.course + " on " + roundSummary(post) + " was canceled by the host.");
      }
      db.prepare("DELETE FROM posts WHERE id = ?").run(id);
      return;
    }
    if (edit.spots < players.length) {
      throw new HttpError(400, players.length + " players have joined, so keep at least " + players.length + " open spots.");
    }
    db.prepare("UPDATE posts SET date = ?, time = ?, holes = ?, spots = ?, note = ? WHERE id = ?")
      .run(edit.date, edit.time, edit.holes, edit.spots, edit.note, id);
    if (edit.date !== post.date || edit.time !== post.time || edit.holes !== post.holes) {
      for (const player of players) {
        sendNotice(db, user, player, "Round update: " + post.course + " is now " + roundSummary(edit) + ".", id);
      }
    }
  });
}

// A round's saved position, or else a known course with the same name (rounds posted by typing).
const knownCourse = (column) => `COALESCE(p.${column},
  (SELECT ${column} FROM courses WHERE name = p.course COLLATE NOCASE ORDER BY id LIMIT 1))`;

function getHome(db, user) {
  const posts = db.prepare(`
    SELECT p.id, p.course, p.date, p.time, p.holes, p.note, u.name AS host, u.id AS hostId,
           ${photoVersion("u.id", "avatar")} AS hostAvatar, ${knownCourse("lat")} AS lat, ${knownCourse("lng")} AS lng,
           p.user_id = ? AS own, p.spots - COUNT(m.user_id) AS available,
           EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?) AS joined
    FROM posts p JOIN users u ON u.id = p.user_id
    LEFT JOIN memberships m ON m.post_id = p.id
    WHERE p.date >= ? GROUP BY p.id ORDER BY p.date, p.time, p.id
  `).all(user ?? 0, user ?? 0, dateKey())
    .map(({ hostId, hostAvatar, ...post }) => ({ ...post, hostAvatar: photoUrl(hostId, "avatar", hostAvatar) }));
  if (!user) return { posts, profile: null, scores: null };
  const profile = golferProfile(db, user);
  delete profile.id;
  profile.unread = unreadCount(db, user);
  // Your own email, for the Settings page; other golfers never see it.
  profile.email = db.prepare("SELECT email FROM users WHERE id = ?").get(user).email;
  return { posts, profile, scores: summarizeScores(roundsOf(db, user)) };
}

function golferProfile(db, id) {
  const golfer = db.prepare(`
    SELECT id, name, location, skill, bio, bag, ${photoVersion("id", "avatar")} AS avatar, ${photoVersion("id", "cover")} AS cover
    FROM users WHERE id = ?
  `).get(id);
  if (!golfer) return null;
  return { ...golfer, bag: golfer.bag ? JSON.parse(golfer.bag) : emptyBag(),
    avatar: photoUrl(id, "avatar", golfer.avatar), cover: photoUrl(id, "cover", golfer.cover) };
}

function getRound(db, postId, user) {
  const round = db.prepare(`
    SELECT p.id, p.course, p.date, p.time, p.holes, p.note, p.spots, p.lat, p.lng, p.user_id AS hostId,
           u.name AS host, p.user_id = ? AS own,
           p.spots - (SELECT COUNT(*) FROM memberships WHERE post_id = p.id) AS available,
           EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?) AS joined
    FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.date >= ?
  `).get(user ?? 0, user ?? 0, postId, dateKey());
  if (!round) throw new HttpError(404, "This round is no longer available.");
  if (round.lat === null) {
    // Rounds posted by typing a name: use a known course with the same name, if any.
    const known = db.prepare("SELECT lat, lng FROM courses WHERE name = ? COLLATE NOCASE ORDER BY id LIMIT 1").get(round.course);
    Object.assign(round, known ?? {});
  }
  const { hostId, ...details } = round;
  details.hostId = hostId;
  // Only signed-in golfers see who is playing.
  const members = user ? db.prepare(`
    SELECT id, name, skill, location, 1 AS host, ${photoVersion("id", "avatar")} AS avatar FROM users WHERE id = ?
    UNION ALL
    SELECT u.id, u.name, u.skill, u.location, 0, ${photoVersion("u.id", "avatar")} FROM memberships m
    JOIN users u ON u.id = m.user_id WHERE m.post_id = ?
  `).all(hostId, postId).map((member) => ({
    ...member, host: Boolean(member.host), you: member.id === user, avatar: photoUrl(member.id, "avatar", member.avatar),
  })) : null;
  return { round: details, members };
}

function changeMembership(db, postId, user, join) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const post = db.prepare("SELECT user_id, date, spots FROM posts WHERE id = ?").get(postId);
    if (!post || post.date < dateKey()) throw new HttpError(404, "This round is no longer available.");
    if (post.user_id === user) throw new HttpError(400, "You already host this round.");
    if (join) {
      const result = db.prepare(`
        INSERT INTO memberships (post_id, user_id)
        SELECT ?, ? WHERE (SELECT COUNT(*) FROM memberships WHERE post_id = ?) < ?
        ON CONFLICT DO NOTHING
      `).run(postId, user, postId, post.spots);
      if (!result.changes && !db.prepare("SELECT 1 FROM memberships WHERE post_id = ? AND user_id = ?").get(postId, user)) {
        throw new HttpError(409, "This round is full.");
      }
    } else {
      db.prepare("DELETE FROM memberships WHERE post_id = ? AND user_id = ?").run(postId, user);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function createAuthThrottle() {
  const attempts = new Map();
  const windowMs = 60_000;
  let pruneAfter = 0;
  return (address) => {
    const now = Date.now();
    if (now >= pruneAfter) {
      for (const [key, entry] of attempts) {
        if (entry.expires <= now) attempts.delete(key);
      }
      pruneAfter = now + windowMs;
    }
    const entry = attempts.get(address) ?? { count: 0, expires: 0 };
    if (entry.expires <= now) {
      entry.count = 0;
      entry.expires = now + windowMs;
      attempts.set(address, entry);
    }
    if (++entry.count > 12) throw new HttpError(429, "Too many sign-in attempts. Try again in a minute.");
  };
}

export function createApp({ database = dbPath, origin, secure = false, courseSource, regionSource } = {}) {
  const db = openDatabase(database);
  setupPhotos(db);
  setupMessages(db);
  const findCourses = createCourseFinder(db, courseSource);
  const findRegion = createRegionFinder(db, regionSource);
  const throttle = createAuthThrottle();
  const server = createServer({ requestTimeout: 15_000 }, async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://tiles.openfreemap.org; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      const asset = assets.get(path);
      if (asset && (req.method === "GET" || req.method === "HEAD")) {
        const content = await readFile(new URL(asset[0], import.meta.url));
        res.setHeader("Content-Type", asset[1]);
        res.end(req.method === "GET" ? content : undefined);
        return;
      }
      const user = sessionUser(db, req, secure);
      if (path === API.home && req.method === "GET") {
        respond(res, 200, getHome(db, user));
        return;
      }
      if (!path.startsWith("/api/")) throw new HttpError(404, "Page not found.");
      const expectedOrigin = origin ?? ("http://" + req.headers.host);
      if (req.headers["sec-fetch-site"] === "cross-site" ||
          (req.headers.origin && req.headers.origin !== expectedOrigin)) {
        throw new HttpError(403, "Request origin is not allowed.");
      }
      if (req.method === "POST" && [API.register, API.login].includes(path)) {
        throttle(req.socket.remoteAddress);
        const registering = path === API.register;
        const { email, password, name } = credentials(await readJson(req), registering);
        let accountId;
        if (registering) {
          const hash = await encodePassword(password);
          const account = db.prepare("INSERT INTO users (email, password, name) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING RETURNING id")
            .get(email, hash, name);
          if (!account) throw new HttpError(409, "An account already uses this email.");
          accountId = account.id;
        } else {
          const account = db.prepare("SELECT id, password FROM users WHERE email = ?").get(email);
          if (!await verifyPassword(password, account?.password)) throw new HttpError(401, "Email or password is incorrect.");
          accountId = account.id;
        }
        respond(res, registering ? 201 : 200, getHome(db, accountId), newSession(db, req, accountId, secure));
        return;
      }
      if (path === API.logout && req.method === "POST") {
        respond(res, 200, getHome(db, null), clearSession(db, req, secure));
        return;
      }
      const photoPath = /^\/api\/golfers\/(\d+)\/(avatar|cover)$/.exec(path);
      if (photoPath && (req.method === "GET" || req.method === "HEAD")) {
        sendPhoto(db, res, Number(photoPath[1]), photoPath[2]);
        return;
      }
      const roundPath = /^\/api\/posts\/(\d+)$/.exec(path);
      if (roundPath && req.method === "GET") {
        respond(res, 200, getRound(db, Number(roundPath[1]), user));
        return;
      }
      // Anyone can see stored courses and regions on the home map; only signed-in golfers trigger lookups.
      if ((path === API.courses || path === API.region) && req.method === "GET") {
        const lat = Number(url.searchParams.get("lat"));
        const lng = Number(url.searchParams.get("lng"));
        if (!url.searchParams.get("lat") || !url.searchParams.get("lng") ||
            !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
          throw new HttpError(400, "Check the map location.");
        }
        const download = Boolean(user);
        respond(res, 200, path === API.courses ? { courses: await findCourses(lat, lng, { download }) }
          : { region: await findRegion(lat, lng, { download }) });
        return;
      }

      if (!user) throw new HttpError(401, "Sign in to continue.");

      const golferPath = /^\/api\/golfers\/(\d+)$/.exec(path);
      if (golferPath && req.method === "GET") {
        const golfer = golferProfile(db, Number(golferPath[1]));
        if (!golfer) throw new HttpError(404, "This golfer could not be found.");
        const { recentRounds, averages, total } = summarizeScores(roundsOf(db, golfer.id));
        respond(res, 200, { golfer, scores: { recentRounds, averages, total } });
        return;
      }
      if (path === API.messages && req.method === "GET") {
        respond(res, 200, { conversations: listConversations(db, user), unread: unreadCount(db, user) });
        return;
      }
      const threadPath = /^\/api\/messages\/(\d+)$/.exec(path);
      if (threadPath && req.method === "GET") {
        respond(res, 200, getThread(db, user, Number(threadPath[1])));
        return;
      }
      if (threadPath && req.method === "POST") {
        respond(res, 201, sendMessage(db, user, Number(threadPath[1]), messageInput(await readJson(req))));
        return;
      }
      if (path === API.password && req.method === "PUT") {
        // Rate-limited like sign-in, since it checks a password.
        throttle(req.socket.remoteAddress);
        const { current, password } = passwordChange(await readJson(req));
        const account = db.prepare("SELECT password FROM users WHERE id = ?").get(user);
        if (!await verifyPassword(current, account.password)) throw new HttpError(400, "Your current password is incorrect.");
        db.prepare("UPDATE users SET password = ? WHERE id = ?").run(await encodePassword(password), user);
        // Sign out every other device; this one gets a fresh session.
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user);
        respond(res, 200, getHome(db, user), newSession(db, req, user, secure));
        return;
      }
      if (roundPath && (req.method === "PUT" || req.method === "DELETE")) {
        await changeRound(db, req, Number(roundPath[1]), user);
        respond(res, 200, getHome(db, user));
        return;
      }
      const scorePath = /^\/api\/scores\/(\d+)$/.exec(path);
      if (scorePath && (req.method === "PUT" || req.method === "DELETE")) {
        const id = Number(scorePath[1]);
        let changes;
        if (req.method === "DELETE") {
          ({ changes } = db.prepare("DELETE FROM scores WHERE id = ? AND user_id = ?").run(id, user));
        } else {
          const score = scoreInput(await readJson(req));
          ({ changes } = db.prepare("UPDATE scores SET course = ?, date = ?, holes = ?, strokes = ? WHERE id = ? AND user_id = ?")
            .run(score.course, score.date, score.holes, score.strokes, id, user));
        }
        if (changes === 0) throw new HttpError(404, "This score could not be found.");
        respond(res, 200, getHome(db, user));
        return;
      }
      const ownPhoto = /^\/api\/profile\/(avatar|cover)$/.exec(path);
      if (ownPhoto && (req.method === "PUT" || req.method === "DELETE")) {
        if (req.method === "PUT") savePhoto(db, user, ownPhoto[1], await readPhoto(req));
        else deletePhoto(db, user, ownPhoto[1]);
        respond(res, 200, getHome(db, user));
        return;
      }

      let status = 200;
      const membership = /^\/api\/posts\/(\d+)\/membership$/.exec(path);
      if (path === API.bag && req.method === "PUT") {
        db.prepare("UPDATE users SET bag = ? WHERE id = ?").run(JSON.stringify(bagInput(await readJson(req))), user);
      } else if (path === API.profile && req.method === "PUT") {
        const p = profileInput(await readJson(req));
        db.prepare("UPDATE users SET name = ?, location = ?, skill = ?, bio = ? WHERE id = ?")
          .run(p.name, p.location, p.skill, p.bio, user);
      } else if (path === API.posts && req.method === "POST") {
        const p = postInput(await readJson(req));
        // Existing databases require values for the legacy town, distance and style columns.
        db.prepare(`INSERT INTO posts (user_id, course, town, distance, date, time, holes, style, spots, note, lat, lng)
                    VALUES (?, ?, '', 0, ?, ?, ?, '', ?, ?, ?, ?)`)
          .run(user, p.course, p.date, p.time, p.holes, p.spots, p.note, p.lat, p.lng);
        status = 201;
      } else if (path === API.scores && req.method === "POST") {
        const s = scoreInput(await readJson(req));
        db.prepare("INSERT INTO scores (user_id, course, date, holes, strokes) VALUES (?, ?, ?, ?, ?)")
          .run(user, s.course, s.date, s.holes, s.strokes);
        status = 201;
      } else if (membership && ["PUT", "DELETE"].includes(req.method)) {
        changeMembership(db, Number(membership[1]), user, req.method === "PUT");
      } else {
        throw new HttpError(404, "Endpoint not found.");
      }
      respond(res, status, getHome(db, user));
    } catch (error) {
      if (error instanceof HttpError) respond(res, error.status, { error: error.message });
      else {
        console.error(error);
        respond(res, 500, { error: "Something went wrong. Try again." });
      }
    }
  });
  server.on("close", () => db.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = process.env.APP_ORIGIN;
  const secure = origin?.startsWith("https://") ?? false;
  if (process.env.NODE_ENV === "production" && !secure) throw new Error("Set APP_ORIGIN to your HTTPS origin.");
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "127.0.0.1";
  createApp({ database: process.env.FAIRWAY_DB ?? dbPath, origin, secure }).listen(port, host, () => {
    console.log("Fairway Club listening on " + (origin ?? ("http://" + host + ":" + port)));
  });
}
