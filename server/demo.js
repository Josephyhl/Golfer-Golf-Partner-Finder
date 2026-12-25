// One-click demo: each visitor gets a private, pre-filled world: their own account plus four
// golfers to play with, with rounds, messages and scores. Golfers only see others in the same
// world (see hiddenSql), so demo visitors and real golfers never meet. Worlds are removed after
// a day, and the oldest goes first when there are too many.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dateKey } from "../shared/contracts.js";
import { savePhoto } from "./photos.js";
import { bags, personas } from "./seed-demo.js";
import { HttpError } from "./validation.js";

export const DEMO_HOURS = 24;
const MAX_WORLDS = 100;

export function setupDemo(db) {
  db.exec("CREATE TABLE IF NOT EXISTS demo_worlds (id INTEGER PRIMARY KEY, created INTEGER NOT NULL) STRICT");
}

// Demo accounts can't sign in again (they have no password), so these would only get in the way.
export function notInDemo(db, user) {
  if (db.prepare("SELECT 1 FROM users WHERE id = ? AND world = id").get(user)) {
    throw new HttpError(403, "This isn't available in the demo. Create an account to use it.");
  }
}

export const isDemoVisitor = (db, user) => db.prepare("SELECT 1 FROM users WHERE id = ? AND world = id").get(user) !== undefined;

const courses = {
  freshPond: { name: "Fresh Pond Golf Course", lat: 42.38567, lng: -71.15548 },
  georgeWright: { name: "George Wright Golf Course", lat: 42.26766, lng: -71.13326 },
  devine: { name: "William J. Devine Golf Course", lat: 42.30054, lng: -71.09321 },
  newton: { name: "Newton Commonwealth Golf Course", lat: 42.3435, lng: -71.17356 },
  leoMartin: { name: "Leo Jerome Martin Memorial Golf Course", lat: 42.33222, lng: -71.2651 },
  ponkapoag: { name: "Ponkapoag Golf Course", lat: 42.19323, lng: -71.10759 },
  unicorn: { name: "Unicorn Golf Course", lat: 42.48661, lng: -71.11176 },
  presidents: { name: "Presidents Golf Course", lat: 42.27, lng: -71.04262 },
};

// The four golfers in every world, built on the seed personas (location, skill, bio, typical score).
const cast = [
  { name: "Maya Chen", persona: 0 },
  { name: "Sam Rivera", persona: 1 },
  { name: "Priya Nair", persona: 2 },
  { name: "Tom Walsh", persona: 3 },
];

const visitorBio = "This is the demo account. Join a round, message a golfer, log a score: it's all yours " +
  "for a day, and only you can see it.";

function removeWorld(db, world) {
  const members = "(SELECT id FROM users WHERE world = " + Number(world) + " AND email LIKE '%@example.test')";
  db.exec(`
    DELETE FROM messages WHERE sender IN ${members} OR recipient IN ${members};
    DELETE FROM reports WHERE reporter IN ${members} OR golfer IN ${members};
    DELETE FROM scores WHERE user_id IN ${members};
    DELETE FROM memberships WHERE user_id IN ${members} OR post_id IN (SELECT id FROM posts WHERE user_id IN ${members});
    DELETE FROM posts WHERE user_id IN ${members};
    DELETE FROM users WHERE id IN ${members};
  `);
  db.prepare("DELETE FROM demo_worlds WHERE id = ?").run(world);
}

// Worlds older than a day, and the oldest beyond the limit (leaving room for one more).
export function removeOldWorlds(db, nowMs = Date.now()) {
  const old = db.prepare("SELECT id FROM demo_worlds WHERE created <= ?").all(nowMs - DEMO_HOURS * 3_600_000);
  const extra = db.prepare("SELECT id FROM demo_worlds WHERE created > ? ORDER BY created DESC, id DESC LIMIT -1 OFFSET ?")
    .all(nowMs - DEMO_HOURS * 3_600_000, MAX_WORLDS - 1);
  for (const { id } of [...old, ...extra]) removeWorld(db, id);
  return old.length + extra.length;
}

