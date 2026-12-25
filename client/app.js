import { API, BAG, bagCount, dateKey, emptyBag, HOLES, ironRange, PASSWORD_MIN, TEE_TIMES } from "./shared/contracts.js";
import * as maplibregl from "./vendor/maplibre-gl.mjs";
import { enhanceDate, enhanceSelect, syncPickers } from "./pickers.js";
import { joinNames, language, LANGUAGES, locale, plural, setLanguage, startTranslation, t, translateServer } from "./i18n.js";

const formatDate = (date, options) => {
  // A day number on its own ("24"), without the Chinese 日.
  if (options.day && Object.keys(options).length === 1) return String(Number(date.slice(8)));
  return new Intl.DateTimeFormat(locale(), { ...options, timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
};
const formatTime = (time) => new Intl.DateTimeFormat(locale(), {
  hour: "numeric", minute: "2-digit", timeZone: "UTC",
}).format(new Date("2000-01-01T" + time + ":00Z"));
// Tee times are Eastern: "7:30 AM ET" / "美东 上午7:30".
const teeTime = (time) => t("{time} ET", { time: formatTime(time) });
const holesLabel = (holes) => t("{n} holes", { n: holes });
const spotsLabel = (available) => available ? plural(available, "{n} spot left", "{n} spots left") : t("Full");
const milesLabel = (miles) => miles < 10 ? miles.toFixed(1) : String(Math.round(miles));
const roundLabel = (count) => plural(count, "{n} round", "{n} rounds");
// Rounds played through the app (hosted or joined, tee time passed), shown by a golfer's name.
const roundsOnGolfer = (count = 0) => plural(count, "{n} round on Golfer", "{n} rounds on Golfer");
const get = (id) => document.getElementById(id);

// Record the page's built-in English text and show it in the chosen language.
startTranslation();

let state = { profile: null, scores: null, posts: [] };
let loading = true;
let loadError = "";
let authRegistering = false;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(path, method = "GET", data) {
  const options = { method };
  if (data !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(data);
  }
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response.status, translateServer(payload.error));
  return payload;
}

function update(home) {
  state = home;
  loadError = "";
  loading = false;
  render();
}

let toastTimer;
function notify(message) {
  const toast = get("toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
}

async function refresh() {
  const button = get("refresh-posts");
  button.disabled = true;
  const snapshot = state;
  try {
    const home = await request(API.home);
    if (state === snapshot) update(home);
  } catch {
    if (state !== snapshot) return;
    loadError = t("Could not refresh rounds. Try again.");
    loading = false;
    renderPosts();
  } finally {
    button.disabled = false;
  }
}
function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase();
}

// Shows a photo when the golfer has one, otherwise their initials.
function fillAvatar(element, name, url) {
  if (url) {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    image.decoding = "async";
    element.replaceChildren(image);
  } else {
    element.replaceChildren(initials(name));
  }
}

function showCover(element, url) {
  const image = element.querySelector("img") ?? element.appendChild(document.createElement("img"));
  image.alt = "";
  image.hidden = !url;
  if (url) image.src = url;
  element.classList.toggle("empty", !url);
}

function gameRow(game, editable = false) {
  const row = document.createElement("li");
  row.className = "recent-game-row";
  const info = document.createElement("p");
  info.textContent = game.course;
  info.append(document.createElement("br"));
  const details = document.createElement("span");
  details.className = "muted";
  details.textContent = formatDate(game.date, {month: "short", day: "numeric", year: "numeric"}) + " · " + holesLabel(game.holes);
  info.append(details);
  const score = document.createElement("strong");
  score.textContent = t("{n} strokes", { n: game.strokes });
  if (!editable) {
    row.append(info, score);
    return row;
  }
  const side = document.createElement("div");
  side.className = "score-side";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "text-button";
  edit.textContent = t("Edit");
  edit.setAttribute("aria-label", t("Edit score at {course}", { course: game.course }));
  edit.addEventListener("click", () => openScoreEditor(game));
  side.append(score, edit);
  row.append(info, side);
  return row;
}

const bagGroups = [
  ["Woods", (bag) => bag.woods.map((club) => [t(club.club), club])],
  ["Hybrids", (bag) => bag.hybrids.map((club) => [club.club, club])],
  ["Irons", (bag) => bag.irons.clubs.length ? [[ironRange(bag.irons.clubs), bag.irons]] : []],
  ["Wedges", (bag) => bag.wedges.map((club) => [club.loft + "°", club])],
  ["Putter", (bag) => bag.putter ? [[t("Putter"), bag.putter]] : []],
];

// Lists a bag's clubs by group; returns how many clubs it holds.
function renderBag(container, bag) {
  container.replaceChildren(...bagGroups.flatMap(([title, rows]) => {
    const items = rows(bag);
    if (!items.length) return [];
    const group = document.createElement("div");
    group.className = "bag-group";
    const heading = document.createElement("h4");
    heading.textContent = t(title);
    const list = document.createElement("ul");
    list.append(...items.map(([label, { brand, model }]) => {
      const item = document.createElement("li");
      const badge = document.createElement("span");
      badge.className = "club-badge";
      badge.textContent = label;
      const name = document.createElement("span");
      name.className = "club-name";
      name.textContent = [brand, model].filter(Boolean).join(" ");
      if (!name.textContent) {
        name.textContent = t("Brand not set");
        name.classList.add("muted");
      }
      item.append(badge, name);
      return item;
    }));
    group.append(heading, list);
    return [group];
  }));
  return bagCount(bag);
}

function showTags(container, labels) {
  container.replaceChildren(...labels.map((label) => {
    const tag = document.createElement("span");
    tag.textContent = label;
    return tag;
  }));
}

// Your position, once the browser shares it; rounds can then be filtered and labeled by distance.
const myLocation = { point: null, denied: false, asking: false };

function milesAway(post) {
  if (!myLocation.point || post.lat === null || post.lat === undefined) return null;
  return myLocation.point.distanceTo(new maplibregl.LngLat(post.lng, post.lat)) / 1609.34;
}

function setMyLocation(lng, lat) {
  myLocation.point = new maplibregl.LngLat(lng, lat);
  renderPosts();
  renderMyRounds();
  if (!get("settings").hidden) void renderLocationSetting();
}

function askForLocation() {
  if (myLocation.point || myLocation.asking || !navigator.geolocation) return;
  myLocation.asking = true;
  renderPosts();
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    myLocation.asking = false;
    myLocation.denied = false;
    setMyLocation(coords.longitude, coords.latitude);
  }, () => {
    myLocation.asking = false;
    myLocation.denied = true;
    renderPosts();
    if (!get("settings").hidden) void renderLocationSetting();
  }, { timeout: 8000, maximumAge: 10 * 60 * 1000 });
}

function renderPosts() {
  const holes = get("hole-filter").value;
  const miles = Number(get("distance-filter").value);
  // Without your position, the distance filter can't apply, so every round stays listed.
  const byDistance = Boolean(miles && myLocation.point);
  const posts = state.posts.filter((post) => (!holes || post.holes === Number(holes)) &&
    (!byDistance || (milesAway(post) ?? Infinity) <= miles));

  let count = loading ? t("Loading rounds…") : loadError || plural(posts.length, "{n} round found", "{n} rounds found");
  if (!loading && !loadError && miles && !myLocation.point) {
    count += " · " + (myLocation.asking ? t("Finding your location…")
      : t("Allow location access to filter by distance."));
  }
  get("result-count").textContent = count;
  get("posts").replaceChildren(...posts.map((post) => postCard(post, "posts")));
  if (!posts.length && !loading && !loadError) {
    const empty = document.createElement("p");
    empty.className = "card";
    empty.textContent = state.posts.length ? t("No rounds match these filters.") : t("No upcoming rounds yet. Post a round to get started.");
    get("posts").append(empty);
  }
}

// Played rounds show 10 at a time; "Show more" adds 10.
let playedShown = 10;

function renderMyRounds() {
  const signedIn = Boolean(state.profile);
  const upcoming = signedIn ? state.posts.filter((post) => post.joined || post.own) : [];
  const played = signedIn ? state.played ?? [] : [];
  get("guest-my-rounds").hidden = signedIn || loading;
  // The empty card says it when there are none, so the count only shows with rounds (or while loading).
  get("my-rounds-count").hidden = !signedIn || (!loading && !loadError && !upcoming.length);
  get("my-rounds-count").textContent = loading ? t("Loading rounds…") : loadError || roundLabel(upcoming.length);
  get("my-round-list").replaceChildren(...upcoming.map((post) => postCard(post, "my-round-list")));
  get("my-rounds-empty").hidden = !signedIn || loading || Boolean(loadError) || upcoming.length > 0;
  document.querySelectorAll("#my-rounds .round-section").forEach((section) => { section.hidden = !signedIn; });
  get("played-count").textContent = played.length ? roundLabel(played.length) : "";
  get("played-list").replaceChildren(...played.slice(0, playedShown).map(playedCard));
  get("played-empty").hidden = loading || played.length > 0;
  get("played-more").hidden = played.length <= playedShown;
  renderScoreReminder(played);
}

get("played-more").addEventListener("click", () => {
  playedShown += 10;
  renderMyRounds();
  get("played-list").children[playedShown - 10]?.querySelector("button")?.focus();
});

const roundDay = (date) => formatDate(date, { weekday: "short", month: "short", day: "numeric" });

// "with Maya and Alex", from a played round's other golfers.
function playedWith(players) {
  const others = players.filter((player) => !player.you).map((player) => player.name.split(" ")[0]);
  if (!others.length) return t("Just you");
  return t("with {names}", { names: joinNames(others) });
}

function playedCard(round) {
  const card = document.createElement("article");
  card.className = "card post played-card";
  const tile = document.createElement("div");
  tile.className = "date-tile";
  const month = document.createElement("span");
  month.textContent = formatDate(round.date, { month: "short" });
  const day = document.createElement("strong");
  day.textContent = formatDate(round.date, { day: "numeric" });
  tile.append(month, day);

  const main = document.createElement("div");
  main.className = "post-main";
  const top = document.createElement("div");
  top.className = "post-top";
  const title = document.createElement("h3");
  const link = document.createElement("button");
  link.type = "button";
  link.className = "course course-link";
  link.textContent = round.course;
  link.setAttribute("aria-label", t("View details for {course}", { course: round.course }));
  title.append(link);
  const status = document.createElement("span");
  status.className = "status";
  status.textContent = round.own ? t("Hosted") : t("Played");
  top.append(title, status);
  const meta = document.createElement("p");
  meta.className = "played-meta muted";
  meta.textContent = roundDay(round.date) + " · " + teeTime(round.time) + " · " + holesLabel(round.holes);

  const bottom = document.createElement("div");
  bottom.className = "post-bottom";
  const people = document.createElement("div");
  people.className = "played-with";
  const faces = document.createElement("span");
  faces.className = "faces";
  faces.setAttribute("aria-hidden", "true");
  for (const player of round.players.slice(0, 4)) {
    const face = document.createElement("span");
    face.className = "host-avatar";
    fillAvatar(face, player.name, player.avatar);
    faces.append(face);
  }
  const names = document.createElement("span");
  names.className = "names";
  names.textContent = playedWith(round.players);
  people.append(faces, names);
  const score = document.createElement("button");
  score.type = "button";
  score.className = round.score ? "secondary played-score logged" : "primary played-score";
  score.textContent = round.score ? t("You shot {n}", { n: round.score.strokes }) : t("Log score");
  score.setAttribute("aria-label", round.score ? t("Edit your score of {n} at {course}", { n: round.score.strokes, course: round.course })
    : t("Log your score at {course}", { course: round.course }));
  score.addEventListener("click", () => openRoundScore(round));
  bottom.append(people, score);
  main.append(top, meta, bottom);
  card.append(tile, main);
  card.addEventListener("click", (event) => {
    if (!event.target.closest(".played-score")) openRound(round.id);
  });
  return card;
}

