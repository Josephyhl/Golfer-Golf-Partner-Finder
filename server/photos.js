import { HttpError } from "./validation.js";

export const PHOTO_KINDS = ["avatar", "cover"];
const maxBytes = 1_500_000;

export function setupPhotos(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('avatar', 'cover')),
      type TEXT NOT NULL, data BLOB NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(user_id, kind)
    ) STRICT;
  `);
}

// Public URL for a stored photo; the version makes browsers fetch a replaced photo again.
export const photoUrl = (userId, kind, version) =>
  version ? "/api/golfers/" + userId + "/" + kind + "?v=" + version : null;

// SQL that returns the photo version for the user id column given.
export const photoVersion = (column, kind) =>
  "(SELECT updated FROM photos WHERE user_id = " + column + " AND kind = '" + kind + "')";

function imageType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") {
    return "image/webp";
  }
  return null;
}

export async function readPhoto(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= maxBytes) chunks.push(chunk);
  }
  if (size > maxBytes) throw new HttpError(413, "That photo is too large. Choose one under 1.5 MB.");
  const bytes = Buffer.concat(chunks);
  const type = imageType(bytes);
  if (!type) throw new HttpError(415, "Choose a JPEG, PNG or WebP photo.");
  return { type, bytes };
}

export function savePhoto(db, user, kind, { type, bytes }) {
  db.prepare("INSERT OR REPLACE INTO photos VALUES (?, ?, ?, ?, ?)").run(user, kind, type, bytes, Date.now());
}

export function deletePhoto(db, user, kind) {
  db.prepare("DELETE FROM photos WHERE user_id = ? AND kind = ?").run(user, kind);
}

export function sendPhoto(db, res, userId, kind) {
  const photo = db.prepare("SELECT type, data FROM photos WHERE user_id = ? AND kind = ?").get(userId, kind);
  if (!photo) throw new HttpError(404, "Photo not found.");
  res.setHeader("Content-Type", photo.type);
  // URLs carry a version, so a cached copy never goes stale.
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.end(photo.data);
}
