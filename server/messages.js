import { dateKey } from "../shared/contracts.js";
import { photoUrl, photoVersion } from "./photos.js";
import { HttpError } from "./validation.js";

// Private messages between two golfers. Until the other golfer replies, the first sender
// can send only one message, which keeps unwanted messages to a minimum.
export function setupMessages(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      sender INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL, post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
      created INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS messages_pair ON messages(sender, recipient, id);
    CREATE INDEX IF NOT EXISTS messages_unread ON messages(recipient, read);
  `);
  // Added later: "notice" marks automatic messages, such as a host changing or canceling a round.
  const columns = db.prepare("PRAGMA table_info(messages)").all().map(({ name }) => name);
  if (!columns.includes("kind")) db.exec("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
}

// Sends an automatic notice; notices skip, and don't count toward, the one-message rule.
export function sendNotice(db, sender, recipient, body, postId = null) {
  db.prepare("INSERT INTO messages (sender, recipient, body, post_id, created, kind) VALUES (?, ?, ?, ?, ?, 'notice')")
    .run(sender, recipient, body, postId, Date.now());
}

function golferCard(db, id) {
  const golfer = db.prepare(`SELECT id, name, ${photoVersion("id", "avatar")} AS avatar FROM users WHERE id = ?`).get(id);
  if (!golfer) throw new HttpError(404, "This golfer could not be found.");
  return { ...golfer, avatar: photoUrl(id, "avatar", golfer.avatar) };
}

// True when `user` may send to `other`: they have never written, or the other has replied.
function canSend(db, user, other) {
  const sent = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE sender = ? AND recipient = ? AND kind = 'text'")
    .get(user, other).n;
  if (sent === 0) return true;
  return db.prepare("SELECT 1 FROM messages WHERE sender = ? AND recipient = ? AND kind = 'text' LIMIT 1")
    .get(other, user) !== undefined;
}

export const unreadCount = (db, user) =>
  db.prepare("SELECT COUNT(*) AS n FROM messages WHERE recipient = ? AND read = 0").get(user).n;

export function listConversations(db, user) {
  const rows = db.prepare(`
    SELECT CASE WHEN sender = ? THEN recipient ELSE sender END AS other, MAX(id) AS last,
           SUM(recipient = ? AND read = 0) AS unread
    FROM messages WHERE sender = ? OR recipient = ? GROUP BY other ORDER BY last DESC
  `).all(user, user, user, user);
  return rows.map(({ other, last, unread }) => {
    const message = db.prepare("SELECT sender, body, created, kind FROM messages WHERE id = ?").get(last);
    return {
      golfer: golferCard(db, other), unread,
      last: { body: message.body.slice(0, 140), created: message.created, fromMe: message.sender === user, kind: message.kind },
      canSend: canSend(db, user, other),
    };
  });
}

export function getThread(db, user, other) {
  if (other === user) throw new HttpError(400, "You can't message yourself.");
  const golfer = golferCard(db, other);
  db.prepare("UPDATE messages SET read = 1 WHERE sender = ? AND recipient = ? AND read = 0").run(other, user);
  const messages = db.prepare(`
    SELECT m.id, m.body, m.created, m.kind, m.sender = ? AS fromMe, p.id AS postId, p.course, p.date, p.time
    FROM messages m LEFT JOIN posts p ON p.id = m.post_id
    WHERE (m.sender = ? AND m.recipient = ?) OR (m.sender = ? AND m.recipient = ?) ORDER BY m.id
  `).all(user, user, other, other, user).map(({ postId, course, date, time, fromMe, ...message }) => ({
    ...message, fromMe: Boolean(fromMe),
    post: postId ? { id: postId, course, date, time, upcoming: date >= dateKey() } : null,
  }));
  return { golfer, messages, canSend: canSend(db, user, other), unread: unreadCount(db, user) };
}

export function messageInput(data) {
  const body = typeof data.body === "string" ? data.body.trim() : "";
  if (!body || body.length > 1000) throw new HttpError(400, "Write a message of up to 1,000 characters.");
  const postId = data.postId ?? null;
  if (postId !== null && !Number.isInteger(postId)) throw new HttpError(400, "Check the round.");
  return { body, postId };
}

export function sendMessage(db, user, other, { body, postId }) {
  if (other === user) throw new HttpError(400, "You can't message yourself.");
  const golfer = golferCard(db, other);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!canSend(db, user, other)) {
      throw new HttpError(409, "Until " + golfer.name + " replies, you can send only one message.");
    }
    const post = postId === null ? null : db.prepare("SELECT id FROM posts WHERE id = ?").get(postId);
    db.prepare("INSERT INTO messages (sender, recipient, body, post_id, created) VALUES (?, ?, ?, ?, ?)")
      .run(user, other, body, post?.id ?? null, Date.now());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getThread(db, user, other);
}