// A gentle nudge for a round played in the last 3 days without a score; dismissals are remembered.
const REMINDER_KEY = "golfer.dismissedScoreReminders";
const LEGACY_REMINDER_KEY = "fairway.dismissedScoreReminders";
function dismissedReminders() {
  try {
    const saved = localStorage.getItem(REMINDER_KEY) ?? localStorage.getItem(LEGACY_REMINDER_KEY);
    return new Set(JSON.parse(saved ?? "[]"));
  } catch {
    return new Set();
  }
}

function renderScoreReminder(played) {
  const since = dateKey(new Date(Date.now() - 3 * 864e5));
  const dismissed = dismissedReminders();
  const round = played.find((item) => !item.score && item.date >= since && !dismissed.has(item.id));
  const reminder = get("score-reminder");
  reminder.hidden = !round;
  if (!round) return;
  reminder.round = round;
  get("score-reminder-text").textContent = t("How did it go at {course} on {day}?", { course: round.course, day: roundDay(round.date) });
}

get("score-reminder-log").addEventListener("click", () => openRoundScore(get("score-reminder").round));
get("score-reminder-close").addEventListener("click", () => {
  const dismissed = dismissedReminders();
  dismissed.add(get("score-reminder").round.id);
  // Keep only recent ids; older rounds no longer qualify for a reminder anyway.
  localStorage.setItem(REMINDER_KEY, JSON.stringify([...dismissed].slice(-30)));
  localStorage.removeItem(LEGACY_REMINDER_KEY);
  renderMyRounds();
  get("my-rounds-title").focus();
});

function postCard(post, listId) {
  const card = get("post-template").content.cloneNode(true);
  const set = (selector, value) => { card.querySelector(selector).textContent = value; };
  const { joined, host, available } = post;
  set(".month", formatDate(post.date, {month: "short"}));
  set(".day", formatDate(post.date, {day: "numeric"}));
  set(".course", post.course);
  set(".status", spotsLabel(available));
  const distance = milesAway(post);
  set(".post-meta", teeTime(post.time) +
    (distance === null ? "" : " · " + t("{miles} mi away", { miles: milesLabel(distance) })));
  set(".post-note", post.note);
  fillAvatar(card.querySelector(".host-avatar"), host, post.hostAvatar);
  set(".host-name", post.own ? t("Hosted by you") : t("Hosted by {name}", { name: host }));
  showTags(card.querySelector(".post-tags"), [holesLabel(post.holes)]);
  const article = card.querySelector("article");
  card.querySelector(".course-link").setAttribute("aria-label", t("View details for {course}", { course: post.course }));
  article.addEventListener("click", (event) => {
    if (!event.target.closest(".join")) openRound(post.id);
  });
  const button = card.querySelector(".join");
  button.textContent = post.own ? t("Your post") : joined ? t("Leave round") : available ? t("Join round") : t("Full");
  button.disabled = Boolean(post.own || (!joined && !available));
  button.dataset.postId = post.id;
  button.setAttribute("aria-label", t("{action} at {course}", { action: button.textContent, course: post.course }));
  button.addEventListener("click", async () => {
    if (!requireAccount()) return;
    button.disabled = true;
    try {
      await save(API.join(post.id), joined ? "DELETE" : "PUT", undefined,
        joined ? t("You left this round.") : t("You joined this round."));
      const list = get(listId);
      // Keep focus on the button; if the card left the list, move to the next card or the empty state's link.
      (list.querySelector('[data-post-id="' + post.id + '"]') ?? list.querySelector(".join") ??
        list.closest("main").querySelector("a.primary:not([hidden] *)"))?.focus();
    } catch (error) {
      notify(error.message);
      await refresh();
    } finally {
      button.disabled = false;
    }
  });
  return card;
}

function renderProfile() {
  const { profile, scores } = state;
  const account = get("account");
  account.classList.toggle("signed-in", Boolean(profile));
  account.setAttribute("aria-label", profile ? t("Settings for {name}", { name: profile.name }) : t("Sign in"));
  get("account-icon").toggleAttribute("hidden", Boolean(profile));
  get("account-initials").hidden = !profile;
  if (profile) fillAvatar(get("account-initials"), profile.name, profile.avatar);
  else get("account-initials").replaceChildren();
  get("settings-name").textContent = profile ? profile.name : "";
  if (!profile) closeSettings();
  get("guest-profile").hidden = Boolean(profile);
  document.querySelector(".profile-card").hidden = !profile;
  document.querySelector(".score-card").hidden = !profile;
  get("top-courses").hidden = !profile;
  get("bag-card").hidden = !profile;
  if (!profile) return;
  fillAvatar(get("avatar"), profile.name, profile.avatar);
  const clubs = renderBag(get("bag-list"), profile.bag);
  get("bag-count").textContent = plural(clubs, "{n} club of {max}", "{n} clubs of {max}", { max: BAG.maxClubs });
  get("bag-count").hidden = clubs === 0;
  get("bag-empty").hidden = clubs > 0;
  showCover(get("profile-cover"), profile.cover);
  renderPhotoEditor();
  get("profile-name").textContent = profile.name;
  get("profile-rounds").textContent = roundsOnGolfer(profile.roundsPlayed);
  get("profile-location").textContent = profile.location;
  get("profile-bio").textContent = profile.bio;
  showTags(get("profile-tags"), [t(profile.skill)]);
  for (const holes of HOLES) {
    const { count, average } = scores.averages[holes];
    get("avg-" + holes).textContent = average === null ? "—" : average.toFixed(1);
    get("count-" + holes).textContent = roundLabel(count);
  }

  const recentGames = get("recent-games");
  recentGames.replaceChildren(...scores.recentRounds.map((game) => gameRow(game, true)));
  recentGames.hidden = scores.recentRounds.length === 0;
  get("recent-games-empty").hidden = !recentGames.hidden;

  const ranking = get("course-ranking");
  ranking.replaceChildren(...scores.topCourses.map(({ course, count, best }, index) => {
    const item = document.createElement("li");
    // Gold, silver and bronze badges for the top three; the list itself carries the position.
    const rank = document.createElement("span");
    rank.className = "rank rank-" + (index + 1);
    rank.setAttribute("aria-hidden", "true");
    rank.textContent = index + 1;
    const text = document.createElement("div");
    const name = document.createElement("span");
    name.className = "rank-course";
    name.textContent = course;
    const total = document.createElement("span");
    total.className = "muted";
    total.textContent = roundLabel(count) + " · " + t("Best: {n} strokes ({holes} holes)", { n: best.strokes, holes: best.holes });
    text.append(name, total);
    item.append(rank, text);
    return item;
  }));
  ranking.hidden = scores.topCourses.length === 0;
  get("course-ranking-empty").hidden = !ranking.hidden;
}

function render() {
  setUnread(state.profile?.unread ?? 0);
  renderPosts();
  renderMyRounds();
  renderProfile();
  renderDrawer();
  renderSettings();
  renderHomePins();
  renderDemo();
  // Signing in lets the map look up new areas, so load the current view again.
  if (homeMap.map && homeMap.signedIn !== undefined && homeMap.signedIn !== Boolean(state.profile)) {
    void loadHomeCourses(true);
  }
  // The Messages page depends on who is signed in, so refresh it when that data changes.
  if (!get("messages").hidden) void showMessages();
}

const pages = [
  { id: "home", link: "discover-link", title: "Golfer · Find golf partners near you" },
  { id: "my-rounds", link: "my-rounds-link", hash: "#my-rounds", title: "My rounds · Golfer" },
  { id: "messages", link: "messages-link", hash: "#messages", title: "Messages · Golfer" },
  { id: "profile", link: "profile-link", hash: "#profile", title: "My profile · Golfer" },
  { id: "settings", link: "settings-link", hash: "#settings", title: "Settings · Golfer" },
];

function renderPage() {
  const current = pages.find((page) => page.hash &&
    (location.hash === page.hash || location.hash.startsWith(page.hash + "/"))) ?? pages[0];
  const pageChanged = get(current.id).hidden;
  for (const page of pages) {
    get(page.id).hidden = page !== current;
    if (page === current) get(page.link).setAttribute("aria-current", "page");
    else get(page.link).removeAttribute("aria-current");
  }
  document.title = t(current.title);
  if (current.id === "messages") void showMessages();
  if (current.id === "home") void showHomeMap();
  if (current.id === "settings") void renderLocationSetting();

  if (pageChanged) {
    if (location.hash === "#rounds") {
      get("rounds").scrollIntoView();
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }
}

async function save(path, method, data, message) {
  update(await request(path, method, data));
  if (message) notify(message);
}

function setAuthMode(registering) {
  authRegistering = registering;
  const form = get("auth-form");
  get("auth-title").textContent = registering ? t("Create an account") : t("Sign in");
  get("auth-submit").textContent = registering ? t("Create account") : t("Sign in");
  get("auth-mode").textContent = registering ? t("Already have an account? Sign in") : t("Create an account");
  get("register-name").hidden = !registering;
  get("auth-password-hint").hidden = !registering;
  get("auth-password-hint").textContent = t("Use at least {n} characters.", { n: PASSWORD_MIN });
  form.elements.namedItem("name").required = registering;
  form.elements.password.autocomplete = registering ? "new-password" : "current-password";
  form.querySelector(".form-error").hidden = true;
}

function requireAccount() {
  if (state.profile) return true;
  get("auth-form").reset();
  setAuthMode(false);
  get("auth-dialog").showModal();
  return false;
}

function wireForm(dialog, form, submit) {
  dialog.querySelector(".close").addEventListener("click", () => dialog.close());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    const errorMessage = form.querySelector(".form-error");
    errorMessage.hidden = true;
    button.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      await submit(data);
      dialog.close();
    } catch (error) {
      errorMessage.textContent = error instanceof ApiError ? error.message : t("Could not reach the server. Try again.");
      errorMessage.hidden = false;
      if (error.status === 401 && form.id !== "auth-form") await refresh();
    } finally {
      button.disabled = false;
    }
  });
}

function setupDialog(id, trigger, prepare, submit) {
  const dialog = get(id + "-dialog");
  const form = get(id + "-form");
  get(trigger).addEventListener("click", () => {
    if (!requireAccount()) return;
    form.reset();
    form.querySelector(".form-error").hidden = true;
    prepare(form.elements);
    syncPickers(form);
    dialog.showModal();
  });
  wireForm(dialog, form, submit);
}

const authForm = get("auth-form");
wireForm(get("auth-dialog"), authForm, (data) => save(
  authRegistering ? API.register : API.login, "POST", data, authRegistering ? t("Account created.") : t("Signed in."),
));
get("auth-mode").addEventListener("click", () => setAuthMode(!authRegistering));
get("profile-signin").addEventListener("click", requireAccount);
get("my-rounds-signin").addEventListener("click", requireAccount);
get("messages-signin").addEventListener("click", requireAccount);
const drawer = get("nav-drawer");
function closeNavMenu() {
  if (drawer.open) drawer.close();
}

