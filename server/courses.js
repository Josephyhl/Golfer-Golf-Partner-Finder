import { readFileSync } from "node:fs";
import { HttpError } from "./validation.js";

// Public Overpass servers; each is often busy, so a slow or failing one gets a backup.
const overpassUrls = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const backupAfterMs = 4000;
// Servers that answered lately are asked first; one that failed in the last few minutes is asked last.
const serverHealth = new Map();
const failurePenaltyMs = 5 * 60 * 1000;
export function rankedServers(now = Date.now()) {
  const state = (url) => serverHealth.get(url) ?? { ok: 0, failed: 0 };
  const recentlyFailed = (url) => state(url).failed > state(url).ok && now - state(url).failed < failurePenaltyMs;
  return [...overpassUrls].sort((a, b) => recentlyFailed(a) - recentlyFailed(b) || state(b).ok - state(a).ok ||
    overpassUrls.indexOf(a) - overpassUrls.indexOf(b));
}
function noteServer(url, ok) {
  const state = serverHealth.get(url) ?? { ok: 0, failed: 0 };
  serverHealth.set(url, { ...state, [ok ? "ok" : "failed"]: Date.now() });
}
export const CELL = 0.5;
// Default search radius; the home map asks for one that covers its view, up to MAX_RADIUS_KM.
const radiusKm = 25;
export const MAX_RADIUS_KM = 60;
const refreshMs = 30 * 24 * 60 * 60 * 1000;
const seed = JSON.parse(readFileSync(new URL("./courses-seed.json", import.meta.url), "utf8"));

function distanceKm(a, b) {
  const rad = (degrees) => degrees * Math.PI / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export const cellKey = (lat, lng) => Math.floor(lat / CELL) * CELL + "," + Math.floor(lng / CELL) * CELL;

async function askOverpass(url, query, signal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Golfer/0.1 (+https://golfer-partner-finder.fly.dev)" },
    body: new URLSearchParams({ data: query }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok) throw new Error("answered " + response.status);
  return (await response.json()).elements ?? [];
}

// Runs an Overpass query and returns its elements. It starts with the first server and brings
// in the next one when a server fails or takes longer than a few seconds; the first answer wins.
function overpass(query) {
  const controller = new AbortController();
  const urls = rankedServers();
  return new Promise((resolve, reject) => {
    let next = 0;
    let running = 0;
    let done = false;
    let timer;
    const launch = () => {
      clearTimeout(timer);
      if (done || next >= urls.length) return;
      const url = urls[next++];
      running += 1;
      askOverpass(url, query, controller.signal).then((elements) => {
        if (done) return;
        done = true;
        noteServer(url, true);
        clearTimeout(timer);
        controller.abort();
        resolve(elements);
      }, (error) => {
        running -= 1;
        if (done) return;
        noteServer(url, false);
        console.warn("Overpass " + url + " failed: " + error.message);
        if (next < urls.length) launch();
        else if (running === 0) {
          done = true;
          reject(new Error("No Overpass server answered."));
        }
      });
      timer = setTimeout(launch, backupAfterMs);
    };
    launch();
  });
}

// A course's website as an https/http URL ("www.club.com" gets https://), or null.
export function cleanWebsite(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim().split(/[;\s]/)[0];
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : "https://" + text);
    return ["https:", "http:"].includes(url.protocol) && url.hostname.includes(".") && url.href.length <= 300 ? url.href : null;
  } catch {
    return null;
  }
}

// The first phone number, if it looks like one.
export function cleanPhone(value) {
  const text = typeof value === "string" ? value.split(";")[0].trim() : "";
  return /^\+?[0-9 ().-]{7,25}$/.test(text) ? text : null;
}

// OpenStreetMap opening_hours text ("Mo-Fr 07:00-dusk; Sa,Su 06:00-dusk"); the page formats it.
const cleanHours = (value) => typeof value === "string" && value.trim() && value.length <= 200 ? value.trim() : null;

// Asks OpenStreetMap, through the public Overpass API, for named golf courses in one map cell,
// with the website, phone and opening hours when the course lists them.
export async function overpassCourses({ south, west, north, east }) {
  const elements = await overpass('[out:json][timeout:25];nwr["leisure"="golf_course"]["name"](' +
    [south, west, north, east].join(",") + ");out center tags;");
  return elements.map(({ type, id, tags = {}, lat, lon, center }) => ({
    id: type + "/" + id, name: tags.name, lat: lat ?? center?.lat, lng: lon ?? center?.lon,
    website: cleanWebsite(tags.website ?? tags["contact:website"] ?? tags.url),
    phone: cleanPhone(tags.phone ?? tags["contact:phone"]),
    hours: cleanHours(tags.opening_hours),
  }));
}

// The state or province containing a point, as the part after the dash of its ISO 3166-2 code
// ("US-MA" gives "MA"), or "" when OpenStreetMap has none there.
export async function overpassRegion({ lat, lng }) {
  const elements = await overpass("[out:json][timeout:15];is_in(" + lat + "," + lng +
    ')->.a;area.a["admin_level"="4"]["ISO3166-2"];out tags;');
  const code = elements.map((element) => element.tags?.["ISO3166-2"]).find(Boolean) ?? "";
  return /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(code) ? code.split("-")[1] : "";
}

