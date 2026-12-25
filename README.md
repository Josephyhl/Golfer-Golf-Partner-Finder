# Golfer

[![CI](https://github.com/Josephyhl/Golfer-Golf-Partner-Finder/actions/workflows/ci.yml/badge.svg)](https://github.com/Josephyhl/Golfer-Golf-Partner-Finder/actions/workflows/ci.yml)

**Find people to play golf with near you.** Golfer puts the golf courses around you on a map, shows the rounds other
golfers have posted with open spots, and lets you join one, message the host, and log your score after you play.

**Live: [golfer-partner-finder.fly.dev](https://golfer-partner-finder.fly.dev)**: press **Try the demo** to look around
with a sample account, no sign-up needed.

![Golfer home page: a map of Greater Boston with golf course pins and the nearby rounds list](docs/screenshots/home.jpg)

## Features

- **Course map.** Courses near you are loaded from OpenStreetMap as you move the map. Courses with
  rounds posted get a dark pin with a count, and the header names your town ("CAMBRIDGE, MA").
- **Post and join rounds.** Pick a course on the map, a tee time and 1–3 open spots. The picked course
  shows its hours, a link to book a tee time and its phone number. Joining enforces the spot limit,
  even when two people tap Join at the same moment.
- **Rounds you've played.** A round moves to Played at its tee time. You log your score from it, and it
  feeds your 9- and 18-hole averages.
- **Messages.** Message a round's host. A stranger can send one message until you reply, which keeps
  spam down. Hosts who edit or cancel a round notify their players automatically.
- **Profiles.** A photo, a cover image, skill level, scoring history, and what's in the bag (up to 14 clubs).
- **Safety.** Report a profile, a round or a conversation, and block golfers both ways. A moderation
  command reviews reports and can suspend accounts. You can delete your own account from Settings.
- **English and 简体中文.** The whole interface, including dates, server errors and automatic notices.

| | |
| --- | --- |
| ![A round's window with the course map, players, and Leave round and Message buttons](docs/screenshots/round.jpg) | ![My rounds: an upcoming round and two played rounds, one with a logged score](docs/screenshots/my-rounds.jpg) |
| **Round details:** course location, players, join or message the host | **My rounds:** upcoming and played, with a score from each round |
| ![A message conversation between two golfers about a round](docs/screenshots/messages.jpg) | ![A golfer profile with a cover photo, bio, scoring averages and the clubs in the bag](docs/screenshots/profile.jpg) |
| **Messages:** private chat that notes which round it's about | **Profile:** averages, recent games and the bag |

<p align="center"><img src="docs/screenshots/mobile-zh.jpg" width="300" alt="The home page on a phone, in Simplified Chinese"><br><b>On a phone, in Simplified Chinese</b></p>

## How it's built

Plain Node.js and browser JavaScript, with almost no dependencies (MapLibre GL is the only one):

- **Server:** `node:http` and the built-in `node:sqlite` database. There's no web framework and no ORM,
  just a small router and prepared statements. Where two requests could collide, a transaction or a
  unique index decides (two golfers joining the last spot, logging a round's score twice).
- **Client:** one HTML page and plain JavaScript modules, no build step. Its own date and list pickers
  (`client/pickers.js`) keep the controls consistent across browsers, and `client/i18n.js` translates the
  page in place.
- **Shared rules:** `shared/contracts.js` holds the API paths, allowed values and Eastern-time helpers,
  used by both the browser and the server, so validation can't drift apart.
- **Security:** argon2id password hashing, hashed session tokens in an HttpOnly cookie, sign-in rate
  limiting, a strict Content Security Policy (no inline scripts or styles), a same-origin check on every
  write, and input validation on every request.
- **Privacy:** your exact location never leaves the browser. Distances are worked out on the page, and
  the server only ever sees the bounds of a map area or the public point of a town.
- **Course data:** courses come from the public Overpass API, cached in SQLite in 0.5° map cells and
  refreshed monthly. Several Overpass servers are tried in parallel when one is slow, and Greater Boston is
  bundled so the app works even when Overpass is down.
- **Time zones:** tee times are Eastern time. A round counts as played the moment its tee time passes,
  whatever time zone the server or browser is in.
- **Tests:** end-to-end tests (`node --test`) start the real server on a temporary database and cover
  accounts, rounds, messages, scores, blocking, reports, account deletion and the demo. GitHub Actions
  runs them on every push and pull request (`.github/workflows/ci.yml`).

## Getting started

Requires Node.js 24.7 or later.

```sh
npm ci
npm run dev        # http://127.0.0.1:3000
npm test
npm run seed:demo  # optional: sample bios, photos, bags and scores for @example.test accounts
```

The database is created automatically at `server/data/golfer.sqlite`. To try the shared feed, create
one account in a regular browser window and another in a private window.

| Directory | What's in it |
| --- | --- |
| `client/` | The page, styles, app logic, pickers and translations |
| `server/` | HTTP API, sessions, validation, SQLite, course lookups, messages, moderation |
| `shared/` | API paths, allowed values, Eastern-time helpers and scoring averages |
| `docs/` | Screenshots for this README |

## Progress

Last updated: 2026-12-25. Tests: `npm test` passes (19 end-to-end tests).

Done:

- Accounts: register (passwords need at least 8 characters), sign in, sign out; argon2id password hashing, hashed
  session tokens in an HttpOnly cookie, 7-day sessions, sign-in rate limiting.
- Rounds feed: anyone can browse upcoming rounds; signed-in golfers can post a
  round (course, date, tee time in 15-minute steps from 5:00 AM to 8:00 PM,
  9/18 holes, 1–3 spots, note). The form shows a draggable, minimal map centered on the
  golfer's location (Boston if location is blocked) with pins for nearby golf
  courses; tapping a pin fills in the course name.
- Home map: the home page opens on a large map centered on your location (Boston
  if location is blocked), with a blue dot for you and a pin for each nearby
  golf course. The label above the title shows your town and state (e.g.
  "CAMBRIDGE, MA"): the town comes from the map's own place names in the
  browser, and only that town's public map point goes to the server, which looks
  up its state once through Overpass and stores it. The Nearby rounds subtitle names
  the area's main city the same way ("Find an open spot around Boston" from
  Cambridge, "around San Francisco" from San Mateo): the most important city on
  the map within 60 km; "near you" until the map knows your location. A locate button above the zoom
  buttons brings the map back to you. Courses with rounds posted get a dark pin with a count. Every pin shows down to zoom 8.5 (about the
  whole San Francisco Bay Area or Greater Boston); below that only the dark pins
  stay, and below zoom 7 all pins hide so the map doesn't fill up. Tapping a
  course opens a window listing its upcoming rounds (tap one for details), or
  "Post a round here" to start a post with that course filled in. Guests see
  the stored courses too; only signed-in golfers make the server look up new areas.
- Hosting: the host sees Edit round and Cancel round in the round window.
  Editing changes the date, tee time, holes, open spots (never below the
  players already joined) and notes; the course stays. If the date, time or
  holes change, every player who joined gets an automatic notice in Messages.
  Canceling asks for confirmation, removes the round, and sends each player a
  "Round canceled" notice. Notices don't count toward the one-message rule.
- Joining: join and leave a round; capacity is enforced in a transaction.
  Filter by holes and by distance from you (within 5, 10, 25 or 50 miles);
  round cards show how far away each course is. Distances are worked out in
  the browser; rounds without a known course position only show under "Any
  distance". Manual refresh.
- My rounds: an Upcoming section (rounds you host or joined, with Leave round)
  and a Played section. A round counts as played once its tee time passes
  (Eastern time): it leaves Discover and the map, can't be joined, edited or
  canceled, and only its players can still open it (read-only, with "Played
  on …"). Played cards show who you played with and a Log score button that
  fills in the course, date and holes from the round; each golfer logs one
  score per round, and the card then shows "You shot 86" (tap to edit or
  delete). Played shows 10 at a time with Show more. A banner asks about a
  round played in the last 3 days without a score; dismissing it is
  remembered in the browser. New and edited rounds need a tee time that
  hasn't passed.
- Brand: the app is called Golfer. The logo is the corner flag (⚑). Your
  profile and other golfers' profiles show "N rounds on Golfer" next to the
  name: rounds hosted or joined whose tee time has passed.
- Language: Settings has a Language card (also for guests) with English and
  简体中文. The choice is saved in the browser; the first visit follows the
  browser's language. `client/i18n.js` holds the Chinese dictionary keyed by
  the English text: the page's built-in text is swapped in place, text the
  app writes goes through `t()`, dates and times use the chosen locale (24-hour
  times in Chinese), and server errors and round notices (stored in English)
  are translated when shown. User content (names, course names, notes,
  messages) is not translated. Map control text follows the language when a
  map is created, so it updates on the next page load.
- Round details: clicking a round (feed or My rounds) opens a window with the
  course, date and time, a map pin for the course, and Join/Leave. Signed-in
  golfers also see the host and players; clicking one shows their name,
  location, skill and bio. The course position is saved when the host picks a
  map pin, or looked up by course name for typed names.
- Header: menu button at the top left opens a side panel that slides in from the
  left (Discover, My rounds, Messages, My profile, Settings, Post a round, your account), and a round
  account button at the top right; when signed in it opens a Settings menu
  with My profile, Edit profile and Sign out.
- Settings page: your name, photo and email (only you see the email), Edit
  profile, Change password, whether the browser shares your location (with a
  button to allow it when the browser hasn't asked yet), and Sign out.
- Change password: needs your current password and a new one of at least 8
  characters (rate-limited like sign-in). It signs out your other devices and
  gives this one a fresh session.
- Consistent controls: every dropdown and date field uses the site's own
  styled list and calendar (`client/pickers.js`) instead of the browser's.
- Profile: edit name, location, skill level and bio; upload a profile photo
  and a cover image (cropped in the browser to 400×400 and 1500×500, stored in
  SQLite). Change them from the profile card or Edit profile. Photos show in
  the header, round cards, player lists and profiles.
- What's in the bag: beside My profile, a card lists the golfer's woods,
  hybrids, iron set (one brand and model, e.g. "5–PW Titleist T200"), wedges by
  loft and putter, with brand and model. Edit bag enforces the 14-club limit.
- Golfer profiles (from a round's player list) show the cover, photo, skill,
  bio, 9- and 18-hole averages, rounds logged, the five most recent games and
  the bag.
- Demo data: `npm run seed:demo` fills accounts whose email ends in
  `@example.test` with sample bios, photos (`server/demo/`), bags and game records.
  Other accounts are never changed.
- Messages: from a round's window, a signed-in golfer can message the host
  privately (the message notes which round it is about). Until the other
  golfer replies, you can send only one message; after a reply you can chat
  freely. The Messages page lists conversations with unread counts, and a red
  badge on the menu shows unread messages (checked every 20 seconds).
- Scores: edit or delete any of your recent games from My profile (Edit on each
  game opens the score window with a Delete option that asks to confirm).
  Log a round; recent five games, 9-hole and 18-hole averages, and the
  five most-played courses with best score.
- Delete account: Settings → Delete account asks for your password, then
  removes your profile, photos, scores, messages, blocks and sign-ins, and
  cancels the upcoming rounds you host (their players get a notice). Only a row
  with your id and the name "Deleted golfer" stays, so rounds already played
  still show who played; the email can be used again. (App Store rule 5.1.1.)
- Report and block (App Store rule 1.2): golfers can report a profile (from the
  golfer window), a round ("Report this round") or a conversation (Report in
  the thread header), with a reason and optional details, and block from the
  same places or from the report itself. A report keeps a copy of the profile,
  the round and the last 30 messages, so edits don't erase it; each golfer can
  send 10 a day. A block works both ways: neither sees the other's rounds,
  profile or conversation, they can't message or join each other's rounds, and
  each leaves the other's upcoming rounds. The blocked golfer isn't told.
  Settings lists blocked golfers with Unblock.
- Moderation: `npm run admin -- reports` lists open reports (the server also
  logs each new one), `show <report>` prints one with its copy, and
  `resolve`/`dismiss <report> [note]` close it. `suspend <golfer>` signs them
  out, refuses their sign-in, hides them like a block for everyone, cancels
  their upcoming rounds and resolves their open reports (`unsuspend` lifts it).
  `remove-round <round>` and `clear-profile <golfer>` take down content, and
  `golfer <golfer>` shows their report history. Apple expects reports to be
  acted on within 24 hours.
- One-click demo: "Try the demo" (on the home map, in the menu and in the
  sign-in window) gives each visitor a private, filled-in world of their own:
  the account "Jordan Lee" plus four golfers with photos, bags and scores, six
  upcoming rounds around Boston (one joined, one hosted), three played rounds
  (the newest without a score, so the reminder shows) and three conversations,
  two unread. Golfers only see others in the same world, so demo visitors and
  real golfers never see or message each other (`users.world`, checked in
  `hiddenSql`). A banner says it's the demo; the account has no password, so
  signing out (or "Create your own account") ends it, and it can't change a
  password, delete itself or file reports. Worlds are removed after 24 hours,
  and the oldest goes first beyond 100 (`server/demo.js`).
- Security basics: same-origin check on API writes, CSP, JSON size limit,
  input validation shared through `shared/contracts.js`.

Not done yet:

- Password reset and email verification.
- The unused legacy `style`, `town` and `distance`
  columns in the database.

## Map and course data

The map uses MapLibre GL (installed with `npm ci` and served from
`/vendor/`) with OpenFreeMap's free vector tiles. The client recolors the
Positron style toward a soft, Apple Maps–like look and hides buildings, small
roads and minor labels. Nearby
courses come from OpenStreetMap through the public Overpass API and are served
by `/api/courses`; guests get only courses already stored, and only signed-in golfers trigger new lookups. The server splits the map into 0.5° cells,
fetches a cell the first time someone looks there, stores it in SQLite and
refreshes it monthly; only the cell's bounds are sent out, never the golfer's
position. Greater Boston is bundled in `server/courses-seed.json` (© OpenStreetMap
contributors, ODbL), so it works even when Overpass is down, which is common.
Rebuild it with `npm run seed:courses`.
Each course also keeps the website, phone and opening hours OpenStreetMap lists for it. Post a round
shows them for the picked course: the website as "Book a tee time" (or a web search for the course's
tee times when none is listed) and the hours as readable lines ("Mon–Fri 7 AM–sunset"). Around Boston
most courses list a website (146 of 165) and phone (132), but few list hours (3), so the box often
says to check the website.
The home map asks for a radius that covers its whole view (center to corner,
5–60 km; other lookups use 25 km). When the map stops moving, all the new cells in that area are fetched in one Overpass
query. If a server is slow (4 s) or fails, the next one is tried in parallel and
the first answer wins. Servers that answered lately are asked first, and one that failed in the last five minutes is asked last, so an outage costs one slow lookup instead of one per lookup. The response says how many cells are still missing, and
the home map shows a pill at the bottom: "Finding golf courses…" while loading,
"↻ Search this area" to retry a failed area, "Sign in to see courses here" for
guests in an area not stored yet, and "Zoom in to find courses" below zoom 8.
The same Overpass servers answer which state a town is in (rounded to about
1 km and stored in SQLite, so each town is looked up once).
Overpass has usage limits; a busy site should switch to a paid course data
provider.

## Running on a server

Golfer runs on Fly.io at https://golfer-partner-finder.fly.dev (`fly.toml`, `Dockerfile`): one machine
in `iad` with SQLite on a 1 GB volume at `/data` (daily snapshots, kept 5 days). The machine stops when
idle and starts on the next visit. Deploy changes with `fly deploy`; review reports with
`fly ssh console -C "npm run admin -- reports"`.

A push to `main` deploys by itself after the tests pass, once GitHub has a deploy key for the app
(until then the deploy step is skipped). Save one with:

```bash
fly tokens create deploy -x 8760h | gh secret set FLY_API_TOKEN
```

Elsewhere:

Use a Node host with a persistent disk for SQLite. Set `GOLFER_DB` to a path on
that disk (`npm run admin` reads the same variable). Run behind HTTPS with `NODE_ENV=production` and `APP_ORIGIN` set to
the browser-facing HTTPS origin with no trailing slash. Set `HOST` and `PORT`
to the host's listen interface and port as needed. Behind a proxy, set `CLIENT_IP_HEADER` to the header
holding the visitor's address (`fly-client-ip` on Fly.io), so sign-in rate limits apply per visitor. The private static demo URL
is a separate deployment.