get("menu-button").addEventListener("click", () => {
  closeSettings();
  drawer.showModal();
  get("menu-button").setAttribute("aria-expanded", "true");
  (drawer.querySelector(".nav-menu [aria-current=page]") ?? drawer.querySelector(".nav-menu a")).focus();
});
// The dialog returns focus to the menu button when it closes (Escape included).
drawer.addEventListener("close", () => get("menu-button").setAttribute("aria-expanded", "false"));
drawer.addEventListener("click", (event) => {
  // A click on the dimmed area outside the panel lands on the dialog itself.
  if (event.target === drawer || event.target.closest("a")) closeNavMenu();
});
get("drawer-close").addEventListener("click", closeNavMenu);
get("drawer-post").addEventListener("click", () => {
  closeNavMenu();
  get("new-post").click();
});
get("drawer-signin").addEventListener("click", () => {
  closeNavMenu();
  requireAccount();
});

function renderDrawer() {
  const { profile } = state;
  get("drawer-user").hidden = !profile;
  get("drawer-signin").hidden = Boolean(profile);
  if (!profile) return;
  fillAvatar(get("drawer-avatar"), profile.name, profile.avatar);
  get("drawer-name").textContent = profile.name;
  get("drawer-detail").textContent = [t(profile.skill), profile.location].filter(Boolean).join(" · ") || t("View your profile");
}

// ---- One-click demo: a private, pre-filled account (see server/demo.js) ----
function renderDemo() {
  const demo = Boolean(state.profile?.demo);
  document.body.classList.toggle("demo", demo);
  get("demo-bar").hidden = !demo;
  get("home-demo").hidden = Boolean(state.profile) || loading;
  get("drawer-demo").hidden = Boolean(state.profile);
}

async function startDemo(button) {
  button.disabled = true;
  try {
    update(await request(API.demo, "POST"));
    if (get("auth-dialog").open) get("auth-dialog").close();
    closeNavMenu();
    homeMap.map?.jumpTo({ center: BOSTON, zoom: 10.5 });
    notify(t("Welcome to the demo. Have a look around."));
  } catch (error) {
    notify(error instanceof ApiError ? error.message : t("Could not reach the server. Try again."));
  } finally {
    button.disabled = false;
  }
}
for (const id of ["auth-demo", "drawer-demo", "home-demo"]) {
  get(id).addEventListener("click", (event) => void startDemo(event.currentTarget));
}
// Leaves the demo (it can't be signed back into) and opens sign-up.
get("demo-signup").addEventListener("click", async () => {
  const button = get("demo-signup");
  button.disabled = true;
  try {
    update(await request(API.logout, "POST"));
    get("auth-form").reset();
    setAuthMode(true);
    get("auth-dialog").showModal();
  } catch {
    notify(t("Could not reach the server. Try again."));
  } finally {
    button.disabled = false;
  }
});

function closeSettings() {
  get("settings-menu").hidden = true;
  get("account").setAttribute("aria-expanded", "false");
}

get("account").addEventListener("click", () => {
  if (!requireAccount()) return;
  const menu = get("settings-menu");
  menu.hidden = !menu.hidden;
  get("account").setAttribute("aria-expanded", String(!menu.hidden));
  if (!menu.hidden) {
    closeNavMenu();
    menu.querySelector("[role=menuitem]").focus();
  }
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".account-wrap")) closeSettings();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !get("settings-menu").hidden) {
    closeSettings();
    get("account").focus();
  }
});
get("settings-profile").addEventListener("click", closeSettings);
get("settings-edit").addEventListener("click", () => {
  closeSettings();
  get("edit-profile").click();
});
async function signOut(button, focusAfter) {
  button.disabled = true;
  try {
    await save(API.logout, "POST", undefined, t("Signed out."));
    focusAfter.focus();
  } catch {
    notify(t("Could not sign out. Try again."));
  } finally {
    button.disabled = false;
  }
}
get("sign-out").addEventListener("click", () => signOut(get("sign-out"), get("account")));
get("settings-sign-out").addEventListener("click", () => signOut(get("settings-sign-out"), get("settings-signin")));
get("settings-page-edit").addEventListener("click", () => get("edit-profile").click());
get("settings-signin").addEventListener("click", requireAccount);
get("settings-locate").addEventListener("click", askForLocation);

const passwordHint = () => { get("password-hint").textContent = t("Use at least {n} characters.", { n: PASSWORD_MIN }); };
passwordHint();
get("password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = get("password-form");
  const { current, password, confirm } = form.elements;
  const error = get("password-error");
  const showError = (message, field) => {
    error.textContent = message;
    error.hidden = false;
    field?.focus();
  };
  error.hidden = true;
  get("password-done").hidden = true;
  if (!current.value) return showError(t("Enter your current password."), current);
  if (password.value.length < PASSWORD_MIN) return showError(t("Use at least {n} characters for the new password.", { n: PASSWORD_MIN }), password);
  if (password.value !== confirm.value) return showError(t("The new passwords don't match."), confirm);
  const button = form.querySelector("[type=submit]");
  button.disabled = true;
  try {
    update(await request(API.password, "PUT", { current: current.value, password: password.value }));
    form.reset();
    get("password-done").hidden = false;
  } catch (failure) {
    showError(failure instanceof ApiError ? failure.message : t("Could not reach the server. Try again."),
      failure.status === 400 && failure.message.includes("current") ? current : null);
    if (failure.status === 401) await refresh();
  } finally {
    button.disabled = false;
  }
});

function renderSettings() {
  const { profile } = state;
  get("guest-settings").hidden = Boolean(profile) || loading;
  get("settings-list").hidden = !profile;
  if (!profile) return;
  fillAvatar(get("settings-avatar"), profile.name, profile.avatar);
  get("settings-account-name").textContent = profile.name;
  get("settings-email").textContent = profile.demo ? t("Demo account") : profile.email ?? "";
  // Lets password managers save the new password under the right account.
  get("password-username").value = profile.email ?? "";
  get("delete-username").value = profile.email ?? "";
  const blocked = profile.blocked ?? [];
  get("blocked-list").replaceChildren(...blocked.map((golfer) => {
    const item = document.createElement("li");
    const avatar = document.createElement("span");
    avatar.className = "host-avatar member-avatar";
    avatar.setAttribute("aria-hidden", "true");
    fillAvatar(avatar, golfer.name, golfer.avatar);
    const name = document.createElement("strong");
    name.textContent = golfer.name;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = t("Unblock");
    button.setAttribute("aria-label", t("Unblock {name}", { name: golfer.name }));
    button.addEventListener("click", () => void unblock(golfer, button));
    item.append(avatar, name, button);
    return item;
  }));
  get("blocked-empty").hidden = blocked.length > 0;
}

// ---- Delete account ----
function showDeleteForm(open) {
  get("delete-start-row").hidden = open;
  get("delete-form").hidden = !open;
  get("delete-error").hidden = true;
  get("delete-password").value = "";
  (open ? get("delete-password") : get("delete-start")).focus();
}
get("delete-start").addEventListener("click", () => showDeleteForm(true));
get("delete-cancel").addEventListener("click", () => showDeleteForm(false));
get("delete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const password = get("delete-password").value;
  const error = get("delete-error");
  if (!password) {
    error.textContent = t("Enter your password.");
    error.hidden = false;
    get("delete-password").focus();
    return;
  }
  const button = get("delete-form").querySelector("[type=submit]");
  button.disabled = true;
  error.hidden = true;
  try {
    const home = await request(API.account, "DELETE", { password });
    get("delete-form").hidden = true;
    get("delete-start-row").hidden = false;
    messagesView.thread = null;
    messagesView.conversations = [];
    update(home);
    location.hash = "#";
    notify(t("Your account was deleted."));
  } catch (failure) {
    error.textContent = failure instanceof ApiError ? failure.message : t("Could not reach the server. Try again.");
    error.hidden = false;
    if (failure.status === 401) await refresh();
  } finally {
    button.disabled = false;
  }
});

// Shows whether the browser shares your location; only the browser can change that permission.
async function renderLocationSetting() {
  let permission = myLocation.point ? "granted" : myLocation.denied ? "denied" : "prompt";
  try {
    permission = (await navigator.permissions.query({ name: "geolocation" })).state;
  } catch {
    // Older browsers can't report the permission; fall back to what this page has seen.
  }
  const on = permission === "granted";
  const badge = get("settings-location-state");
  badge.textContent = on ? t("On") : permission === "denied" ? t("Blocked") : t("Not set");
  badge.classList.toggle("off", !on);
  get("settings-location-help").textContent = on
    ? t("Used to center the map on you, name your town and filter rounds by distance. Your exact position stays in your browser.")
    : permission === "denied"
      ? t("Your browser blocks location for this site. Allow it in the browser's site settings to see nearby rounds.")
      : t("Allow location to center the map on you and filter rounds by distance.");
  get("settings-locate").hidden = permission !== "prompt";
}

setupDialog("profile", "edit-profile", (fields) => {
  for (const key of ["name", "location", "skill", "bio"]) fields.namedItem(key).value = state.profile[key];
  photoError("");
  renderPhotoEditor();
}, (data) => save(API.profile, "PUT", data, t("Profile saved.")));

setupDialog("bag", "edit-bag", () => {
  const { bag } = state.profile;
  for (const section of document.querySelectorAll("#bag-form [data-kind]")) {
    section.querySelectorAll(".club-row").forEach(removeRow);
    for (const club of bag[section.dataset.kind]) clubRow(section, club);
  }
  for (const chip of document.querySelectorAll("#iron-chips .iron-chip")) {
    chip.setAttribute("aria-pressed", String(bag.irons.clubs.includes(chip.dataset.club)));
  }
  get("iron-brand").value = bag.irons.brand;
  get("iron-model").value = bag.irons.model;
  get("putter-brand").value = bag.putter?.brand ?? "";
  get("putter-model").value = bag.putter?.model ?? "";
  updateBagTotal();
}, () => save(API.bag, "PUT", readBag(), t("Bag saved.")));

// The score dialog logs a new round, or edits one when editingScore holds its id. Logging from a
// played round (scoreRound) takes the course, date and holes from that round.
let editingScore = null;
let scoreRound = null;
function setScoreMode(id, round = null) {
  editingScore = id;
  scoreRound = round;
  get("score-form").classList.toggle("score-linked", Boolean(round));
  get("score-round").hidden = !round;
  if (round) get("score-round").textContent = round.course + " · " + roundDay(round.date) + " · " + holesLabel(round.holes);
  get("score-title").textContent = id ? t("Edit score") : round ? t("Log your score") : t("Log a round");
  get("score-submit").textContent = id ? t("Save changes") : t("Save score");
  get("score-delete").hidden = !id;
  get("score-delete-confirm").hidden = true;
  get("score-delete-start").hidden = false;
}
setupDialog("score", "add-score", (fields) => {
  setScoreMode(null);
  fields.strokes.min = "9";
  fields.date.value = dateKey();
  fields.date.max = dateKey();
}, (data) => {
  const score = { ...data, holes: Number(data.holes), strokes: Number(data.strokes) };
  if (scoreRound) return save(API.scores, "POST", { round: scoreRound.id, strokes: score.strokes }, t("Score logged."));
  return editingScore ? save(API.score(editingScore), "PUT", score, t("Score updated."))
    : save(API.scores, "POST", score, t("Score logged."));
});

