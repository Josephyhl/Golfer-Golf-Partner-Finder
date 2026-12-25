import { REPORT_DETAILS_MAX, REPORT_REASONS } from "../shared/contracts.js";
import { photoUrl, photoVersion } from "./photos.js";
import { roundSummary, sendNotice } from "./messages.js";
import { HttpError } from "./validation.js";

// Reports golfers send about other golfers, a round they host, or a conversation. Each keeps a
// copy of what was reported, so it can still be reviewed after an edit. Reviewed with admin.js.
export function setupReports(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY,
      reporter INTEGER NOT NULL REFERENCES users(id),
      golfer INTEGER NOT NULL REFERENCES users(id),
      post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
      reason TEXT NOT NULL, details TEXT NOT NULL, snapshot TEXT NOT NULL,
      created INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved', 'dismissed')),
      resolution TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS reports_status ON reports(status, id);
    CREATE INDEX IF NOT EXISTS reports_reporter ON reports(reporter, created);
  `);
}

const REPORTS_PER_DAY = 10;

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

function activeGolfer(db, id) {
  const golfer = db.prepare("SELECT id, name, location, bio FROM users WHERE id = ? AND deleted = 0").get(id);
  if (!golfer) throw new HttpError(404, "This golfer could not be found.");
  return golfer;
}

// Blocking also takes each golfer out of the other's upcoming rounds.
export function blockGolfer(db, user, other, now) {
  if (other === user) throw new HttpError(400, "You can't block yourself.");
  activeGolfer(db, other);
  transaction(db, () => {
    db.prepare("INSERT INTO blocks (blocker, blocked, created) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(user, other, Date.now());
    const leave = db.prepare(`DELETE FROM memberships WHERE user_id = ? AND post_id IN
      (SELECT id FROM posts WHERE user_id = ? AND date || ' ' || time > ?)`);
    leave.run(other, user, now);
    leave.run(user, other, now);
  });
}

export function unblockGolfer(db, user, other) {
  db.prepare("DELETE FROM blocks WHERE blocker = ? AND blocked = ?").run(user, other);
}

export const blockedList = (db, user) => db.prepare(`
  SELECT u.id, u.name, ${photoVersion("u.id", "avatar")} AS avatar FROM blocks b JOIN users u ON u.id = b.blocked
  WHERE b.blocker = ? ORDER BY b.created DESC
`).all(user).map((golfer) => ({ ...golfer, avatar: photoUrl(golfer.id, "avatar", golfer.avatar) }));

export function reportInput(data) {
  const golfer = data.golfer;
  if (!Number.isSafeInteger(golfer) || golfer < 1) throw new HttpError(400, "Check the golfer.");
  const post = data.post ?? null;
  if (post !== null && (!Number.isSafeInteger(post) || post < 1)) throw new HttpError(400, "Check the round.");
  if (!REPORT_REASONS.includes(data.reason)) throw new HttpError(400, "Choose a reason for the report.");
  const details = typeof data.details === "string" ? data.details.trim() : "";
  if (details.length > REPORT_DETAILS_MAX) {
    throw new HttpError(400, "Keep the details to " + REPORT_DETAILS_MAX + " characters or fewer.");
  }
  return { golfer, post, conversation: data.conversation === true, reason: data.reason, details };
}

export function fileReport(db, user, { golfer: golferId, post: postId, conversation, reason, details }) {
  if (golferId === user) throw new HttpError(400, "You can't report yourself.");
  const golfer = activeGolfer(db, golferId);
  const { recent } = db.prepare("SELECT COUNT(*) AS recent FROM reports WHERE reporter = ? AND created > ?")
    .get(user, Date.now() - 24 * 60 * 60 * 1000);
  if (recent >= REPORTS_PER_DAY) throw new HttpError(429, "You've sent a lot of reports today. Try again tomorrow.");
  const snapshot = { profile: { name: golfer.name, location: golfer.location, bio: golfer.bio } };
  if (postId !== null) {
    const post = db.prepare("SELECT id, user_id, course, date, time, note FROM posts WHERE id = ?").get(postId);
    if (!post || post.user_id !== golferId) throw new HttpError(400, "Check the round.");
    snapshot.round = { id: post.id, course: post.course, date: post.date, time: post.time, note: post.note };
  }
  if (conversation) {
    // The latest messages between the two golfers, oldest first.
    snapshot.messages = db.prepare(`
      SELECT id, sender = ? AS fromReported, body, created FROM messages
      WHERE kind = 'text' AND ((sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?))
      ORDER BY id DESC LIMIT 30
    `).all(golferId, golferId, user, user, golferId).reverse()
      .map((message) => ({ ...message, fromReported: Boolean(message.fromReported) }));
    if (!snapshot.messages.length) throw new HttpError(400, "There are no messages to report.");
  }
  return db.prepare(`INSERT INTO reports (reporter, golfer, post_id, reason, details, snapshot, created)
                     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(user, golferId, postId, reason, details, JSON.stringify(snapshot), Date.now()).id;
}

// Deletes a golfer's account: their profile, photos, scores, messages, blocks and sign-ins go,
// and upcoming rounds they host are canceled (players get a notice). What's left is a row with
// only the id and the name "Deleted golfer", so rounds already played still show who played.
export function deleteAccount(db, user, now) {
  transaction(db, () => {
    const hosted = db.prepare("SELECT id, course, date, time, holes FROM posts WHERE user_id = ? AND date || ' ' || time > ?")
      .all(user, now);
    const players = db.prepare("SELECT user_id FROM memberships WHERE post_id = ?");
    const notices = hosted.flatMap((post) => players.all(post.id).map(({ user_id: player }) => [player,
      "Round canceled: " + post.course + " on " + roundSummary(post) + " was canceled because the host deleted their account."]));
    db.prepare("DELETE FROM messages WHERE sender = ? OR recipient = ?").run(user, user);
    for (const post of hosted) db.prepare("DELETE FROM posts WHERE id = ?").run(post.id);
    for (const [player, body] of notices) sendNotice(db, user, player, body);
    db.prepare(`DELETE FROM memberships WHERE user_id = ? AND post_id IN
      (SELECT id FROM posts WHERE date || ' ' || time > ?)`).run(user, now);
    db.prepare("UPDATE posts SET note = '' WHERE user_id = ?").run(user);
    for (const table of ["scores", "photos", "sessions"]) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(user);
    db.prepare("DELETE FROM blocks WHERE blocker = ? OR blocked = ?").run(user, user);
    db.prepare(`UPDATE users SET email = 'deleted-' || id || '@deleted.invalid', password = '', name = 'Deleted golfer',
      location = '', skill = 'Beginner', style = '', bio = '', bag = '', deleted = 1 WHERE id = ?`).run(user);
  });
}