// Looks up regions for town positions (never a golfer's own position) and keeps them in SQLite.
export function createRegionFinder(db, source = overpassRegion) {
  db.exec("CREATE TABLE IF NOT EXISTS regions (place TEXT PRIMARY KEY, code TEXT NOT NULL, fetched INTEGER NOT NULL) STRICT");
  const pending = new Map();
  // With download false (guests), only stored answers are used.
  return async function findRegion(lat, lng, { download = true } = {}) {
    const place = lat.toFixed(2) + "," + lng.toFixed(2);
    const row = db.prepare("SELECT code FROM regions WHERE place = ?").get(place);
    if (row || !download) return row?.code || null;
    if (!pending.has(place)) {
      pending.set(place, source({ lat: Number(lat.toFixed(2)), lng: Number(lng.toFixed(2)) })
        .then((code) => {
          db.prepare("INSERT OR REPLACE INTO regions VALUES (?, ?, ?)").run(place, code, Date.now());
          return code || null;
        })
        .catch((error) => { console.error(error); return null; })
        .finally(() => pending.delete(place)));
    }
    return pending.get(place);
  };
}

// Serves nearby courses from SQLite, fetching each 0.5° map cell from `source` once and
// refreshing it monthly. Cells in courses-seed.json are stored without a network call.
export function createCourseFinder(db, source = overpassCourses) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS course_cells (cell TEXT PRIMARY KEY, fetched INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY, cell TEXT NOT NULL, name TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS courses_lat_lng ON courses(lat, lng);
  `);
  // Added later: website, phone and opening hours. Cells stored before then are looked up again
  // (the old copy is used until that works), and seed cells are stored again from the new seed.
  const columns = db.prepare("PRAGMA table_info(courses)").all().map(({ name }) => name);
  if (!columns.includes("website")) {
    db.exec(`ALTER TABLE courses ADD COLUMN website TEXT; ALTER TABLE courses ADD COLUMN phone TEXT;
             ALTER TABLE courses ADD COLUMN hours TEXT; UPDATE course_cells SET fetched = 0;`);
    const forget = db.prepare("DELETE FROM course_cells WHERE cell = ?");
    for (const cell of Object.keys(seed.cells)) forget.run(cell);
  }
  // Cells being looked up, each mapped to its shared lookup (true once stored).
  const pending = new Map();

  function store(cell, courses, fetched) {
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM courses WHERE cell = ?").run(cell);
      const insert = db.prepare(`INSERT OR REPLACE INTO courses (id, cell, name, lat, lng, website, phone, hours)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const course of courses) {
        if (typeof course.id !== "string" || typeof course.name !== "string" || !course.name.trim() ||
            !Number.isFinite(course.lat) || !Number.isFinite(course.lng)) continue;
        insert.run(course.id, cell, course.name.trim().slice(0, 80), course.lat, course.lng,
          cleanWebsite(course.website), cleanPhone(course.phone), cleanHours(course.hours));
      }
      db.prepare("INSERT OR REPLACE INTO course_cells VALUES (?, ?)").run(cell, fetched);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  for (const [cell, courses] of Object.entries(seed.cells)) {
    if (!db.prepare("SELECT 1 FROM course_cells WHERE cell = ?").get(cell)) store(cell, courses, seed.fetched);
  }

  // Looks up several cells with one query over their combined bounds, then stores each cell,
  // so moving the map sends one request instead of one per cell.
  function fetchCells(cells) {
    const corners = cells.map((cell) => cell.split(",").map(Number));
    const bounds = {
      south: Math.min(...corners.map(([south]) => south)), west: Math.min(...corners.map(([, west]) => west)),
      north: Math.max(...corners.map(([south]) => south)) + CELL, east: Math.max(...corners.map(([, west]) => west)) + CELL,
    };
    const lookup = source(bounds)
      .then((courses) => {
        const fetched = Date.now();
        for (const cell of cells) {
          store(cell, courses.filter((course) => Number.isFinite(course.lat) && Number.isFinite(course.lng) &&
            cellKey(course.lat, course.lng) === cell), fetched);
        }
        return true;
      })
      .catch((error) => { console.error(error); return false; })
      .finally(() => { for (const cell of cells) pending.delete(cell); });
    for (const cell of cells) pending.set(cell, lookup);
  }

  // Returns the courses near a point and how many map cells there have no stored data yet.
  // With download false (guests), only stored cells are used and nothing is fetched.
  return async function findCourses(lat, lng, { download = true, radius = radiusKm } = {}) {
    const dLat = radius / 111;
    const dLng = radius / (111 * Math.max(Math.cos(lat * Math.PI / 180), 0.05));
    // Every cell the search box touches.
    const cells = new Set();
    for (let y = Math.floor((lat - dLat) / CELL) * CELL; y < lat + dLat; y += CELL) {
      for (let x = Math.floor((lng - dLng) / CELL) * CELL; x < lng + dLng; x += CELL) cells.add(cellKey(y + CELL / 2, x + CELL / 2));
    }
    const fetchedAt = (cell) => db.prepare("SELECT fetched FROM course_cells WHERE cell = ?").get(cell)?.fetched;
    if (download) {
      const due = [...cells].filter((cell) => !pending.has(cell) && !(fetchedAt(cell) > Date.now() - refreshMs));
      if (due.length) fetchCells(due);
      await Promise.all([...cells].map((cell) => pending.get(cell)));
    }
    // A stale cell is still usable when its refresh fails.
    const missing = [...cells].filter((cell) => fetchedAt(cell) === undefined).length;
    if (download && missing === cells.size) {
      throw new HttpError(502, "Could not load nearby courses. Type the course name instead.");
    }
    const center = { lat, lng };
    const seen = new Set();
    const courses = db.prepare(`SELECT name, lat, lng, website, phone, hours FROM courses
                                WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`)
      .all(lat - dLat, lat + dLat, lng - dLng, lng + dLng)
      .map((course) => ({ ...course, km: Math.round(distanceKm(center, course) * 10) / 10 }))
      .filter((course) => course.km <= radius)
      .sort((a, b) => a.km - b.km)
      .filter((course) => !seen.has(course.name.toLowerCase()) && seen.add(course.name.toLowerCase()))
      .slice(0, 400);
    return { courses, missing };
  };
}