function openScoreEditor(game) {
  if (!requireAccount()) return;
  const form = get("score-form");
  form.reset();
  form.querySelector(".form-error").hidden = true;
  setScoreMode(game.id);
  const fields = form.elements;
  fields.course.value = game.course;
  fields.date.max = dateKey();
  fields.date.value = game.date;
  fields.holes.value = String(game.holes);
  fields.strokes.value = String(game.strokes);
  fields.strokes.min = "9";
  syncPickers(form);
  get("score-dialog").showModal();
}
// From a played round: edit the score logged from it, or log a new one with the round's details.
function openRoundScore(round) {
  if (round.score) {
    openScoreEditor(round.score);
    return;
  }
  if (!requireAccount()) return;
  const form = get("score-form");
  form.reset();
  form.querySelector(".form-error").hidden = true;
  setScoreMode(null, round);
  const fields = form.elements;
  fields.course.value = round.course;
  fields.date.max = dateKey();
  fields.date.value = round.date;
  fields.holes.value = String(round.holes);
  fields.strokes.min = String(round.holes);
  syncPickers(form);
  get("score-dialog").showModal();
  fields.strokes.focus();
}

get("score-delete-start").addEventListener("click", () => {
  get("score-delete-start").hidden = true;
  get("score-delete-confirm").hidden = false;
  get("score-delete-no").focus();
});
get("score-delete-no").addEventListener("click", () => {
  get("score-delete-confirm").hidden = true;
  get("score-delete-start").hidden = false;
  get("score-delete-start").focus();
});
get("score-delete-yes").addEventListener("click", async () => {
  const button = get("score-delete-yes");
  const error = get("score-form").querySelector(".form-error");
  button.disabled = true;
  try {
    update(await request(API.score(editingScore), "DELETE"));
    get("score-dialog").close();
    notify(t("Score deleted."));
  } catch (failure) {
    error.textContent = failure instanceof ApiError ? failure.message : t("Could not reach the server. Try again.");
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});

const BOSTON = { lng: -71.0589, lat: 42.3601 };
const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const courseMap = { map: null, markers: new Map(), courses: new Map(), selected: null, loadedAt: null, located: false, ready: null };

// Recolors the minimal Positron style toward a soft, Apple Maps–like palette and hides extra detail.
function simplifyStyle(style) {
  const colors = {
    background: { "background-color": "#f3f2ee" },
    water: { "fill-color": "#aad3ef" },
    waterway: { "line-color": "#aad3ef" },
    park: { "fill-color": "#d3eac8", "fill-opacity": 1 },
    landcover_wood: { "fill-color": "#d3eac8", "fill-opacity": 0.7 },
    "aeroway-area": { "fill-color": "#e7e5e1" },
    highway_minor: { "line-color": "#ffffff" },
    highway_major_casing: { "line-color": "#e2ded6" },
    highway_major_inner: { "line-color": "#ffffff" },
    highway_major_subtle: { "line-color": "#ffffff" },
    highway_motorway_casing: { "line-color": "#efcf7a" },
    highway_motorway_inner: { "line-color": "#fde7a6" },
    highway_motorway_subtle: { "line-color": "#fde7a6" },
    highway_motorway_bridge_casing: { "line-color": "#efcf7a" },
    highway_motorway_bridge_inner: { "line-color": "#fde7a6" },
  };
  const hidden = /^(building|landuse_residential|highway_path|railway|road_pier|road_area_pier|boundary_3|boundary_disputed|highway-name-path|highway-name-minor|highway-shield|road_shield|waterway_line_label|label_other|label_village|tunnel_)/;
  style.layers = style.layers.flatMap((layer) => {
    if (layer.type === "raster" || hidden.test(layer.id)) return [];
    if (colors[layer.id]) layer.paint = { ...layer.paint, ...colors[layer.id] };
    if (layer.id !== "park") return [layer];
    return [layer, {
      id: "golf_course", type: "fill", source: "openmaptiles", "source-layer": "landcover",
      filter: ["==", ["get", "subclass"], "golf_course"], paint: { "fill-color": "#bfe3ad" },
    }];
  });
  delete style.sources.ne2_shaded;
  return style;
}

function setMapStatus(message) {
  get("map-status").textContent = message;
}

function selectCourse(name) {
  courseMap.markers.get(courseMap.selected)?.getElement().classList.remove("selected");
  courseMap.selected = name;
  courseMap.markers.get(name)?.getElement().classList.add("selected");
  if (name) {
    get("post-form").elements.course.value = name;
    setMapStatus(t("Selected {name}.", { name }));
  }
  renderCourseInfo(name ? courseMap.courses.get(name) : null);
}

// OpenStreetMap opening hours ("Mo-Fr 07:00-dusk; Sa,Su 06:00-dusk; PH off") as readable lines.
const HOUR_DAYS = { Mo: "Mon", Tu: "Tue", We: "Wed", Th: "Thu", Fr: "Fri", Sa: "Sat", Su: "Sun", PH: "Holidays" };
function formatHours(text) {
  // "6 AM" / "6:30 PM" in English; Chinese keeps the 24-hour "06:00".
  const clock = (time) => {
    const [hour, minute] = time.split(":").map(Number);
    if (language() === "zh") return String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
    return (hour % 12 || 12) + (minute ? ":" + String(minute).padStart(2, "0") : "") + (hour % 24 < 12 ? " AM" : " PM");
  };
  return text.split(";").map((rule) => rule.trim()).filter(Boolean).map((rule) => rule
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (day) => t(HOUR_DAYS[day]))
    .replace(/\b([01]?\d|2[0-4]):([0-5]\d)\b/g, (time) => clock(time))
    .replace(/\bdawn\b/g, t("sunrise")).replace(/\bdusk\b/g, t("sunset"))
    .replace(/\b(off|closed)\b/g, t("closed")).replace(/24\/7/, t("Open 24 hours"))
    .replace(/\s*-\s*/g, "–").replace(/,(?=\S)/g, ", "));
}

// Hours, a booking link and the phone number for the picked course, from OpenStreetMap.
// Without a listed website, the link searches the web for the course's tee times.
function renderCourseInfo(course) {
  get("course-info").hidden = !course;
  if (!course) return;
  get("course-hours").replaceChildren(...(course.hours ? formatHours(course.hours) : [t("Not listed. Check the course website.")])
    .map((line) => Object.assign(document.createElement("span"), { textContent: line })));
  const book = get("course-book");
  book.href = course.website ?? "https://www.google.com/search?q=" + encodeURIComponent(course.name + " tee times");
  book.textContent = course.website ? t("Book a tee time ↗") : t("Search for tee times ↗");
  const phone = get("course-phone");
  phone.hidden = !course.phone;
  if (course.phone) {
    phone.href = "tel:" + course.phone.replace(/[^0-9+]/g, "");
    phone.textContent = t("Call {phone}", { phone: course.phone });
  }
}

function coursePin(name) {
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "course-pin";
  pin.setAttribute("aria-label", t("Choose {name}", { name }));
  const dot = document.createElement("span");
  dot.className = "pin-dot";
  dot.textContent = "⛳";
  const label = document.createElement("span");
  label.className = "pin-label";
  label.textContent = name;
  pin.append(dot, label);
  pin.addEventListener("click", (event) => {
    event.stopPropagation();
    selectCourse(name);
  });
  return pin;
}

async function loadCourses() {
  const center = courseMap.map.getCenter();
  if (courseMap.loadedAt && courseMap.loadedAt.distanceTo(center) < 8000) return;
  courseMap.loadedAt = center;
  setMapStatus(t("Finding golf courses nearby…"));
  try {
    const { courses, missing } = await request(API.courses + "?lat=" + center.lat.toFixed(4) + "&lng=" + center.lng.toFixed(4));
    for (const course of courses) {
      courseMap.courses.set(course.name, course);
      if (courseMap.markers.has(course.name)) continue;
      const marker = new maplibregl.Marker({ element: coursePin(course.name), anchor: "center" })
        .setLngLat([course.lng, course.lat]).addTo(courseMap.map);
      courseMap.markers.set(course.name, marker);
    }
    setMapStatus((courses.length ? t("Tap a pin to choose that course. Drag the map to see more.")
      : t("No golf courses found here. Drag the map or type the course name.")) +
      (missing ? " " + t("Part of this area didn't load; drag the map a little to try again.") : ""));
  } catch (error) {
    courseMap.loadedAt = null;
    setMapStatus(error instanceof ApiError ? error.message : t("Could not load nearby courses. Type the course name instead."));
  }
}

let mapStyle = null;
function loadMapStyle() {
  mapStyle ??= fetch(STYLE_URL).then((response) => {
    if (!response.ok) throw new Error("Map style unavailable");
    return response.json();
  }).then(simplifyStyle).catch((error) => {
    mapStyle = null;
    throw error;
  });
  return mapStyle;
}

// Creates a minimal map in a container and waits for it to finish loading.
// MapLibre's own control text in Chinese (English is its default). Applies to maps created afterwards.
const mapLocale = () => language() === "zh" ? {
  "Map.Title": "地图",
  "NavigationControl.ZoomIn": "放大",
  "NavigationControl.ZoomOut": "缩小",
  "NavigationControl.ResetBearing": "重置方向",
  "AttributionControl.ToggleAttribution": "显示或隐藏版权信息",
  "AttributionControl.MapFeedback": "地图反馈",
  "CooperativeGesturesHandler.WindowsHelpText": "按住 Ctrl 并滚动以缩放地图",
  "CooperativeGesturesHandler.MacHelpText": "按住 ⌘ 并滚动以缩放地图",
  "CooperativeGesturesHandler.MobileHelpText": "用两根手指移动地图",
} : {};

async function newMap(container, center, zoom, options = {}) {
  const map = new maplibregl.Map({
    container, style: structuredClone(await loadMapStyle()), center, zoom, ...options, locale: mapLocale(),
    attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, touchPitch: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  await new Promise((resolve) => map.once("load", resolve));
  // Start with the credits collapsed behind the ⓘ button.
  map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
  return map;
}

async function createMap() {
  courseMap.map = await newMap("course-map", BOSTON, 10);
  courseMap.map.on("moveend", loadCourses);
}

async function openCourseMap() {
  selectCourse(null);
  courseMap.ready ??= createMap().catch((error) => {
    courseMap.ready = null;
    throw error;
  });
  try {
    await courseMap.ready;
  } catch {
    setMapStatus(t("The map could not load. Type the course name instead."));
    return;
  }
  courseMap.map.resize();
  if (courseMap.located) {
    void loadCourses();
    return;
  }
  setMapStatus(t("Finding your location…"));
  if (!navigator.geolocation) {
    courseMap.located = true;
    void loadCourses();
    return;
  }
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    courseMap.located = true;
    const here = [coords.longitude, coords.latitude];
    const dot = document.createElement("div");
    dot.className = "you-dot";
    dot.title = t("You are here");
    new maplibregl.Marker({ element: dot }).setLngLat(here).addTo(courseMap.map);
    courseMap.map.jumpTo({ center: here, zoom: 11 });
    void loadCourses();
  }, () => {
    courseMap.located = true;
    void loadCourses().then(() => {
      if (courseMap.markers.size) setMapStatus(t("Showing Boston. Allow location access to center the map on you."));
    });
  }, { timeout: 8000, maximumAge: 10 * 60 * 1000 });
}

// ---- Home map: you, nearby courses, and the rounds posted at each ----
const homeMap = {
  map: null, ready: null, you: null, noLocation: false, status: "Loading the map…",
  loadedAt: null, courses: new Map(), pins: new Map(),
};
const courseKey = (name) => name.trim().toLowerCase();