// Builds a new world and returns the visitor's user id. `now` is the server clock (a Date).
export function createDemoWorld(db, now) {
  const nowMs = now.getTime();
  const day = (offset) => dateKey(new Date(nowMs + offset * 86_400_000));
  const image = (name) => ({ type: "image/jpeg", bytes: readFileSync(new URL("./demo/" + name, import.meta.url)) });
  const addUser = db.prepare(`INSERT INTO users (email, password, name, location, skill, bio, bag, world)
                              VALUES (?, '', ?, ?, ?, ?, ?, ?) RETURNING id`);
  const email = () => "demo-" + randomUUID() + "@example.test";

  db.exec("BEGIN IMMEDIATE");
  try {
    removeOldWorlds(db, nowMs);
    const you = addUser.get(email(), "Jordan Lee", "Boston, MA", "Intermediate", visitorBio, JSON.stringify(bags[4]), 0).id;
    db.prepare("UPDATE users SET world = id WHERE id = ?").run(you);
    db.prepare("INSERT INTO demo_worlds (id, created) VALUES (?, ?)").run(you, nowMs);
    savePhoto(db, you, "avatar", image("avatar-5.jpg"));
    savePhoto(db, you, "cover", image("cover-5.jpg"));

    const [maya, sam, priya, tom] = cast.map(({ name, persona }, index) => {
      const p = personas[persona];
      const id = addUser.get(email(), name, p.location, p.skill, p.bio, JSON.stringify(bags[persona]), you).id;
      savePhoto(db, id, "avatar", image("avatar-" + (index + 1) + ".jpg"));
      savePhoto(db, id, "cover", image("cover-" + (index + 1) + ".jpg"));
      return id;
    });

    const addPost = db.prepare(`INSERT INTO posts (user_id, course, town, distance, date, time, holes, style, spots, note, lat, lng)
                                VALUES (?, ?, '', 0, ?, ?, ?, '', ?, ?, ?, ?) RETURNING id`);
    const addMember = db.prepare("INSERT INTO memberships (post_id, user_id) VALUES (?, ?)");
    const round = (host, course, offset, time, holes, spots, note, members = []) => {
      const id = addPost.get(host, course.name, day(offset), time, holes, spots, note, course.lat, course.lng).id;
      for (const member of members) addMember.run(id, member);
      return id;
    };
    // Coming up: rounds to join, one you joined and one you host.
    round(maya, courses.freshPond, 1, "07:30", 9, 2, "Walking 9 before work. Coffee after if anyone's up for it.");
    round(priya, courses.georgeWright, 2, "08:00", 18, 3, "Steady pace, playing from the blues. All levels welcome.", [tom]);
    const samsRound = round(sam, courses.devine, 3, "16:30", 9, 2, "Twilight 9. I'm still learning, so patience appreciated!", [you]);
    const yourRound = round(you, courses.newton, 5, "09:15", 18, 3, "Morning 18. Ride or walk, either is fine.", [maya]);
    round(tom, courses.unicorn, 6, "06:45", 18, 1, "Early tee time and a quick pace.");
    round(priya, courses.presidents, 8, "10:30", 9, 3, "Relaxed 9 with a view of the harbor.");
    // Played: the newest has no score yet, so My rounds shows a reminder.
    round(maya, courses.freshPond, -2, "08:00", 9, 2, "", [you, sam]);
    const ponkapoag = round(you, courses.ponkapoag, -9, "10:00", 18, 3, "", [priya, tom]);
    const leoMartin = round(tom, courses.leoMartin, -16, "17:00", 9, 1, "", [you]);

    const addScore = db.prepare("INSERT INTO scores (user_id, course, date, holes, strokes, post_id) VALUES (?, ?, ?, ?, ?, ?)");
    addScore.run(you, courses.ponkapoag.name, day(-9), 18, 94, ponkapoag);
    addScore.run(priya, courses.ponkapoag.name, day(-9), 18, 81, ponkapoag);
    addScore.run(you, courses.leoMartin.name, day(-16), 9, 47, leoMartin);
    const yourScores = [[courses.freshPond, -24, 9, 45], [courses.newton, -31, 18, 97], [courses.devine, -40, 9, 49],
      [courses.georgeWright, -52, 18, 92], [courses.freshPond, -61, 9, 44], [courses.ponkapoag, -75, 18, 99]];
    for (const [course, offset, holes, strokes] of yourScores) addScore.run(you, course.name, day(offset), holes, strokes, null);
    const played = Object.values(courses);
    [maya, sam, priya, tom].forEach((id, index) => {
      const base = personas[cast[index].persona].base;
      for (let game = 0; game < 6; game++) {
        const holes = game % 3 === 2 ? 18 : 9;
        const strokes = base[holes === 9 ? 0 : 1] + ((index * 7 + game * 5) % 7) - 3;
        addScore.run(id, played[(index + game * 2) % played.length].name, day(-(4 + game * 9 + index)), holes, strokes, null);
      }
    });

    const addMessage = db.prepare("INSERT INTO messages (sender, recipient, body, post_id, created, read) VALUES (?, ?, ?, ?, ?, ?)");
    const ago = (hours) => nowMs - hours * 3_600_000;
    // Oldest first: conversations are listed by their newest message.
    addMessage.run(you, tom, "Great playing with you at Leo Martin. That chip on 7 was something.", null, ago(380), 1);
    addMessage.run(tom, you, "Thanks! Let's do it again soon. I post early rounds most weeks.", null, ago(378), 1);
    addMessage.run(maya, you, "Thanks for having me at Newton Commonwealth! Are you walking or riding?", yourRound, ago(30), 1);
    addMessage.run(you, maya, "Probably walking if the weather holds. You?", null, ago(29), 1);
    addMessage.run(sam, you, "Hey! Saw you joined my twilight 9 at Franklin Park. Fair warning, I'm new and my slice is real.",
      samsRound, ago(5), 0);
    addMessage.run(maya, you, "Walking too. See you on the first tee!", null, ago(2), 0);
    db.exec("COMMIT");
    return you;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
