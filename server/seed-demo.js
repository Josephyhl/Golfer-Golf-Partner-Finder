// Fills test accounts (emails ending in @example.test) with demo profiles, photos and
// game records so profiles have something to show. Real accounts are never changed.
// Run with: npm run seed:demo   (uses FAIRWAY_DB or server/data/fairway.sqlite)
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openDatabase } from "./data.js";
import { savePhoto, setupPhotos } from "./photos.js";

const personas = [
  { location: "Cambridge, MA", skill: "Intermediate", bio: "Weekend golfer who walks 9 at Fresh Pond most Saturdays. Working on my short game and always up for an early tee time.", base: [44, 92] },
  { location: "Somerville, MA", skill: "Beginner", bio: "Picked up golf last spring. Slow but steady, happy to play with anyone patient. Coffee after the round is on me.", base: [53, 108] },
  { location: "Brookline, MA", skill: "Advanced", bio: "Former college player, now chasing a single-digit handicap again. Love a fast pace and a friendly match.", base: [38, 79] },
  { location: "Newton, MA", skill: "Intermediate", bio: "Twilight rounds after work are my favorite. Usually ride a cart, always fix my ball marks.", base: [46, 95] },
  { location: "Dorchester, MA", skill: "Beginner", bio: "New to Boston and looking for a regular group. I play mostly at Franklin Park and the range in Quincy.", base: [55, 112] },
];
const w = (club, brand, model) => ({ club, brand, model });
const wedge = (loft, brand, model) => ({ loft, brand, model });
const bags = [
  { woods: [w("Driver", "TaylorMade", "Qi10"), w("3W", "TaylorMade", "Qi10")], hybrids: [w("4H", "TaylorMade", "Qi10 Rescue")],
    irons: { clubs: ["5", "6", "7", "8", "9", "PW"], brand: "Titleist", model: "T200" },
    wedges: [wedge(50, "Titleist", "Vokey SM10"), wedge(54, "Titleist", "Vokey SM10"), wedge(58, "Titleist", "Vokey SM10")],
    putter: { brand: "Odyssey", model: "White Hot OG #7" } },
  { woods: [w("Driver", "Callaway", "Paradym Ai Smoke"), w("5W", "Callaway", "Paradym Ai Smoke")], hybrids: [w("4H", "Callaway", "Paradym Ai Smoke"), w("5H", "Callaway", "Paradym Ai Smoke")],
    irons: { clubs: ["6", "7", "8", "9", "PW"], brand: "Callaway", model: "Paradym Ai Smoke" },
    wedges: [wedge(52, "Cleveland", "CBX 4 ZipCore"), wedge(56, "Cleveland", "CBX 4 ZipCore")],
    putter: { brand: "Odyssey", model: "Ai-ONE Rossie" } },
  { woods: [w("Driver", "Titleist", "TSR3"), w("3W", "Titleist", "TSR2")], hybrids: [],
    irons: { clubs: ["3", "4", "5", "6", "7", "8", "9", "PW"], brand: "Mizuno", model: "Pro 243" },
    wedges: [wedge(50, "Titleist", "Vokey SM10"), wedge(54, "Titleist", "Vokey SM10"), wedge(60, "Titleist", "Vokey SM10")],
    putter: { brand: "Scotty Cameron", model: "Special Select Newport 2" } },
  { woods: [w("Driver", "Ping", "G430 Max"), w("3W", "Ping", "G430 Max"), w("5W", "Ping", "G430 Max")], hybrids: [w("4H", "Ping", "G430")],
    irons: { clubs: ["5", "6", "7", "8", "9", "PW"], brand: "Ping", model: "i530" },
    wedges: [wedge(50, "Ping", "s159"), wedge(56, "Ping", "s159")],
    putter: { brand: "Ping", model: "PLD Anser" } },
  { woods: [w("Driver", "Cobra", "Darkspeed Max")], hybrids: [w("5H", "Cobra", "Darkspeed")],
    irons: { clubs: ["6", "7", "8", "9", "PW"], brand: "Cobra", model: "Darkspeed" },
    wedges: [wedge(56, "Cleveland", "Smart Sole 4")],
    putter: { brand: "Odyssey", model: "Tri-Hot 5K Two" } },
];
const courses = ["Fresh Pond Golf Course", "William J. Devine Golf Course", "Newton Commonwealth Golf Course",
  "George Wright Golf Course", "Brookline Golf Club at Putterham", "Ponkapoag Golf Course", "Leo J. Martin Memorial Golf Course"];

function daysAgo(days) {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

export function seedDemo(db) {
  setupPhotos(db);
  const image = (name) => ({ type: "image/jpeg", bytes: readFileSync(new URL("./demo/" + name, import.meta.url)) });
  const users = db.prepare("SELECT id, name FROM users WHERE email LIKE '%@example.test' ORDER BY id").all();
  users.forEach((user, index) => {
    const persona = personas[index % personas.length];
    db.prepare("UPDATE users SET location = ?, skill = ?, bio = ?, bag = ? WHERE id = ?")
      .run(persona.location, persona.skill, persona.bio, JSON.stringify(bags[index % bags.length]), user.id);
    db.prepare("DELETE FROM scores WHERE user_id = ?").run(user.id);
    const insert = db.prepare("INSERT INTO scores (user_id, course, date, holes, strokes) VALUES (?, ?, ?, ?, ?)");
    for (let game = 0; game < 8; game++) {
      const holes = game % 3 === 2 ? 18 : 9;
      const base = persona.base[holes === 9 ? 0 : 1];
      // Small, repeatable variation around the persona's typical score.
      const strokes = base + ((index * 7 + game * 5) % 7) - 3;
      insert.run(user.id, courses[(index + game * 2) % courses.length], daysAgo(5 + game * 9 + index), holes, strokes);
    }
    savePhoto(db, user.id, "avatar", image("avatar-" + (index % 5 + 1) + ".jpg"));
    savePhoto(db, user.id, "cover", image("cover-" + (index % 5 + 1) + ".jpg"));
  });
  return users.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.FAIRWAY_DB ?? fileURLToPath(new URL("./data/fairway.sqlite", import.meta.url));
  const db = openDatabase(path);
  console.log("Filled " + seedDemo(db) + " test accounts with demo info.");
  db.close();
}
