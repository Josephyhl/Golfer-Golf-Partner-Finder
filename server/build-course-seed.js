// Rebuilds courses-seed.json, the Greater Boston courses stored without a network call, from
// OpenStreetMap. Run with: npm run seed:courses
import { writeFileSync } from "node:fs";
import { CELL, cellKey, overpassCourses } from "./courses.js";

const cells = ["42,-71.5", "42,-71", "42.5,-71.5", "42.5,-71"];
const corners = cells.map((cell) => cell.split(",").map(Number));
const bounds = {
  south: Math.min(...corners.map(([south]) => south)), west: Math.min(...corners.map(([, west]) => west)),
  north: Math.max(...corners.map(([south]) => south)) + CELL, east: Math.max(...corners.map(([, west]) => west)) + CELL,
};
const courses = (await overpassCourses(bounds)).filter((course) => course.name?.trim() &&
  Number.isFinite(course.lat) && Number.isFinite(course.lng));
const seed = { source: "OpenStreetMap contributors, ODbL", fetched: Date.now(), cells: {} };
for (const cell of cells) {
  seed.cells[cell] = courses.filter((course) => cellKey(course.lat, course.lng) === cell)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, name, lat, lng, website, phone, hours }) => ({ id, name, lat, lng,
      ...(website && { website }), ...(phone && { phone }), ...(hours && { hours }) }));
}
writeFileSync(new URL("./courses-seed.json", import.meta.url), JSON.stringify(seed));
console.log("Stored " + Object.values(seed.cells).flat().length + " courses in " + cells.length + " cells.");
