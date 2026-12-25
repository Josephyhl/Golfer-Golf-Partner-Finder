import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { API, emptyBag, HOLES, scoreSummary, teeStamp } from "../shared/contracts.js";
import { clearSession, encodePassword, newSession, sessionUser, verifyPassword } from "./auth.js";
import { blockedBetween, hiddenSql, isHidden, sameWorld, setupBlocks } from "./blocks.js";
import { createCourseFinder, createRegionFinder, MAX_RADIUS_KM } from "./courses.js";
import { databasePath, defaultDbPath as dbPath, openDatabase } from "./data.js";
import { createDemoWorld, isDemoVisitor, notInDemo, removeOldWorlds, setupDemo } from "./demo.js";
import { getThread, listConversations, messageInput, roundSummary, sendMessage, sendNotice, setupMessages, unreadCount } from "./messages.js";
import { deletePhoto, photoUrl, photoVersion, readPhoto, savePhoto, sendPhoto, setupPhotos } from "./photos.js";
import { blockedList, blockGolfer, deleteAccount, fileReport, reportInput, setupReports, unblockGolfer } from "./safety.js";
import { bagInput, credentials, HttpError, passwordChange, postInput, profileInput, roundEditInput, scoreInput } from "./validation.js";

const assets = new Map([
  ["/", ["../client/index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["../client/app.js", "text/javascript; charset=utf-8"]],
  ["/pickers.js", ["../client/pickers.js", "text/javascript; charset=utf-8"]],
  ["/i18n.js", ["../client/i18n.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["../client/style.css", "text/css; charset=utf-8"]],
  ["/course.webp", ["../client/course.webp", "image/webp"]],
  // The ⚑ mark from the header, for the browser tab and phone home screens.
  ["/favicon.png", ["../client/favicon.png", "image/png"]],
  ["/favicon.ico", ["../client/favicon.png", "image/png"]],
  ["/apple-touch-icon.png", ["../client/apple-touch-icon.png", "image/png"]],
  ["/shared/contracts.js", ["../shared/contracts.js", "text/javascript; charset=utf-8"]],
  ["/vendor/maplibre-gl.mjs", ["../node_modules/maplibre-gl/dist/maplibre-gl.mjs", "text/javascript; charset=utf-8"]],
  ["/vendor/maplibre-gl-worker.mjs", ["../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "text/javascript; charset=utf-8"]],
  ["/vendor/maplibre-gl.css", ["../node_modules/maplibre-gl/dist/maplibre-gl.css", "text/css; charset=utf-8"]],
]);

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

// The host edits (PUT) or cancels (DELETE) an upcoming round; joined players get a notice.
async function changeRound(db, req, id, user, now) {
  const post = db.prepare("SELECT id, user_id, course, date, time, holes FROM posts WHERE id = ? AND date || ' ' || time > ?")
    .get(id, now);
  if (!post) throw new HttpError(404, "This round is no longer available.");
  if (post.user_id !== user) throw new HttpError(403, "Only the host can change this round.");
  const edit = req.method === "PUT" ? roundEditInput(await readJson(req)) : null;
  if (edit) notPassed(edit, now);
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

// New and edited rounds need a tee time that is still ahead.
function notPassed({ date, time }, now) {
  if (date + " " + time <= now) throw new HttpError(400, "Pick a tee time that hasn't passed yet.");
}

// Rounds you hosted or joined whose tee time has passed, newest first, with the players and
// the score you logged from each one (if any).
function playedRounds(db, user, now) {
  const rounds = db.prepare(`
    SELECT p.id, p.course, p.date, p.time, p.holes, p.user_id = ? AS own,
           s.id AS scoreId, s.course AS scoreCourse, s.date AS scoreDate, s.holes AS scoreHoles, s.strokes
    FROM posts p LEFT JOIN scores s ON s.post_id = p.id AND s.user_id = ?
    WHERE (p.user_id = ? OR EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?))
      AND p.date || ' ' || p.time <= ?
    ORDER BY p.date DESC, p.time DESC, p.id DESC LIMIT 100
  `).all(user, user, user, user, now);
  if (!rounds.length) return [];
  const ids = rounds.map((round) => round.id);
  const marks = ids.map(() => "?").join(", ");
  const players = new Map(ids.map((id) => [id, []]));
  for (const { postId, id, name, avatar, host } of db.prepare(`
    SELECT p.id AS postId, u.id, u.name, ${photoVersion("u.id", "avatar")} AS avatar, 1 AS host
    FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id IN (${marks})
    UNION ALL
    SELECT m.post_id, u.id, u.name, ${photoVersion("u.id", "avatar")}, 0
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.post_id IN (${marks})
  `).all(...ids, ...ids)) {
    players.get(postId).push({ id, name, avatar: photoUrl(id, "avatar", avatar), host: Boolean(host), you: id === user });
  }
  return rounds.map(({ scoreId, scoreCourse, scoreDate, scoreHoles, strokes, ...round }) => ({
    ...round, own: Boolean(round.own), players: players.get(round.id),
    score: scoreId ? { id: scoreId, course: scoreCourse, date: scoreDate, holes: scoreHoles, strokes } : null,
  }));
}

function homeFor(db, user, now) {
  const posts = db.prepare(`
    SELECT p.id, p.course, p.date, p.time, p.holes, p.note, u.name AS host, u.id AS hostId,
           ${photoVersion("u.id", "avatar")} AS hostAvatar, ${knownCourse("lat")} AS lat, ${knownCourse("lng")} AS lng,
           p.user_id = ? AS own, p.spots - COUNT(m.user_id) AS available,
           EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?) AS joined
    FROM posts p JOIN users u ON u.id = p.user_id
    LEFT JOIN memberships m ON m.post_id = p.id
    WHERE p.date || ' ' || p.time > ? AND NOT ${hiddenSql("p.user_id", user)} GROUP BY p.id ORDER BY p.date, p.time, p.id
  `).all(user ?? 0, user ?? 0, now)
    .map(({ hostId, hostAvatar, ...post }) => ({ ...post, hostAvatar: photoUrl(hostId, "avatar", hostAvatar) }));
  if (!user) return { posts, profile: null, scores: null, played: [] };
  const profile = golferProfile(db, user, now);
  delete profile.id;
  profile.unread = unreadCount(db, user);
  // Your own email, for the Settings page; other golfers never see it.
  profile.email = db.prepare("SELECT email FROM users WHERE id = ?").get(user).email;
  // Golfers you blocked, for Settings.
  profile.blocked = blockedList(db, user);
  // A demo account (see demo.js): the page says so and hides what it can't do.
  if (isDemoVisitor(db, user)) {
    profile.demo = true;
    profile.email = null;
  }
  return { posts, profile, scores: summarizeScores(roundsOf(db, user)), played: playedRounds(db, user, now) };
}

function golferProfile(db, id, now) {
  const golfer = db.prepare(`
    SELECT id, name, location, skill, bio, bag, ${photoVersion("id", "avatar")} AS avatar, ${photoVersion("id", "cover")} AS cover
    FROM users WHERE id = ?
  `).get(id);
  if (!golfer) return null;
  // Rounds played on Golfer: hosted or joined, tee time passed.
  const { played } = db.prepare(`
    SELECT COUNT(*) AS played FROM posts p
    WHERE (p.user_id = ? OR EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?))
      AND p.date || ' ' || p.time <= ?
  `).get(id, id, now);
  return { ...golfer, roundsPlayed: played, bag: golfer.bag ? JSON.parse(golfer.bag) : emptyBag(),
    avatar: photoUrl(id, "avatar", golfer.avatar), cover: photoUrl(id, "cover", golfer.cover) };
}

function getRound(db, postId, user, now) {
  const round = db.prepare(`
    SELECT p.id, p.course, p.date, p.time, p.holes, p.note, p.spots, p.lat, p.lng, p.user_id AS hostId,
           u.name AS host, p.user_id = ? AS own,
           p.spots - (SELECT COUNT(*) FROM memberships WHERE post_id = p.id) AS available,
           EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?) AS joined,
           p.date || ' ' || p.time <= ? AS played, ${hiddenSql("p.user_id", user)} AS hidden
    FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?
  `).get(user ?? 0, user ?? 0, now, postId);
  // A played round stays visible only to the golfers who were in it; a blocked or suspended
  // host's rounds aren't visible at all.
  if (!round || (round.played && !round.own && !round.joined) || (round.hidden && !round.played)) {
    throw new HttpError(404, "This round is no longer available.");
  }
  delete round.hidden;
  round.played = Boolean(round.played);
  if (round.played) {
    round.score = db.prepare("SELECT id, course, date, holes, strokes FROM scores WHERE post_id = ? AND user_id = ?")
      .get(postId, user) ?? null;
  }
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
    JOIN users u ON u.id = m.user_id WHERE m.post_id = ? AND NOT ${hiddenSql("u.id", user)}
  `).all(hostId, postId).map((member) => ({
    ...member, host: Boolean(member.host), you: member.id === user, avatar: photoUrl(member.id, "avatar", member.avatar),
  })) : null;
  return { round: details, members };
}

function changeMembership(db, postId, user, join, now) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const post = db.prepare("SELECT user_id, date, time, spots FROM posts WHERE id = ?").get(postId);
    if (!post || post.date + " " + post.time <= now) throw new HttpError(404, "This round is no longer available.");
    if (post.user_id === user) throw new HttpError(400, "You already host this round.");
    if (join && (blockedBetween(db, post.user_id, user) || isHidden(db, user, post.user_id))) {
      throw new HttpError(404, "This round is no longer available.");
    }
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

// clock is for tests: it decides which rounds count as played.
// clientIpHeader: behind a proxy (Fly.io sends "fly-client-ip"), the header holding the visitor's
// address, so sign-in rate limits apply per visitor instead of to the proxy.
export function createApp({ database = dbPath, origin, secure = false, courseSource, regionSource, clock = () => new Date(),
  clientIpHeader = null } = {}) {
  const clientIp = (req) => (clientIpHeader && req.headers[clientIpHeader]) || req.socket.remoteAddress;
  const db = openDatabase(database);
  setupPhotos(db);
  setupMessages(db);
  setupBlocks(db);
  setupReports(db);
  setupDemo(db);
  removeOldWorlds(db, clock().getTime());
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
      const now = teeStamp(clock());
      const home = (id) => homeFor(db, id, now);
      if (path === API.home && req.method === "GET") {
        respond(res, 200, home(user));
        return;
      }
      if (!path.startsWith("/api/")) throw new HttpError(404, "Page not found.");
      const expectedOrigin = origin ?? ("http://" + req.headers.host);
      if (req.headers["sec-fetch-site"] === "cross-site" ||
          (req.headers.origin && req.headers.origin !== expectedOrigin)) {
        throw new HttpError(403, "Request origin is not allowed.");
      }
      if (req.method === "POST" && [API.register, API.login].includes(path)) {
        throttle(clientIp(req));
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
          const account = db.prepare("SELECT id, password, suspended FROM users WHERE email = ?").get(email);
          if (!await verifyPassword(password, account?.password)) throw new HttpError(401, "Email or password is incorrect.");
          if (account.suspended) throw new HttpError(403, "This account has been suspended for breaking Golfer's rules.");
          accountId = account.id;
        }
        respond(res, registering ? 201 : 200, home(accountId), newSession(db, req, accountId, secure));
        return;
      }
      if (path === API.demo && req.method === "POST") {
        throttle(clientIp(req));
        const visitor = createDemoWorld(db, clock());
        respond(res, 201, home(visitor), newSession(db, req, visitor, secure));
        return;
      }
      if (path === API.logout && req.method === "POST") {
        respond(res, 200, home(null), clearSession(db, req, secure));
        return;
      }
      const photoPath = /^\/api\/golfers\/(\d+)\/(avatar|cover)$/.exec(path);
      if (photoPath && (req.method === "GET" || req.method === "HEAD")) {
        sendPhoto(db, res, Number(photoPath[1]), photoPath[2]);
        return;
      }
      const roundPath = /^\/api\/posts\/(\d+)$/.exec(path);
      if (roundPath && req.method === "GET") {
        respond(res, 200, getRound(db, Number(roundPath[1]), user, now));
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
        // Optional search radius in km (the home map's view); out-of-range values are clamped.
        const radius = Math.min(Math.max(Number(url.searchParams.get("radius")) || 25, 5), MAX_RADIUS_KM);
        respond(res, 200, path === API.courses ? await findCourses(lat, lng, { download, radius })
          : { region: await findRegion(lat, lng, { download }) });
        return;
      }

      if (!user) throw new HttpError(401, "Sign in to continue.");

      const golferPath = /^\/api\/golfers\/(\d+)$/.exec(path);
      if (golferPath && req.method === "GET") {
        const id = Number(golferPath[1]);
        const golfer = golferProfile(db, id, now);
        const { deleted, suspended } = db.prepare("SELECT deleted, suspended FROM users WHERE id = ?").get(id) ?? {};
        // A golfer who blocked you is hidden; one you blocked stays visible so you can unblock.
        const blockedByYou = db.prepare("SELECT 1 FROM blocks WHERE blocker = ? AND blocked = ?").get(user, id) !== undefined;
        const blockedYou = db.prepare("SELECT 1 FROM blocks WHERE blocker = ? AND blocked = ?").get(id, user) !== undefined;
        if (!golfer || deleted || suspended || blockedYou || !sameWorld(db, user, id)) throw new HttpError(404, "This golfer could not be found.");
        golfer.blockedByYou = blockedByYou;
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
        notInDemo(db, user);
        // Rate-limited like sign-in, since it checks a password.
        throttle(clientIp(req));
        const { current, password } = passwordChange(await readJson(req));
        const account = db.prepare("SELECT password FROM users WHERE id = ?").get(user);
        if (!await verifyPassword(current, account.password)) throw new HttpError(400, "Your current password is incorrect.");
        db.prepare("UPDATE users SET password = ? WHERE id = ?").run(await encodePassword(password), user);
        // Sign out every other device; this one gets a fresh session.
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user);
        respond(res, 200, home(user), newSession(db, req, user, secure));
        return;
      }
      if (path === API.account && req.method === "DELETE") {
        notInDemo(db, user);
        // Rate-limited like sign-in, since it checks a password.
        throttle(clientIp(req));
        const { password } = await readJson(req);
        const account = db.prepare("SELECT password FROM users WHERE id = ?").get(user);
        if (typeof password !== "string" || !await verifyPassword(password, account.password)) {
          throw new HttpError(400, "Your password is incorrect.");
        }
        deleteAccount(db, user, now);
        respond(res, 200, home(null), clearSession(db, req, secure));
        return;
      }
      const blockPath = /^\/api\/golfers\/(\d+)\/block$/.exec(path);
      if (blockPath && (req.method === "PUT" || req.method === "DELETE")) {
        if (!sameWorld(db, user, Number(blockPath[1]))) throw new HttpError(404, "This golfer could not be found.");
        if (req.method === "PUT") blockGolfer(db, user, Number(blockPath[1]), now);
        else unblockGolfer(db, user, Number(blockPath[1]));
        respond(res, 200, home(user));
        return;
      }
      if (path === API.reports && req.method === "POST") {
        notInDemo(db, user);
        const id = fileReport(db, user, reportInput(await readJson(req)));
        console.log("New report #" + id + ". Review it with: npm run admin -- show " + id);
        respond(res, 201, { report: id });
        return;
      }
      if (roundPath && (req.method === "PUT" || req.method === "DELETE")) {
        await changeRound(db, req, Number(roundPath[1]), user, now);
        respond(res, 200, home(user));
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
        respond(res, 200, home(user));
        return;
      }
      const ownPhoto = /^\/api\/profile\/(avatar|cover)$/.exec(path);
      if (ownPhoto && (req.method === "PUT" || req.method === "DELETE")) {
        if (req.method === "PUT") savePhoto(db, user, ownPhoto[1], await readPhoto(req));
        else deletePhoto(db, user, ownPhoto[1]);
        respond(res, 200, home(user));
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
        notPassed(p, now);
        // Existing databases require values for the legacy town, distance and style columns.
        db.prepare(`INSERT INTO posts (user_id, course, town, distance, date, time, holes, style, spots, note, lat, lng)
                    VALUES (?, ?, '', 0, ?, ?, ?, '', ?, ?, ?, ?)`)
          .run(user, p.course, p.date, p.time, p.holes, p.spots, p.note, p.lat, p.lng);
        status = 201;
      } else if (path === API.scores && req.method === "POST") {
        const body = await readJson(req);
        let s;
        let postId = null;
        if (body.round !== undefined) {
          // Logged from a played round: the course, date and holes come from the round.
          if (!Number.isSafeInteger(body.round) || body.round < 1) throw new HttpError(400, "Check the round.");
          const round = db.prepare(`
            SELECT id, course, date, holes FROM posts p WHERE id = ? AND date || ' ' || time <= ?
              AND (user_id = ? OR EXISTS(SELECT 1 FROM memberships WHERE post_id = p.id AND user_id = ?))
          `).get(body.round, now, user, user);
          if (!round) throw new HttpError(404, "This round could not be found.");
          const strokes = body.strokes;
          if (!Number.isSafeInteger(strokes) || strokes < round.holes || strokes > 999) {
            throw new HttpError(400, "Check the total strokes.");
          }
          s = { course: round.course, date: round.date, holes: round.holes, strokes };
          postId = round.id;
        } else {
          s = scoreInput(body);
        }
        const saved = db.prepare(`INSERT INTO scores (user_id, course, date, holes, strokes, post_id) VALUES (?, ?, ?, ?, ?, ?)
                                  ON CONFLICT DO NOTHING RETURNING id`)
          .get(user, s.course, s.date, s.holes, s.strokes, postId);
        if (!saved) throw new HttpError(409, "You already logged a score for this round.");
        status = 201;
      } else if (membership && ["PUT", "DELETE"].includes(req.method)) {
        changeMembership(db, Number(membership[1]), user, req.method === "PUT", now);
      } else {
        throw new HttpError(404, "Endpoint not found.");
      }
      respond(res, status, home(user));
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
  const app = createApp({ database: databasePath(), origin, secure,
    clientIpHeader: process.env.CLIENT_IP_HEADER?.toLowerCase() || null });
  // Hosts stop the app with SIGTERM; finish open requests and close the database cleanly.
  process.once("SIGTERM", () => {
    app.close(() => process.exit(0));
    app.closeIdleConnections();
  });
  app.listen(port, host, () => {
    console.log("Golfer listening on " + (origin ?? ("http://" + host + ":" + port)));
  });
}
