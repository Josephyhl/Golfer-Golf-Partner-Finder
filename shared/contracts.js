export const HOLES = [9, 18];
export const SKILLS = ["Beginner", "Intermediate", "Advanced"];
// Tee times every 15 minutes, 5:00 AM through 8:00 PM Eastern.
export const TEE_TIMES = Array.from({ length: 61 }, (_, i) => {
  const minutes = 5 * 60 + i * 15;
  return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
});

export const API = {
  home: "/api/home",
  register: "/api/auth/register",
  login: "/api/auth/login",
  logout: "/api/auth/logout",
  profile: "/api/profile",
  posts: "/api/posts",
  scores: "/api/scores",
  courses: "/api/courses",
  join: (id) => "/api/posts/" + encodeURIComponent(id) + "/membership",
  round: (id) => "/api/posts/" + encodeURIComponent(id),
  golfer: (id) => "/api/golfers/" + encodeURIComponent(id),
  photo: (kind) => "/api/profile/" + kind,
};

const easternDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

export function dateKey(date = new Date()) {
  const parts = Object.fromEntries(easternDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join("-");
}

export function scoreSummary(rounds, holes) {
  const scores = rounds.filter((round) => round.holes === holes);
  return {
    count: scores.length,
    average: scores.length ? scores.reduce((sum, round) => sum + round.strokes, 0) / scores.length : null,
  };
}