function setHomeStatus(message = homeMap.status) {
  // Kept in English and translated when shown, so a language change updates it.
  homeMap.status = message;
  get("home-map-status").textContent = t(message) +
    (homeMap.noLocation ? " " + t("Allow location access to see yourself on the map.") : "");
}

// Places to pin: every nearby course, plus positions of rounds at courses the map doesn't know.
function homePlaces() {
  const places = new Map([...homeMap.courses].map(([key, course]) => [key, { ...course, rounds: [] }]));
  const all = [...places.values()];
  for (const post of state.posts) {
    if (post.lat === null || post.lat === undefined) continue;
    const here = new maplibregl.LngLat(post.lng, post.lat);
    const place = places.get(courseKey(post.course)) ??
      all.find((course) => here.distanceTo(new maplibregl.LngLat(course.lng, course.lat)) < 300);
    if (place) {
      place.rounds.push(post);
    } else {
      const added = { name: post.course, lat: post.lat, lng: post.lng, rounds: [post] };
      places.set(courseKey(post.course), added);
      all.push(added);
    }
  }
  return places;
}

function homePin(place) {
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "course-pin";
  const dot = document.createElement("span");
  dot.className = "pin-dot";
  dot.textContent = "⛳";
  const label = document.createElement("span");
  label.className = "pin-label";
  pin.append(dot, label);
  pin.addEventListener("click", (event) => {
    event.stopPropagation();
    openCoursePlace(pin.place);
  });
  return pin;
}

function renderHomePins() {
  if (!homeMap.map) return;
  const places = homePlaces();
  for (const [key, marker] of homeMap.pins) {
    if (!places.has(key)) {
      marker.remove();
      homeMap.pins.delete(key);
    }
  }
  for (const [key, place] of places) {
    let marker = homeMap.pins.get(key);
    if (!marker) {
      marker = new maplibregl.Marker({ element: homePin(place), anchor: "center" })
        .setLngLat([place.lng, place.lat]).addTo(homeMap.map);
      homeMap.pins.set(key, marker);
    }
    const pin = marker.getElement();
    const count = place.rounds.length;
    pin.place = place;
    pin.classList.toggle("has-rounds", count > 0);
    pin.querySelector(".pin-label").textContent = place.name;
    pin.setAttribute("aria-label", place.name + ", " + (count ? roundLabel(count) : t("no rounds posted")));
    let badge = pin.querySelector(".pin-count");
    if (count && !badge) {
      badge = document.createElement("span");
      badge.className = "pin-count";
      pin.querySelector(".pin-dot").append(badge);
    }
    if (badge) {
      badge.textContent = count;
      badge.hidden = !count;
    }
  }
}

const MIN_COURSE_ZOOM = 8;
// Below ALL_PINS_ZOOM (about a metro area) only courses with rounds keep their pin; below
// NO_PINS_ZOOM none do.
const ALL_PINS_ZOOM = 8.5;
const NO_PINS_ZOOM = 7;

function updatePinZoom() {
  const zoom = homeMap.map.getZoom();
  const box = homeMap.map.getContainer();
  box.classList.toggle("pins-busy-only", zoom < ALL_PINS_ZOOM);
  box.classList.toggle("pins-hidden", zoom < NO_PINS_ZOOM);
}

// Search radius (km) that covers the map's view: center to corner, capped by the server at 60.
function viewRadius(map) {
  const corner = map.getBounds().getNorthEast();
  return Math.min(60, Math.max(5, Math.ceil(map.getCenter().distanceTo(corner) / 1000)));
}

// The pill at the bottom of the home map: loading, "Search this area", or a hint.
function setMapPill(state) {
  const pill = get("map-search");
  const labels = {
    loading: "Finding golf courses…", retry: "↻ Search this area",
    signin: "Sign in to see courses here", zoom: "Zoom in to find courses",
  };
  pill.hidden = !state;
  if (!state) return;
  pill.dataset.state = state;
  pill.textContent = t(labels[state]);
  pill.disabled = state === "loading";
  pill.classList.toggle("loading", state === "loading");
}

// Loads courses around the map's center. It runs when the map stops moving, skipping small
// moves, and again (force) from "Search this area" or after signing in.
async function loadHomeCourses(force = false) {
  const map = homeMap.map;
  if (map.getZoom() < MIN_COURSE_ZOOM) {
    setMapPill("zoom");
    return;
  }
  const center = map.getCenter();
  const radius = viewRadius(map);
  const signedIn = Boolean(state.profile);
  // Skip small moves that stay inside the area already searched.
  if (!force && homeMap.loadedAt && homeMap.signedIn === signedIn &&
      homeMap.loadedAt.distanceTo(center) / 1000 + radius <= homeMap.loadedRadius + 8) {
    if (get("map-search").dataset.state === "zoom") setMapPill(homeMap.loading ? "loading" : homeMap.pillAfterLoad);
    return;
  }
  homeMap.loadedAt = center;
  homeMap.loadedRadius = radius;
  homeMap.signedIn = signedIn;
  const attempt = (homeMap.attempt ?? 0) + 1;
  homeMap.attempt = attempt;
  homeMap.loading = true;
  setMapPill("loading");
  setHomeStatus(("Finding golf courses in this area…"));
  let pill = null;
  try {
    const { courses, missing } = await request(API.courses + "?lat=" + center.lat.toFixed(4) + "&lng=" + center.lng.toFixed(4) + "&radius=" + radius);
    if (attempt !== homeMap.attempt) return;
    for (const course of courses) homeMap.courses.set(courseKey(course.name), course);
    renderHomePins();
    // Guests only see areas someone has already loaded; signed-in golfers can retry the rest.
    if (missing) pill = signedIn ? "retry" : "signin";
    setHomeStatus((courses.length ? "Tap a course to see its rounds. Dark pins have rounds posted."
      : missing ? (signedIn ? "Courses here didn't load. Tap Search this area to try again." : "Sign in to see golf courses in new areas.")
        : "No golf courses found here. Drag the map to look around."));
  } catch {
    if (attempt !== homeMap.attempt) return;
    homeMap.loadedAt = null;
    renderHomePins();
    pill = "retry";
    setHomeStatus(("Courses here didn't load. The course database is busy; tap Search this area to try again."));
  }
  homeMap.loading = false;
  homeMap.pillAfterLoad = pill;
  // Zoomed out meanwhile: keep the zoom hint; it switches to this result when you zoom back in.
  if (homeMap.map.getZoom() >= MIN_COURSE_ZOOM) setMapPill(pill);
}

get("map-search").addEventListener("click", () => {
  const { state: pillState } = get("map-search").dataset;
  if (pillState === "signin") requireAccount();
  else if (pillState === "zoom") homeMap.map.easeTo({ zoom: MIN_COURSE_ZOOM + 1.5 });
  else if (pillState === "retry") void loadHomeCourses(true);
});

// center: true (the "center on me" button) moves the map to you every time, with a fresh fix.
function locateOnHomeMap({ center = false } = {}) {
  if (!navigator.geolocation) return;
  // The demo's rounds are around Boston, so the map stays there unless you ask.
  if (!center && state.profile?.demo) return;
  const button = homeMap.locateButton;
  if (center) button?.classList.add("busy");
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    button?.classList.remove("busy");
    const here = [coords.longitude, coords.latitude];
    setMyLocation(...here);
    if (homeMap.noLocation) {
      homeMap.noLocation = false;
      setHomeStatus();
    }
    if (!homeMap.you) {
      const dot = document.createElement("div");
      dot.className = "you-dot";
      dot.title = t("You are here");
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", t("Your location"));
      homeMap.you = new maplibregl.Marker({ element: dot }).setLngLat(here).addTo(homeMap.map);
      homeMap.map.jumpTo({ center: here, zoom: Math.max(homeMap.map.getZoom(), 11) });
      homeMap.map.once("idle", () => void showHomeTown(here));
    } else {
      homeMap.you.setLngLat(here);
      if (center) homeMap.map.easeTo({ center: here, zoom: Math.max(homeMap.map.getZoom(), 11) });
    }
  }, () => {
    button?.classList.remove("busy");
    homeMap.noLocation = true;
    myLocation.denied = true;
    setHomeStatus();
  }, center ? { timeout: 10000, maximumAge: 30 * 1000 } : { timeout: 8000, maximumAge: 10 * 60 * 1000 });
}

// A map button, above the zoom buttons, that brings the map back to where you are.
function addLocateControl(map) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "locate-button";
  button.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/></svg>';
  const label = () => {
    button.title = t("Center on my location");
    button.setAttribute("aria-label", t("Center on my location"));
  };
  label();
  button.addEventListener("click", () => locateOnHomeMap({ center: true }));
  const group = document.createElement("div");
  group.className = "maplibregl-ctrl maplibregl-ctrl-group";
  group.append(button);
  map.addControl({ onAdd: () => group, onRemove: () => group.remove() }, "bottom-right");
  homeMap.locateButton = button;
  homeMap.labelLocateButton = label;
}

// Names the town you are in from the map's own place labels, so your position never leaves
// the browser. Only that town's public map point is sent to look up its state ("MA").
// The Nearby rounds subtitle names your area once the map knows it, else "near you".
let homeArea = null;
function renderRoundsIntro() {
  get("rounds-intro").textContent = homeArea ? t("Find an open spot around {place}.", { place: homeArea })
    : t("Find an open spot near you.");
}

async function showHomeTown([lng, lat]) {
  const here = new maplibregl.LngLat(lng, lat);
  let nearest = null;
  // The area's main city, for "Find an open spot around Boston": the most important city
  // (lowest map rank) within 60 km, the closer one on a tie.
  let main = null;
  for (const feature of homeMap.map.querySourceFeatures("openmaptiles", { sourceLayer: "place" })) {
    const { class: kind, name, name_en: english, rank = 99 } = feature.properties;
    if (!["city", "town", "village"].includes(kind) || feature.geometry.type !== "Point") continue;
    const point = new maplibregl.LngLat(...feature.geometry.coordinates);
    const distance = here.distanceTo(point);
    if (distance < 25_000 && (!nearest || distance < nearest.distance)) {
      nearest = { name: english || name, point, distance };
    }
    if (kind === "city" && distance < 60_000 && (!main || rank < main.rank || (rank === main.rank && distance < main.distance))) {
      main = { name: english || name, rank, distance };
    }
  }
  homeArea = main?.name ?? nearest?.name ?? null;
  renderRoundsIntro();
  if (!nearest?.name) return;
  const label = get("home-location");
  label.textContent = nearest.name.toUpperCase();
  try {
    const { region } = await request(API.region + "?lat=" + nearest.point.lat.toFixed(4) + "&lng=" + nearest.point.lng.toFixed(4));
    if (region) label.textContent = nearest.name.toUpperCase() + ", " + region;
  } catch {
    // The town name alone is fine when the state can't be looked up.
  }
}

async function createHomeMap() {
  // Cooperative gestures keep page scrolling working: Ctrl/⌘ + scroll or two fingers move the map.
  homeMap.map = await newMap("home-map", BOSTON, 10.5, { cooperativeGestures: true });
  homeMap.map.on("moveend", () => void loadHomeCourses());
  homeMap.map.on("zoom", updatePinZoom);
  updatePinZoom();
  renderHomePins();
  void loadHomeCourses();
  if (navigator.geolocation) addLocateControl(homeMap.map);
  locateOnHomeMap();
}

async function showHomeMap() {
  homeMap.ready ??= createHomeMap().catch((error) => {
    homeMap.ready = null;
    throw error;
  });
  try {
    await homeMap.ready;
    homeMap.map.resize();
  } catch {
    setHomeStatus(("The map could not load. All rounds are listed below."));
  }
}

