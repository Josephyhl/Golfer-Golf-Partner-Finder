import { dateKey, HOLES, SKILLS, TEE_TIMES } from "../shared/contracts.js";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function invalid(field) {
  throw new HttpError(400, "Check the " + field + " field.");
}

function text(data, key, max, min = 1) {
  const value = typeof data[key] === "string" ? data[key].trim() : "";
  if (value.length < min || value.length > max) invalid(key);
  return value;
}

function integer(data, key, min, max) {
  const value = data[key];
  if (!Number.isInteger(value) || value < min || value > max) invalid(key);
  return value;
}

function choice(data, key, options) {
  if (!options.includes(data[key])) invalid(key);
  return data[key];
}

function date(data) {
  const value = text(data, "date", 10);
  const parsed = new Date(value + "T12:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.valueOf()) ||
      parsed.toISOString().slice(0, 10) !== value) invalid("date");
  return value;
}

export function credentials(data, registering) {
  const email = text(data, "email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("email");
  const { password } = data;
  if (typeof password !== "string" || password.length === 0) {
    invalid("password");
  }
  return { email, password, name: registering ? text(data, "name", 45) : undefined };
}

export function profileInput(data) {
  return {
    name: text(data, "name", 45), location: text(data, "location", 60),
    skill: choice(data, "skill", SKILLS), bio: text(data, "bio", 200, 0),
  };
}

export function postInput(data) {
  const roundDate = date(data);
  if (roundDate < dateKey()) invalid("date");
  return {
    course: text(data, "course", 80), date: roundDate, time: choice(data, "time", TEE_TIMES),
    holes: choice(data, "holes", HOLES),
    spots: integer(data, "spots", 1, 3), note: text(data, "note", 220, 0), ...location(data),
  };
}

// Optional course position from the map; both numbers or neither.
function location(data) {
  if (data.lat === undefined && data.lng === undefined) return { lat: null, lng: null };
  const { lat, lng } = data;
  if (typeof lat !== "number" || typeof lng !== "number" || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
    invalid("course location");
  }
  return { lat, lng };
}

export function scoreInput(data) {
  const played = date(data);
  if (played > dateKey()) invalid("date");
  const holes = choice(data, "holes", HOLES);
  return { course: text(data, "course", 80), date: played, holes, strokes: integer(data, "strokes", holes, 999) };
}
