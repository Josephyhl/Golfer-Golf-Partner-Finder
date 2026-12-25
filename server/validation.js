import { BAG, bagCount, dateKey, HOLES, PASSWORD_MIN, SKILLS, TEE_TIMES } from "../shared/contracts.js";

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
  if (typeof password !== "string" || password.length === 0 || password.length > 200) {
    invalid("password");
  }
  // Existing accounts may have shorter passwords, so only new accounts need the minimum.
  if (registering && password.length < PASSWORD_MIN) {
    throw new HttpError(400, "Use at least " + PASSWORD_MIN + " characters for your password.");
  }
  return { email, password, name: registering ? text(data, "name", 45) : undefined };
}

export function passwordChange(data) {
  const { current, password } = data;
  if (typeof current !== "string" || current.length === 0 || current.length > 200) invalid("current password");
  if (typeof password !== "string" || password.length < PASSWORD_MIN || password.length > 200) {
    throw new HttpError(400, "Use at least " + PASSWORD_MIN + " characters for the new password.");
  }
  if (password === current) throw new HttpError(400, "Choose a new password that's different from your current one.");
  return { current, password };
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

// What a host can change about a posted round (the course stays; cancel and repost to change it).
export function roundEditInput(data) {
  const roundDate = date(data);
  if (roundDate < dateKey()) invalid("date");
  return {
    date: roundDate, time: choice(data, "time", TEE_TIMES), holes: choice(data, "holes", HOLES),
    spots: integer(data, "spots", 1, 3), note: text(data, "note", 220, 0),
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

function clubName(data, key, max) {
  const value = data[key] ?? "";
  if (typeof value !== "string" || value.trim().length > max) invalid("bag");
  return value.trim();
}

function clubList(data, key, choices, field) {
  const list = data[key] ?? [];
  if (!Array.isArray(list) || list.length > choices.length) invalid("bag");
  const seen = new Set();
  return list.map((club) => {
    if (!club || typeof club !== "object" || !choices.includes(club[field]) || seen.has(club[field])) invalid("bag");
    seen.add(club[field]);
    return { [field]: club[field], brand: clubName(club, "brand", 30), model: clubName(club, "model", 40) };
  }).sort((a, b) => choices.indexOf(a[field]) - choices.indexOf(b[field]));
}

export function bagInput(data) {
  const irons = data.irons ?? {};
  if (typeof irons !== "object" || !Array.isArray(irons.clubs ?? []) ||
      new Set(irons.clubs ?? []).size !== (irons.clubs ?? []).length ||
      (irons.clubs ?? []).some((club) => !BAG.irons.includes(club))) invalid("bag");
  const putter = data.putter;
  if (putter !== null && putter !== undefined && typeof putter !== "object") invalid("bag");
  const bag = {
    woods: clubList(data, "woods", BAG.woods, "club"),
    hybrids: clubList(data, "hybrids", BAG.hybrids, "club"),
    irons: {
      clubs: [...(irons.clubs ?? [])].sort((a, b) => BAG.irons.indexOf(a) - BAG.irons.indexOf(b)),
      brand: clubName(irons, "brand", 30), model: clubName(irons, "model", 40),
    },
    wedges: clubList(data, "wedges", BAG.wedges, "loft"),
    putter: putter ? { brand: clubName(putter, "brand", 30), model: clubName(putter, "model", 40) } : null,
  };
  if (bagCount(bag) > BAG.maxClubs) throw new HttpError(400, "A bag can hold up to " + BAG.maxClubs + " clubs.");
  return bag;
}

export function scoreInput(data) {
  const played = date(data);
  if (played > dateKey()) invalid("date");
  const holes = choice(data, "holes", HOLES);
  return { course: text(data, "course", 80), date: played, holes, strokes: integer(data, "strokes", holes, 999) };
}
