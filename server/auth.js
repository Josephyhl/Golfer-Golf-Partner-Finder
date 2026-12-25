import { argon2, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { HttpError } from "./validation.js";

const derive = promisify(argon2);
const ttl = 7 * 24 * 60 * 60;
const dummySalt = randomBytes(16);
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
let activeHashes = 0;

async function hashPassword(password, salt) {
  if (activeHashes >= 4) throw new HttpError(429, "Too many sign-in attempts. Try again shortly.");
  activeHashes += 1;
  try {
    return await derive("argon2id", {
      message: password, nonce: salt, parallelism: 1, tagLength: 32, memory: 19456, passes: 2,
    });
  } finally {
    activeHashes -= 1;
  }
}

export async function encodePassword(password) {
  const salt = randomBytes(16);
  const hash = await hashPassword(password, salt);
  return salt.toString("hex") + ":" + hash.toString("hex");
}

export async function verifyPassword(password, stored) {
  const [salt, expected] = stored?.split(":") ?? [];
  const hash = await hashPassword(password, salt ? Buffer.from(salt, "hex") : dummySalt);
  return Boolean(expected) && timingSafeEqual(hash, Buffer.from(expected, "hex"));
}

const cookieName = (secure) => secure ? "__Host-golfer_session" : "golfer_session";
// Before the rename to Golfer the cookie was fairway_session; still read it so nobody is signed out.
const legacyCookieName = (secure) => secure ? "__Host-fairway_session" : "fairway_session";

function readCookie(request, name) {
  const cookie = request.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(name + "="));
  const token = cookie?.slice(name.length + 1);
  return /^[0-9a-f]{64}$/.test(token ?? "") ? token : null;
}

function requestToken(request, secure) {
  return readCookie(request, cookieName(secure)) ?? readCookie(request, legacyCookieName(secure));
}

export function sessionUser(db, request, secure) {
  const token = requestToken(request, secure);
  if (!token) return null;
  // Suspended and deleted accounts are signed out everywhere.
  return db.prepare(`SELECT s.user_id FROM sessions s JOIN users u ON u.id = s.user_id
                     WHERE s.token_hash = ? AND s.expires > ? AND u.suspended = 0 AND u.deleted = 0`)
    .get(hashToken(token), Date.now())?.user_id ?? null;
}

function cookieValue(request, token, maxAge, secure) {
  const attributes = "; Path=/; HttpOnly; SameSite=Lax; Max-Age=";
  const value = cookieName(secure) + "=" + token + attributes + maxAge + (secure ? "; Secure" : "");
  // Signing in or out also removes an old fairway_session cookie.
  if (!readCookie(request, legacyCookieName(secure))) return value;
  return [value, legacyCookieName(secure) + "=" + attributes + "0" + (secure ? "; Secure" : "")];
}

export function clearSession(db, request, secure) {
  const token = requestToken(request, secure);
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  return cookieValue(request, "", 0, secure);
}

export function newSession(db, request, user, secure) {
  clearSession(db, request, secure);
  db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(hashToken(token), user, Date.now() + ttl * 1000);
  return cookieValue(request, token, ttl, secure);
}
