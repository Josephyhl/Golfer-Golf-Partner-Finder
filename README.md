# Fairway Club

A Greater Boston golf partner finder. Browse upcoming rounds, post or join a
round with an account, and keep your own scoring history.

## Local development

Requires Node.js 24.7 or later. From the repository root:

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:3000. The database is created automatically at
`server/data/fairway.sqlite`. To see the shared feed, create one account in a
regular browser window and another in a private window. Publish a round from
one and refresh the feed in the other.

```sh
npm test
```

## Workspaces

| Directory | Responsibility |
| --- | --- |
| `client/` | Home feed, filters, account forms, profile and score UI |
| `server/` | HTTP API, sessions, request validation and SQLite |
| `shared/` | API paths, allowed values, Eastern date handling and scoring averages |

The database stores accounts, golfer profiles, posts, memberships, sessions and
scores. Joining uses a transaction to enforce capacity. The feed displays the
host's public display name. Scores are currently visible only to their owner.
The recent game uses the date played, and 9-hole and 18-hole averages are
computed from their respective total-stroke records.

The previous static
demo's posts and scores remain in that browser's local storage and are not
imported into this database.

## Progress

Last updated: 2026-12-24. Tests: `npm test` passes (1 end-to-end test).

Done:

- Accounts: register, sign in, sign out; argon2id password hashing, hashed
  session tokens in an HttpOnly cookie, 7-day sessions, sign-in rate limiting.
- Rounds feed: anyone can browse upcoming rounds; signed-in golfers can post a
  round (course, date, tee time in 15-minute steps from 5:00 AM to 8:00 PM,
  9/18 holes, 1–3 spots, note). The form shows a draggable, minimal map centered on the
  golfer's location (Boston if location is blocked) with pins for nearby golf
  courses; tapping a pin fills in the course name.
- Joining: join and leave a round; capacity is enforced in a transaction.
  Filter by holes; manual refresh.
- My rounds: a page listing the upcoming rounds you have joined, with Leave
  round on each card.
- Header: menu button at the top left (Discover, My rounds, My profile) and a round
  account button at the top right; when signed in it opens a Settings menu
  with My profile, Edit profile and Sign out.
- Consistent controls: every dropdown and date field uses the site's own
  styled list and calendar (`client/pickers.js`) instead of the browser's.
- Profile: edit name, location, skill level and bio.
- Scores: log a round; recent five games, 9-hole and 18-hole averages, and the
  five most-played courses with best score.
- Security basics: same-origin check on API writes, CSP, JSON size limit,
  input validation shared through `shared/contracts.js`.

Not done yet:

- Edit or delete your own posts and scores.
- See who joined a round (host and players).
- Minimum password length (any non-empty password is accepted today).
- Password reset and email verification.
- Public golfer profiles; the unused legacy `style`, `town` and `distance`
  columns in the database.
- Hosting: no production deployment yet.

## Map and course data

The map uses MapLibre GL (installed with `npm ci` and served from
`/vendor/`) with OpenFreeMap's free vector tiles. The client recolors the
Positron style toward a soft, Apple Maps–like look and hides buildings, small
roads and minor labels. Nearby
courses come from OpenStreetMap through the public Overpass API and are served
by `/api/courses` to signed-in users. The server splits the map into 0.5° cells,
fetches a cell the first time someone looks there, stores it in SQLite and
refreshes it monthly; only the cell's bounds are sent out, never the golfer's
position. Greater Boston is bundled in `server/courses-seed.json` (© OpenStreetMap
contributors, ODbL), so it works even when Overpass is down, which is common.
Overpass has usage limits; a busy site should switch to a paid course data
provider.

## Running on a server

Use a Node host with a persistent disk for SQLite. Set `FAIRWAY_DB` to a path on
that disk. Run behind HTTPS with `NODE_ENV=production` and `APP_ORIGIN` set to
the browser-facing HTTPS origin with no trailing slash. Set `HOST` and `PORT`
to the host's listen interface and port as needed. The private static demo URL
is a separate deployment.