// ---- Course window: the rounds posted at one course ----
let coursePlace = null;

function openCoursePlace(place) {
  coursePlace = place;
  get("course-name").textContent = place.name;
  const rounds = [...place.rounds].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const meta = [rounds.length ? plural(rounds.length, "{n} round posted", "{n} rounds posted") : t("No rounds yet")];
  if (homeMap.you) {
    const miles = homeMap.you.getLngLat().distanceTo(new maplibregl.LngLat(place.lng, place.lat)) / 1609.34;
    meta.push(t("{miles} mi from you", { miles: milesLabel(miles) }));
  }
  get("course-meta").textContent = meta.join(" · ");
  get("course-rounds").replaceChildren(...rounds.map((post) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "course-round";
    const tile = document.createElement("div");
    tile.className = "date-tile";
    const month = document.createElement("span");
    month.textContent = formatDate(post.date, { month: "short" });
    const day = document.createElement("strong");
    day.textContent = formatDate(post.date, { day: "numeric" });
    tile.append(month, day);
    const main = document.createElement("div");
    main.className = "course-round-main";
    const when = document.createElement("strong");
    when.textContent = formatDate(post.date, { weekday: "short" }) + " · " + teeTime(post.time) + " · " + holesLabel(post.holes);
    const who = document.createElement("span");
    who.textContent = t("Hosted by {name}", { name: post.host });
    main.append(when, who);
    const status = document.createElement("span");
    status.className = "status";
    status.textContent = spotsLabel(post.available);
    button.append(tile, main, status);
    button.addEventListener("click", () => {
      get("course-dialog").close();
      void openRound(post.id);
    });
    item.append(button);
    return item;
  }));
  get("course-empty").hidden = rounds.length > 0;
  get("course-dialog").showModal();
  get("course-dialog").querySelector(".close").focus();
}

get("course-dialog").querySelector(".close").addEventListener("click", () => get("course-dialog").close());
get("course-post").addEventListener("click", () => {
  get("course-dialog").close();
  postPreset = state.profile ? coursePlace?.name ?? null : null;
  get("new-post").click();
});

// Crops a chosen image to the given size in the browser, so uploads stay small.
async function resizeImage(file, width, height) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.max(width / bitmap.width, height / bitmap.height);
  const cropWidth = width / scale;
  const cropHeight = height / scale;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(bitmap, (bitmap.width - cropWidth) / 2, (bitmap.height - cropHeight) / 2,
    cropWidth, cropHeight, 0, 0, width, height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("resize")), "image/jpeg", 0.86));
}

const photoSizes = { avatar: [400, 400], cover: [1500, 500] };
let photoKind = "avatar";

function renderPhotoEditor() {
  const { profile } = state;
  if (!profile) return;
  fillAvatar(get("edit-avatar"), profile.name, profile.avatar);
  showCover(get("edit-cover"), profile.cover);
  document.querySelector('[data-remove="avatar"]').hidden = !profile.avatar;
  document.querySelector('[data-remove="cover"]').hidden = !profile.cover;
}

// Errors show inside Edit profile when it is open, otherwise as a toast.
function photoError(message) {
  get("photo-error").textContent = message;
  get("photo-error").hidden = !message || !get("profile-dialog").open;
  if (message && !get("profile-dialog").open) notify(message);
}

async function sendPhoto(kind, blob) {
  const response = await fetch(API.photo(kind), blob ? {
    method: "PUT", headers: { "Content-Type": blob.type }, body: blob,
  } : { method: "DELETE" });
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response.status, translateServer(payload.error));
  update(payload);
}

document.querySelectorAll("[data-photo]").forEach((button) => button.addEventListener("click", () => {
  photoKind = button.dataset.photo;
  photoError("");
  get("photo-file").value = "";
  get("photo-file").click();
}));
get("photo-file").addEventListener("change", async () => {
  const file = get("photo-file").files[0];
  if (!file) return;
  const buttons = document.querySelectorAll("[data-photo], [data-remove]");
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const blob = await resizeImage(file, ...photoSizes[photoKind]).catch(() => {
      throw new ApiError(0, t("Couldn't read that image. Try a JPEG or PNG."));
    });
    await sendPhoto(photoKind, blob);
    notify(photoKind === "avatar" ? t("Photo updated.") : t("Cover updated."));
  } catch (error) {
    photoError(error instanceof ApiError ? error.message : t("Could not upload. Try again."));
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
});
document.querySelectorAll("[data-remove]").forEach((button) => button.addEventListener("click", async () => {
  photoError("");
  try {
    await sendPhoto(button.dataset.remove);
  } catch (error) {
    photoError(error instanceof ApiError ? error.message : t("Could not remove. Try again."));
  }
}));

// ---- Edit bag ----
const bagChoices = { woods: BAG.woods, hybrids: BAG.hybrids, wedges: BAG.wedges };
const clubLabel = (kind, value) => kind === "wedges" ? value + "°" : t(value);

function removeRow(row) {
  const trigger = row.querySelector(".picker-trigger");
  document.getElementById(trigger?.getAttribute("aria-controls"))?.remove();
  row.remove();
}

function clubRow(section, club = {}) {
  const { kind, field } = section.dataset;
  const row = document.createElement("div");
  row.className = "club-row";
  const used = [...section.querySelectorAll("select")].map((select) => select.value);
  const choice = club[field] ?? bagChoices[kind].find((value) => !used.includes(String(value)));
  const select = document.createElement("select");
  select.setAttribute("aria-label", kind === "wedges" ? t("Loft") : t("Club"));
  select.append(...bagChoices[kind].map((value) => new Option(clubLabel(kind, value), value)));
  select.value = choice;
  const brand = document.createElement("input");
  brand.placeholder = t("Brand");
  brand.maxLength = 30;
  brand.value = club.brand ?? "";
  brand.setAttribute("aria-label", t("Brand"));
  const model = document.createElement("input");
  model.placeholder = t("Model");
  model.maxLength = 40;
  model.value = club.model ?? "";
  model.setAttribute("aria-label", t("Model"));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "close remove-club";
  remove.setAttribute("aria-label", t("Remove club"));
  remove.textContent = "×";
  remove.addEventListener("click", () => {
    removeRow(row);
    updateBagTotal();
  });
  row.append(select, brand, model, remove);
  section.querySelector(".club-rows").append(row);
  enhanceSelect(select);
  return row;
}

function readBag() {
  const bag = emptyBag();
  for (const section of document.querySelectorAll("#bag-form [data-kind]")) {
    const { kind, field } = section.dataset;
    bag[kind] = [...section.querySelectorAll(".club-row")].map((row) => {
      const [brand, model] = row.querySelectorAll("input");
      const value = row.querySelector("select").value;
      return { [field]: kind === "wedges" ? Number(value) : value, brand: brand.value.trim(), model: model.value.trim() };
    });
  }
  bag.irons = {
    clubs: [...document.querySelectorAll("#iron-chips [aria-pressed=true]")].map((chip) => chip.dataset.club),
    brand: get("iron-brand").value.trim(), model: get("iron-model").value.trim(),
  };
  const putter = { brand: get("putter-brand").value.trim(), model: get("putter-model").value.trim() };
  bag.putter = putter.brand || putter.model ? putter : null;
  return bag;
}

function updateBagTotal() {
  const bag = readBag();
  const count = bagCount(bag);
  const total = get("bag-total");
  total.textContent = t("{n} of {max} clubs", { n: count, max: BAG.maxClubs }) +
    (count > BAG.maxClubs ? " — " + t("remove {n}", { n: count - BAG.maxClubs }) : "");
  total.classList.toggle("over", count > BAG.maxClubs);
  for (const section of document.querySelectorAll("#bag-form [data-kind]")) {
    section.querySelector(".add-club").disabled = section.querySelectorAll(".club-row").length >= bagChoices[section.dataset.kind].length;
  }
}

get("iron-chips").append(...BAG.irons.map((club) => {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "iron-chip";
  chip.dataset.club = club;
  chip.textContent = club;
  chip.setAttribute("aria-pressed", "false");
  chip.addEventListener("click", () => {
    chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
    updateBagTotal();
  });
  return chip;
}));
document.querySelectorAll("#bag-form .add-club").forEach((button) => button.addEventListener("click", () => {
  const row = clubRow(button.closest("[data-kind]"));
  row.querySelector("input").focus();
  updateBagTotal();
}));
get("bag-form").addEventListener("input", updateBagTotal);
get("bag-form").addEventListener("change", updateBagTotal);

// ---- Messages ----
const messagesView = { thread: null, conversations: [], timer: null };

