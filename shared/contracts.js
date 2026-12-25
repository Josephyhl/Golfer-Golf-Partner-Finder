export const HOLES = [9, 18];
export const SKILLS = ["Beginner", "Intermediate", "Advanced"];
// Tee times every 15 minutes, 5:00 AM through 8:00 PM Eastern.
export const TEE_TIMES = Array.from({ length: 61 }, (_, i) => {
  const minutes = 5 * 60 + i * 15;
  return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
});

// What's in the bag: club choices for each part of a golfer's set.
export const BAG = {
  woods: ["Driver", "2W", "3W", "4W", "5W", "7W", "9W"],
  hybrids: ["2H", "3H", "4H", "5H", "6H", "7H"],
  irons: ["2", "3", "4", "5", "6", "7", "8", "9", "PW"],
  wedges: [46, 48, 50, 52, 54, 56, 58, 60, 62, 64],
  maxClubs: 14,
};
export const emptyBag = () => ({ woods: [], hybrids: [], irons: { clubs: [], brand: "", model: "" }, wedges: [], putter: null });

export function bagCount(bag) {
  return bag.woods.length + bag.hybrids.length + bag.irons.clubs.length + bag.wedges.length + (bag.putter ? 1 : 0);
}

// "5–PW" for a run of irons, "4, 6–9" when there are gaps.
export function ironRange(clubs) {
  const order = BAG.irons;
  const sorted = [...clubs].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const runs = [];
  for (const club of sorted) {
    const last = runs.at(-1);
    if (last && order.indexOf(club) === order.indexOf(last.at(-1)) + 1) last.push(club);
    else runs.push([club]);
  }
  return runs.map((run) => run.length > 2 ? run[0] + "–" + run.at(-1) : run.join(", ")).join(", ");
}

// New passwords must be at least this long.
export const PASSWORD_MIN = 8;

export const API = {
  home: "/api/home",
  register: "/api/auth/register",
  login: "/api/auth/login",
  logout: "/api/auth/logout",
  demo: "/api/auth/demo",
  profile: "/api/profile",
  posts: "/api/posts",
  scores: "/api/scores",
  score: (id) => "/api/scores/" + encodeURIComponent(id),
  courses: "/api/courses",
  region: "/api/region",
  join: (id) => "/api/posts/" + encodeURIComponent(id) + "/membership",
  round: (id) => "/api/posts/" + encodeURIComponent(id),
  golfer: (id) => "/api/golfers/" + encodeURIComponent(id),
  photo: (kind) => "/api/profile/" + kind,
  bag: "/api/profile/bag",
  password: "/api/profile/password",
  messages: "/api/messages",
  thread: (id) => "/api/messages/" + encodeURIComponent(id),
  account: "/api/account",
  block: (id) => "/api/golfers/" + encodeURIComponent(id) + "/block",
  reports: "/api/reports",
};

// Why a golfer, round or conversation was reported.
export const REPORT_REASONS = ["spam", "harassment", "inappropriate", "fake", "other"];
export const REPORT_DETAILS_MAX = 500;

const easternDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

export function dateKey(date = new Date()) {
  const parts = Object.fromEntries(easternDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join("-");
}

const easternClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

// "2026-12-24 14:05" in Eastern time. A round whose "date time" is at or before this has been played.
export function teeStamp(date = new Date()) {
  const parts = Object.fromEntries(easternClock.formatToParts(date).map(({ type, value }) => [type, value]));
  return parts.year + "-" + parts.month + "-" + parts.day + " " + parts.hour + ":" + parts.minute;
}

export function scoreSummary(rounds, holes) {
  const scores = rounds.filter((round) => round.holes === holes);
  return {
    count: scores.length,
    average: scores.length ? scores.reduce((sum, round) => sum + round.strokes, 0) / scores.length : null,
  };
}
