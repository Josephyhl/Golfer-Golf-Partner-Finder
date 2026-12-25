import { readFileSync } from "node:fs";
import { HttpError } from "./validation.js";

// Public Overpass servers, tried in order; each is often busy, so any one may fail.
const overpassUrls = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
export const CELL = 0.5;
const radiusKm = 25;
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

// Runs an Overpass query, trying each public server in turn, and returns its elements.
async function overpass(query) {
  for (const url of overpassUrls) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "FairwayClub/0.1" },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return (await response.json()).elements ?? [];
      console.warn("Overpass " + url + " answered " + response.status);
    } catch (error) {
      console.warn("Overpass " + url + " failed: " + error.message);
    }
  }
  throw new Error("No Overpass server answered.");
}

// Asks OpenStreetMap, through the public Overpass API, for named golf courses in one map cell.
export async function overpassCourses({ south, west, north, east }) {
  const elements = await overpass('[out:json][timeout:25];nwr["leisure"="golf_course"]["name"](' +
    [south, west, north, east].join(",") + ");out center tags;");
  return elements.map((element) => ({
    id: element.type + "/" + element.id, name: element.tags?.name,
    lat: element.lat ?? element.center?.lat, lng: element.lon ?? element.center?.lon,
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
  const pending = new Map();

  function store(cell, courses, fetched) {
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM courses WHERE cell = ?").run(cell);
      const insert = db.prepare("INSERT OR REPLACE INTO courses VALUES (?, ?, ?, ?, ?)");
      for (const course of courses) {
        if (typeof course.id !== "string" || typeof course.name !== "string" || !course.name.trim() ||
            !Number.isFinite(course.lat) || !Number.isFinite(course.lng)) continue;
        insert.run(course.id, cell, course.name.trim().slice(0, 80), course.lat, course.lng);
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

  async function ensureCell(cell, download) {
    const row = db.prepare("SELECT fetched FROM course_cells WHERE cell = ?").get(cell);
    if (!download) return Boolean(row);
    if (row && row.fetched > Date.now() - refreshMs) return true;
    if (!pending.has(cell)) {
      const [south, west] = cell.split(",").map(Number);
      pending.set(cell, source({ south, west, north: south + CELL, east: west + CELL })
        .then((courses) => { store(cell, courses, Date.now()); return true; })
        .catch((error) => { console.error(error); return false; })
        .finally(() => pending.delete(cell)));
    }
    // A stale cell is still usable when the refresh fails.
    return await pending.get(cell) || Boolean(row);
  }

  // With download false (guests), only stored cells are used and nothing is fetched.
  return async function findCourses(lat, lng, { download = true } = {}) {
    const dLat = radiusKm / 111;
    const dLng = radiusKm / (111 * Math.max(Math.cos(lat * Math.PI / 180), 0.05));
    const cells = new Set();
    for (const y of [lat - dLat, lat + dLat]) {
      for (const x of [lng - dLng, lng + dLng]) cells.add(cellKey(y, x));
    }
    const ready = await Promise.all([...cells].map((cell) => ensureCell(cell, download)));
    if (download && !ready.some(Boolean)) {
      throw new HttpError(502, "Could not load nearby courses. Type the course name instead.");
    }
    const center = { lat, lng };
    const seen = new Set();
    return db.prepare("SELECT name, lat, lng FROM courses WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?")
      .all(lat - dLat, lat + dLat, lng - dLng, lng + dLng)
      .map((course) => ({ ...course, km: Math.round(distanceKm(center, course) * 10) / 10 }))
      .filter((course) => course.km <= radiusKm)
      .sort((a, b) => a.km - b.km)
      .filter((course) => !seen.has(course.name.toLowerCase()) && seen.add(course.name.toLowerCase()))
      .slice(0, 150);
  };
}