function formatStamp(ms) {
  const date = new Date(ms);
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(locale(), sameDay ? { hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function setUnread(count) {
  if (state.profile) state.profile.unread = count;
  for (const id of ["menu-unread", "nav-unread"]) {
    get(id).hidden = !count;
    get(id).textContent = count > 9 ? "9+" : String(count);
  }
  get("menu-button").setAttribute("aria-label", count ? t("Menu, {n} unread messages", { n: count }) : t("Menu"));
}

const threadId = () => Number(/^#messages\/(\d+)$/.exec(location.hash)?.[1]) || null;

function messageBubbles(container, messages) {
  let lastPost = null;
  container.replaceChildren(...messages.flatMap((message) => {
    const nodes = [];
    if (message.post && message.post.id !== lastPost) {
      const about = document.createElement(message.post.upcoming ? "button" : "p");
      about.className = "message-about";
      if (message.post.upcoming) {
        about.type = "button";
        about.addEventListener("click", () => openRound(message.post.id));
      }
      about.textContent = t("About {course} · {when}", { course: message.post.course,
        when: roundDay(message.post.date) + ", " + teeTime(message.post.time) });
      nodes.push(about);
      lastPost = message.post.id;
    }
    const bubble = document.createElement("div");
    bubble.className = "bubble " + (message.kind === "notice" ? "notice" : message.fromMe ? "mine" : "theirs");
    const body = document.createElement("p");
    // Round notices are stored in English; they're shown in the chosen language.
    body.textContent = message.kind === "notice" ? translateServer(message.body) : message.body;
    const time = document.createElement("time");
    time.dateTime = new Date(message.created).toISOString();
    time.textContent = formatStamp(message.created);
    bubble.append(body, time);
    nodes.push(bubble);
    return nodes;
  }));
}

function renderConversations() {
  const list = get("conversations");
  const active = threadId();
  list.replaceChildren(...messagesView.conversations.map(({ golfer, last, unread }) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = "#messages/" + golfer.id;
    link.className = "conversation" + (golfer.id === active ? " active" : "") + (unread ? " unread" : "");
    if (golfer.id === active) link.setAttribute("aria-current", "true");
    const avatar = document.createElement("span");
    avatar.className = "host-avatar member-avatar";
    avatar.setAttribute("aria-hidden", "true");
    fillAvatar(avatar, golfer.name, golfer.avatar);
    const text = document.createElement("span");
    text.className = "conversation-text";
    const top = document.createElement("span");
    top.className = "conversation-top";
    const name = document.createElement("strong");
    name.textContent = golfer.deleted ? t("Deleted golfer") : golfer.name;
    const time = document.createElement("span");
    time.className = "muted";
    time.textContent = formatStamp(last.created);
    top.append(name, time);
    const preview = document.createElement("span");
    preview.className = "conversation-preview";
    const lastText = last.kind === "notice" ? translateServer(last.body) : last.body;
    preview.textContent = last.fromMe ? t("You: {text}", { text: lastText }) : lastText;
    text.append(top, preview);
    link.append(avatar, text);
    if (unread) {
      const badge = document.createElement("span");
      badge.className = "nav-badge";
      badge.textContent = unread;
      badge.setAttribute("aria-label", t("{n} unread", { n: unread }));
      link.append(badge);
    }
    item.append(link);
    return item;
  }));
  get("conversations-empty").hidden = messagesView.conversations.length > 0;
}

const hasReplied = (thread) => thread.messages.some((message) => !message.fromMe);
const oneMessageRule = (name) => t("Until {name} replies, you can send only one message.", { name });

function renderThread() {
  const data = messagesView.thread;
  const open = Boolean(data);
  get("messages-layout").classList.toggle("thread-open", open);
  get("thread-placeholder").hidden = open;
  for (const id of ["thread-head", "thread-messages"]) get(id).hidden = !open;
  get("reply-form").hidden = !open || !data.canSend;
  get("reply-wait").hidden = !open || data.canSend;
  // Before the other golfer has ever replied, remind the sender of the one-message rule.
  get("reply-hint").hidden = !open || !data.canSend || hasReplied(data);
  if (!open) return;
  fillAvatar(get("thread-avatar"), data.golfer.name, data.golfer.avatar);
  get("thread-name").textContent = data.golfer.deleted ? t("Deleted golfer") : data.golfer.name;
  get("thread-actions").hidden = data.golfer.deleted;
  get("reply-hint").textContent = oneMessageRule(data.golfer.name);
  get("reply-wait").textContent = t("Message sent.") + " " + oneMessageRule(data.golfer.name);
  const box = get("thread-messages");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const count = box.querySelectorAll(".bubble").length;
  messageBubbles(box, data.messages);
  if (atBottom || count !== data.messages.length) box.scrollTop = box.scrollHeight;
}

async function loadMessages() {
  if (!state.profile) return;
  try {
    const list = await request(API.messages);
    messagesView.conversations = list.conversations;
    setUnread(list.unread);
    const id = threadId();
    if (id && !get("messages").hidden) {
      messagesView.thread = await request(API.thread(id));
      setUnread(messagesView.thread.unread);
      // Opening a thread marks it read, so refresh the list's badges.
      const entry = messagesView.conversations.find(({ golfer }) => golfer.id === id);
      if (entry) entry.unread = 0;
    } else {
      messagesView.thread = null;
    }
  } catch (error) {
    if (error.status === 404 || error.status === 400) {
      messagesView.thread = null;
      notify(error.message);
    }
  }
  if (!get("messages").hidden) {
    renderConversations();
    renderThread();
  }
}

async function showMessages() {
  const signedIn = Boolean(state.profile);
  get("guest-messages").hidden = signedIn || loading;
  get("messages-layout").hidden = !signedIn;
  if (!signedIn) {
    messagesView.thread = null;
    messagesView.conversations = [];
    return;
  }
  if (messagesView.thread && messagesView.thread.golfer.id !== threadId()) messagesView.thread = null;
  renderThread();
  await loadMessages();
}

get("reply-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = get("reply-body").value.trim();
  if (!body || !messagesView.thread) return;
  const button = get("reply-form").querySelector("button");
  button.disabled = true;
  get("reply-error").hidden = true;
  try {
    messagesView.thread = await request(API.thread(messagesView.thread.golfer.id), "POST", { body });
    get("reply-body").value = "";
    renderThread();
    await loadMessages();
    get("reply-body").focus();
  } catch (error) {
    get("reply-error").textContent = error instanceof ApiError ? error.message : t("Could not send. Try again.");
    get("reply-error").hidden = false;
  } finally {
    button.disabled = false;
  }
});
get("reply-body").addEventListener("keydown", (event) => {
  // Enter sends; Shift+Enter starts a new line.
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    get("reply-form").requestSubmit();
  }
});
// Check for new messages every 20 seconds while signed in.
setInterval(() => {
  if (state.profile && document.visibilityState === "visible") void loadMessages();
}, 20_000);

// ---- Message the host from a round ----
async function openCompose() {
  if (!requireAccount()) return;
  const { round } = roundView.data;
  get("compose-error").hidden = true;
  get("compose-done").hidden = true;
  get("compose-title").textContent = t("Message {name}", { name: round.host });
  get("compose-about").textContent = "About " + round.course + " · " +
    formatDate(round.date, { weekday: "short", month: "short", day: "numeric" }) + ", " + formatTime(round.time) + " ET";
  get("compose-body").value = "";
  get("compose-body").placeholder = t("Hi {name}, is there still room in your round?", { name: round.host.split(" ")[0] });
  get("compose-open").href = "#messages/" + round.hostId;
  let thread;
  try {
    thread = await request(API.thread(round.hostId));
  } catch (error) {
    get("round-error").textContent = error instanceof ApiError ? error.message : t("Could not reach the server. Try again.");
    get("round-error").hidden = false;
    return;
  }
  fillAvatar(get("compose-avatar"), thread.golfer.name, thread.golfer.avatar);
  messageBubbles(get("compose-history"), thread.messages.slice(-3));
  get("compose-history").hidden = thread.messages.length === 0;
  get("compose-form").hidden = !thread.canSend;
  get("compose-hint").textContent = oneMessageRule(round.host);
  get("compose-hint").hidden = hasReplied(thread);
  if (!thread.canSend) {
    get("compose-status").textContent = t("You messaged {name}.", { name: round.host }) + " " + oneMessageRule(round.host);
    get("compose-done").hidden = false;
  }
  get("round-view").hidden = true;
  get("compose-view").hidden = false;
  (thread.canSend ? get("compose-body") : get("compose-open")).focus();
}

get("round-message").addEventListener("click", openCompose);
get("compose-back").addEventListener("click", () => {
  get("compose-view").hidden = true;
  get("round-view").hidden = false;
  get("round-message").focus();
});
get("compose-open").addEventListener("click", () => get("round-dialog").close());
get("compose-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { round } = roundView.data;
  const body = get("compose-body").value.trim();
  if (!body) return;
  const button = get("compose-form").querySelector("button");
  button.disabled = true;
  get("compose-error").hidden = true;
  try {
    const thread = await request(API.thread(round.hostId), "POST", { body, postId: round.id });
    messageBubbles(get("compose-history"), thread.messages.slice(-3));
    get("compose-history").hidden = false;
    get("compose-form").hidden = !thread.canSend;
    get("compose-body").value = "";
    get("compose-status").textContent = thread.canSend ? t("Message sent.") : t("Message sent.") + " " + oneMessageRule(round.host);
    get("compose-done").hidden = false;
    get("compose-open").focus();
    notify(t("Message sent."));
  } catch (error) {
    get("compose-error").textContent = error instanceof ApiError ? error.message : t("Could not send. Try again.");
    get("compose-error").hidden = false;
  } finally {
    button.disabled = false;
  }
});

const roundView = { id: null, map: null, marker: null, data: null };

function memberRow(member) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "member";
  button.setAttribute("aria-label", t("View {name}'s profile", { name: member.name }));
  const avatar = document.createElement("span");
  avatar.className = "host-avatar member-avatar";
  avatar.setAttribute("aria-hidden", "true");
  fillAvatar(avatar, member.name, member.avatar);
  const info = document.createElement("span");
  info.className = "member-info";
  const name = document.createElement("strong");
  name.textContent = (member.you ? t("{name} (you)", { name: member.name }) : member.name);
  const details = document.createElement("span");
  details.className = "muted";
  details.textContent = t(member.skill) + " · " + member.location;
  info.append(name, details);
  button.append(avatar, info);
  if (member.host) {
    const tag = document.createElement("span");
    tag.className = "member-role";
    tag.textContent = t("Host");
    button.append(tag);
  }
  button.addEventListener("click", () => openGolfer(member.id));
  item.append(button);
  return item;
}

async function showRoundMap(round) {
  const hasLocation = round.lat !== null && round.lat !== undefined;
  get("round-map").hidden = !hasLocation;
  get("round-map-missing").hidden = hasLocation;
  if (!hasLocation) return;
  const center = [round.lng, round.lat];
  try {
    roundView.map ??= await newMap("round-map", center, 13);
  } catch {
    get("round-map").hidden = true;
    get("round-map-missing").hidden = false;
    return;
  }
  roundView.map.resize();
  roundView.map.jumpTo({ center, zoom: 13 });
  roundView.marker?.remove();
  // A display-only pin with the course name always showing.
  const pin = document.createElement("div");
  pin.className = "course-pin selected";
  pin.setAttribute("aria-hidden", "true");
  const dot = document.createElement("span");
  dot.className = "pin-dot";
  dot.textContent = "⛳";
  const label = document.createElement("span");
  label.className = "pin-label";
  label.textContent = round.course;
  pin.append(dot, label);
  roundView.marker = new maplibregl.Marker({ element: pin, anchor: "center" }).setLngLat(center).addTo(roundView.map);
}

function renderRound() {
  const { round, members } = roundView.data;
  get("round-course").textContent = round.course;
  get("round-when").textContent = (round.played ? t("Played on {day}", { day: roundDay(round.date) }) : roundDay(round.date)) +
    " · " + teeTime(round.time) + " · " + holesLabel(round.holes);
  get("round-note").textContent = round.note;
  get("round-spots").textContent = spotsLabel(round.available);
  get("round-members").replaceChildren(...(members ?? []).map(memberRow));
  get("round-members").hidden = !members;
  get("round-members-guest").hidden = Boolean(members);
  // A played round is read-only: no spots, joining or host changes; just your score.
  get("round-spots").hidden = round.played;
  get("round-score").hidden = !round.played;
  if (round.played) {
    get("round-score-text").textContent = round.score ? t("You shot {n}", { n: round.score.strokes }) : t("How did it go?");
    get("round-score-button").textContent = round.score ? t("Edit score") : t("Log score");
    get("round-score-button").className = round.score ? "secondary" : "primary";
  }
  const join = get("round-join");
  join.hidden = Boolean(round.own || round.played);
  join.textContent = round.joined ? t("Leave round") : round.available ? t("Join round") : t("Round is full");
  join.disabled = Boolean(!round.joined && !round.available);
  get("host-actions").hidden = !round.own || round.played;
  get("cancel-confirm").hidden = true;
  get("round-message").hidden = Boolean(round.own);
  get("round-message").textContent = t("Message {name}", { name: round.host });
  get("round-report").hidden = Boolean(round.own || !members);
}

async function openRound(id) {
  const dialog = get("round-dialog");
  roundView.id = id;
  get("round-error").hidden = true;
  get("golfer-view").hidden = true;
  get("compose-view").hidden = true;
  get("edit-view").hidden = true;
  get("round-view").hidden = false;
  try {
    roundView.data = await request(API.round(id));
  } catch (error) {
    notify(error instanceof ApiError ? error.message : t("Could not load this round. Try again."));
    if (error.status === 404) await refresh();
    return;
  }
  renderRound();
  if (!dialog.open) dialog.showModal();
  get("round-view").querySelector(".close").focus();
  await showRoundMap(roundView.data.round);
}

// ---- Host: edit or cancel a round ----
const editForm = get("edit-form");
get("round-edit").addEventListener("click", () => {
  const { round } = roundView.data;
  editForm.reset();
  editForm.querySelector(".form-error").hidden = true;
  const fields = editForm.elements;
  fields.date.min = dateKey();
  fields.date.value = round.date;
  fields.time.value = round.time;
  fields.holes.value = String(round.holes);
  fields.spots.value = String(round.spots);
  fields.note.value = round.note;
  syncPickers(editForm);
  get("edit-course").textContent = round.course;
  get("round-view").hidden = true;
  get("edit-view").hidden = false;
  get("edit-back").focus();
});
get("edit-back").addEventListener("click", () => {
  get("edit-view").hidden = true;
  get("round-view").hidden = false;
  get("round-edit").focus();
});
editForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = editForm.querySelector("[type=submit]");
  const error = editForm.querySelector(".form-error");
  error.hidden = true;
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(editForm));
    update(await request(API.round(roundView.id), "PUT",
      { ...data, holes: Number(data.holes), spots: Number(data.spots) }));
    notify(t("Round updated."));
    await openRound(roundView.id);
  } catch (failure) {
    error.textContent = failure instanceof ApiError ? failure.message : t("Could not reach the server. Try again.");
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});
get("round-cancel").addEventListener("click", () => {
  const players = (roundView.data.members ?? []).filter((member) => !member.host).length;
  get("cancel-confirm-text").textContent = (players
    ? plural(players, "Cancel this round? The player who joined will get a message.", "Cancel this round? The {n} players who joined will get a message.")
    : t("Cancel this round? No one has joined yet.")) + " " + t("This can't be undone.");
  get("host-actions").hidden = true;
  get("cancel-confirm").hidden = false;
  get("cancel-no").focus();
});
get("cancel-no").addEventListener("click", () => {
  get("cancel-confirm").hidden = true;
  get("host-actions").hidden = false;
  get("round-cancel").focus();
});
get("cancel-yes").addEventListener("click", async () => {
  const button = get("cancel-yes");
  button.disabled = true;
  try {
    update(await request(API.round(roundView.id), "DELETE"));
    get("round-dialog").close();
    notify(t("Round canceled."));
  } catch (failure) {
    get("round-error").textContent = failure instanceof ApiError ? failure.message : t("Could not reach the server. Try again.");
    get("round-error").hidden = false;
  } finally {
    button.disabled = false;
  }
});

async function openGolfer(id) {
  get("round-error").hidden = true;
  try {
    const { golfer, scores } = await request(API.golfer(id));
    roundView.golfer = golfer;
    get("golfer-blocked").hidden = !golfer.blockedByYou;
    get("golfer-block").textContent = golfer.blockedByYou ? t("Unblock") : t("Block");
    fillAvatar(get("golfer-avatar"), golfer.name, golfer.avatar);
    showCover(get("golfer-cover"), golfer.cover);
    for (const holes of HOLES) {
      const { average } = scores.averages[holes];
      get("golfer-avg-" + holes).textContent = average === null ? "—" : average.toFixed(1);
    }
    get("golfer-total").textContent = scores.total;
    get("golfer-games").replaceChildren(...scores.recentRounds.map((game) => gameRow(game)));
    get("golfer-games").hidden = scores.recentRounds.length === 0;
    const clubs = renderBag(get("golfer-bag"), golfer.bag);
    get("golfer-bag").hidden = clubs === 0;
    get("golfer-bag-empty").hidden = clubs > 0;
    get("golfer-games-empty").hidden = scores.recentRounds.length > 0;
    get("golfer-name").textContent = golfer.name;
    get("golfer-rounds").textContent = roundsOnGolfer(golfer.roundsPlayed);
    get("golfer-location").textContent = golfer.location;
    showTags(get("golfer-tags"), [t(golfer.skill)]);
    get("golfer-bio").textContent = golfer.bio || t("No bio yet.");
    get("round-view").hidden = true;
    get("golfer-view").hidden = false;
    get("golfer-back").focus();
  } catch (error) {
    get("round-error").textContent = error instanceof ApiError ? error.message : t("Could not load this golfer. Try again.");
    get("round-error").hidden = false;
  }
}

// ---- Report and block ----
// target: { id, name, blocked?, post?: { id, course }, conversation? }
let safetyTarget = null;
const reportDialog = get("report-dialog");
const reportForm = get("report-form");
const blockDialog = get("block-dialog");

function openReport(target) {
  if (!requireAccount()) return;
  safetyTarget = target;
  reportForm.reset();
  reportForm.querySelector(".form-error").hidden = true;
  get("report-title").textContent = t("Report {name}", { name: target.name });
  get("report-about").textContent = target.post ? t("About their round at {course}.", { course: target.post.course })
    : target.conversation ? t("Your recent messages with {name} are included, so we can review them.", { name: target.name })
      : t("About their profile.");
  get("report-block-label").textContent = t("Also block {name}", { name: target.name });
  get("report-block-row").hidden = Boolean(target.blocked);
  reportDialog.showModal();
}

function openBlock(target) {
  if (target.blocked) {
    void unblock(target);
    return;
  }
  safetyTarget = target;
  blockDialog.querySelector(".form-error").hidden = true;
  get("block-title").textContent = t("Block {name}?", { name: target.name });
  blockDialog.showModal();
}

// After a block the golfer's rounds and conversation disappear, so close what showed them.
async function afterBlock(home, target) {
  update(home);
  if (get("round-dialog").open) get("round-dialog").close();
  if (threadId() === target.id) location.hash = "#messages";
  messagesView.thread = null;
  await loadMessages();
}

async function unblock(target, button) {
  if (button) button.disabled = true;
  try {
    update(await request(API.block(target.id), "DELETE"));
    notify(t("{name} is unblocked.", { name: target.name }));
    if (get("round-dialog").open && !get("golfer-view").hidden && roundView.golfer?.id === target.id) await openGolfer(target.id);
  } catch (failure) {
    notify(failure instanceof ApiError ? failure.message : t("Could not reach the server. Try again."));
  } finally {
    if (button) button.disabled = false;
  }
}

wireForm(reportDialog, reportForm, async (data) => {
  const target = safetyTarget;
  await request(API.reports, "POST", {
    golfer: target.id, post: target.post?.id ?? null, conversation: Boolean(target.conversation),
    reason: data.reason, details: data.details ?? "",
  });
  if (data.block && !target.blocked) await afterBlock(await request(API.block(target.id), "PUT"), target);
  notify(t("Thanks for reporting. We review every report within 24 hours."));
});
wireForm(blockDialog, get("block-form"), async () => {
  const target = safetyTarget;
  const home = await request(API.block(target.id), "PUT");
  blockDialog.close();
  await afterBlock(home, target);
  notify(t("{name} is blocked.", { name: target.name }));
});

get("golfer-report").addEventListener("click", () => {
  const golfer = roundView.golfer;
  openReport({ id: golfer.id, name: golfer.name, blocked: golfer.blockedByYou });
});
get("golfer-block").addEventListener("click", () => {
  const golfer = roundView.golfer;
  openBlock({ id: golfer.id, name: golfer.name, blocked: golfer.blockedByYou });
});
get("round-report").addEventListener("click", () => {
  const { round } = roundView.data;
  openReport({ id: round.hostId, name: round.host, post: { id: round.id, course: round.course } });
});
get("thread-report").addEventListener("click", () => {
  const { golfer } = messagesView.thread;
  openReport({ id: golfer.id, name: golfer.name, conversation: true });
});
get("thread-block").addEventListener("click", () => {
  const { golfer } = messagesView.thread;
  openBlock({ id: golfer.id, name: golfer.name });
});

get("golfer-back").addEventListener("click", () => {
  get("golfer-view").hidden = true;
  get("round-view").hidden = false;
  get("round-members").querySelector(".member")?.focus();
});
get("round-score-button").addEventListener("click", () => {
  const { round } = roundView.data;
  get("round-dialog").close();
  openRoundScore({ ...round, score: round.score ?? null });
});
get("round-dialog").querySelectorAll(".close").forEach((button) => {
  button.addEventListener("click", () => get("round-dialog").close());
});
get("round-join").addEventListener("click", async () => {
  if (!requireAccount()) return;
  const { round } = roundView.data;
  const button = get("round-join");
  button.disabled = true;
  try {
    await save(API.join(round.id), round.joined ? "DELETE" : "PUT", undefined,
      round.joined ? t("You left this round.") : t("You joined this round."));
    roundView.data = await request(API.round(round.id));
    renderRound();
  } catch (error) {
    get("round-error").textContent = error instanceof ApiError ? error.message : t("Could not reach the server. Try again.");
    get("round-error").hidden = false;
    await refresh();
  } finally {
    if (roundView.data) renderRound();
  }
});

const filters = ["hole-filter", "distance-filter"];
get("distance-filter").addEventListener("change", () => {
  if (get("distance-filter").value) askForLocation();
});
// Tee time choices are written in the chosen language; rebuilt (keeping the value) when it changes.
function fillTeeTimes() {
  for (const id of ["tee-time", "edit-time"]) {
    const select = get(id);
    const value = select.value;
    select.replaceChildren(...TEE_TIMES.map((time) => new Option(formatTime(time), time)));
    if (value) select.value = value;
  }
}
fillTeeTimes();

// ---- Language ----
const languageSelect = get("language-select");
languageSelect.replaceChildren(...Object.entries(LANGUAGES).map(([code, name]) => new Option(name, code)));
languageSelect.value = language();
languageSelect.addEventListener("change", () => {
  setLanguage(languageSelect.value);
  // Redraw everything that JavaScript wrote in the old language.
  fillTeeTimes();
  setAuthMode(authRegistering);
  passwordHint();
  setHomeStatus();
  renderRoundsIntro();
  const pill = get("map-search");
  if (!pill.hidden) setMapPill(pill.dataset.state);
  homeMap.labelLocateButton?.();
  renderPage();
  render();
  if (!get("settings").hidden) void renderLocationSetting();
  if (get("round-dialog").open && roundView.data) renderRound();
  // Messages already loaded (the page may be hidden) are redrawn from what's in memory.
  renderConversations();
  renderThread();
  syncPickers();
});
document.querySelectorAll("select").forEach(enhanceSelect);
document.querySelectorAll("input[type=date]").forEach(enhanceDate);
let postPreset = null;
// Typing a different course name hides the details of the pin that was picked.
get("post-form").elements.course.addEventListener("input", (event) => {
  renderCourseInfo(courseMap.courses.get(event.target.value.trim()) ?? null);
});
setupDialog("post", "new-post", (fields) => {
  fields.date.min = dateKey();
  fields.date.value = dateKey();
  fields.time.value = "08:00";
  // "Post a round here" from a course window fills in that course.
  if (postPreset) fields.course.value = postPreset;
  postPreset = null;
  renderCourseInfo(courseMap.courses.get(fields.course.value) ?? null);
  // Wait for showModal so the map can measure its size.
  setTimeout(openCourseMap);
}, async (data) => {
  // Send the course position only when the name still matches the pin that was picked.
  const pin = data.course.trim() === courseMap.selected ? courseMap.markers.get(courseMap.selected)?.getLngLat() : null;
  await save(API.posts, "POST", {
    ...data, holes: Number(data.holes), spots: Number(data.spots), ...(pin && { lat: pin.lat, lng: pin.lng }),
  }, t("Round posted."));
  for (const id of filters) get(id).value = "";
  syncPickers();
  renderPosts();
  if (get("home").hidden) {
    location.hash = "#rounds";
  } else {
    get("rounds").scrollIntoView();
  }
});

for (const id of filters) get(id).addEventListener("change", renderPosts);
get("refresh-posts").addEventListener("click", refresh);

window.addEventListener("hashchange", renderPage);
renderPage();
render();
void refresh();
