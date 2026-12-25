import { API, dateKey, HOLES, TEE_TIMES } from "./shared/contracts.js";
import * as L from "./vendor/leaflet.js";

const formatDate = (date, options) => new Intl.DateTimeFormat("en-US", {
  ...options, timeZone: "UTC",
}).format(new Date(date + "T12:00:00Z"));
const formatTime = (time) => new Intl.DateTimeFormat("en-US", {
  hour: "numeric", minute: "2-digit", timeZone: "UTC",
}).format(new Date("2000-01-01T" + time + ":00Z"));
const roundLabel = (count) => count + " " + (count === 1 ? "round" : "rounds");
const get = (id) => document.getElementById(id);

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
  if (!response.ok) throw new ApiError(response.status, payload.error);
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
    loadError = "Could not refresh rounds. Try again.";
    loading = false;
    renderPosts();
  } finally {
    button.disabled = false;
  }
}
function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase();
}

function showTags(container, labels) {
  container.replaceChildren(...labels.map((label) => {
    const tag = document.createElement("span");
    tag.textContent = label;
    return tag;
  }));
}

function renderPosts() {
  const holes = get("hole-filter").value;
  const posts = state.posts.filter((post) => !holes || post.holes === Number(holes));

  get("result-count").textContent = loading ? "Loading rounds…" : loadError || roundLabel(posts.length) + " found";
  get("posts").replaceChildren();
  for (const post of posts) {
    const card = get("post-template").content.cloneNode(true);
    const set = (selector, value) => { card.querySelector(selector).textContent = value; };
    const { joined, host, available } = post;
    set(".month", formatDate(post.date, {month: "short"}));
    set(".day", formatDate(post.date, {day: "numeric"}));
    set(".course", post.course);
    set(".status", available ? available + (available === 1 ? " spot left" : " spots left") : "Full");
    set(".post-meta", formatTime(post.time) + " ET");
    set(".post-note", post.note);
    set(".host-avatar", initials(host));
    set(".host-name", post.own ? "Hosted by you" : "Hosted by " + host);
    showTags(card.querySelector(".post-tags"), [post.holes + " holes"]);
    const button = card.querySelector(".join");
    button.textContent = post.own ? "Your post" : joined ? "Leave round" : available ? "Join round" : "Full";
    button.disabled = Boolean(post.own || (!joined && !available));
    button.dataset.postId = post.id;
    button.setAttribute("aria-label", button.textContent + " at " + post.course);
    button.addEventListener("click", async () => {
      if (!requireAccount()) return;
      button.disabled = true;
      try {
        await save(API.join(post.id), joined ? "DELETE" : "PUT", undefined,
          joined ? "You left this round." : "You joined this round.");
        get("posts").querySelector('[data-post-id="' + post.id + '"]')?.focus();
      } catch (error) {
        notify(error.message);
        await refresh();
      } finally {
        button.disabled = false;
      }
    });
    get("posts").append(card);
  }
  if (!posts.length && !loading && !loadError) {
    const empty = document.createElement("p");
    empty.className = "card";
    empty.textContent = state.posts.length ? "No rounds match these filters." : "No upcoming rounds yet. Post a round to get started.";
    get("posts").append(empty);
  }
}

function renderProfile() {
  const { profile, scores } = state;
  const account = get("account");
  account.classList.toggle("signed-in", Boolean(profile));
  account.setAttribute("aria-label", profile ? "Settings for " + profile.name : "Sign in");
  get("account-icon").toggleAttribute("hidden", Boolean(profile));
  get("account-initials").hidden = !profile;
  get("account-initials").textContent = profile ? initials(profile.name) : "";
  get("settings-name").textContent = profile ? profile.name : "";
  if (!profile) closeSettings();
  get("guest-profile").hidden = Boolean(profile);
  document.querySelector(".profile-card").hidden = !profile;
  document.querySelector(".score-card").hidden = !profile;
  get("top-courses").hidden = !profile;
  if (!profile) return;
  get("avatar").textContent = initials(profile.name);
  get("profile-name").textContent = profile.name;
  get("profile-location").textContent = profile.location;
  get("profile-bio").textContent = profile.bio;
  showTags(get("profile-tags"), [profile.skill]);
  for (const holes of HOLES) {
    const { count, average } = scores.averages[holes];
    get("avg-" + holes).textContent = average === null ? "—" : average.toFixed(1);
    get("count-" + holes).textContent = roundLabel(count);
  }

  const recentGames = get("recent-games");
  recentGames.replaceChildren(...scores.recentRounds.map((recent) => {
    const row = document.createElement("li");
    row.className = "recent-game-row";
    const info = document.createElement("p");
    info.textContent = recent.course;
    info.append(document.createElement("br"));
    const details = document.createElement("span");
    details.className = "muted";
    details.textContent = formatDate(recent.date, {month: "short", day: "numeric", year: "numeric"}) +
      " · " + recent.holes + " holes";
    info.append(details);
    const score = document.createElement("strong");
    score.textContent = recent.strokes + " strokes";
    row.append(info, score);
    return row;
  }));
  recentGames.hidden = scores.recentRounds.length === 0;
  get("recent-games-empty").hidden = !recentGames.hidden;

  const ranking = get("course-ranking");
  ranking.replaceChildren(...scores.topCourses.map(({ course, count, best }) => {
    const item = document.createElement("li");
    const total = document.createElement("span");
    total.className = "muted";
    total.textContent = roundLabel(count) + " · Best: " + best.strokes + " strokes (" + best.holes + " holes)";
    item.append(course, total);
    return item;
  }));
  ranking.hidden = scores.topCourses.length === 0;
  get("course-ranking-empty").hidden = !ranking.hidden;
}

function render() {
  renderPosts();
  renderProfile();
}

function renderPage() {
  const showProfile = location.hash === "#profile";
  const home = get("home");
  const profile = get("profile");
  const activeLink = get(showProfile ? "profile-link" : "discover-link");
  const inactiveLink = get(showProfile ? "discover-link" : "profile-link");
  const pageChanged = home.hidden !== showProfile;

  home.hidden = showProfile;
  profile.hidden = !showProfile;
  activeLink.setAttribute("aria-current", "page");
  inactiveLink.removeAttribute("aria-current");
  document.title = showProfile ? "My profile · Fairway Club" : "Fairway Club · Boston Golf";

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
  get("auth-title").textContent = registering ? "Create an account" : "Sign in";
  get("auth-submit").textContent = registering ? "Create account" : "Sign in";
  get("auth-mode").textContent = registering ? "Already have an account? Sign in" : "Create an account";
  get("register-name").hidden = !registering;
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
      errorMessage.textContent = error instanceof ApiError ? error.message : "Could not reach the server. Try again.";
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
    dialog.showModal();
  });
  wireForm(dialog, form, submit);
}

const authForm = get("auth-form");
wireForm(get("auth-dialog"), authForm, (data) => save(
  authRegistering ? API.register : API.login, "POST", data, authRegistering ? "Account created." : "Signed in.",
));
get("auth-mode").addEventListener("click", () => setAuthMode(!authRegistering));
get("profile-signin").addEventListener("click", requireAccount);
function closeSettings() {
  get("settings-menu").hidden = true;
  get("account").setAttribute("aria-expanded", "false");
}

get("account").addEventListener("click", () => {
  if (!requireAccount()) return;
  const menu = get("settings-menu");
  menu.hidden = !menu.hidden;
  get("account").setAttribute("aria-expanded", String(!menu.hidden));
  if (!menu.hidden) menu.querySelector("[role=menuitem]").focus();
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
get("sign-out").addEventListener("click", async () => {
  const button = get("sign-out");
  button.disabled = true;
  try {
    await save(API.logout, "POST", undefined, "Signed out.");
    get("account").focus();
  } catch {
    notify("Could not sign out. Try again.");
  } finally {
    button.disabled = false;
  }
});

setupDialog("profile", "edit-profile", (fields) => {
  Object.entries(state.profile).forEach(([key, value]) => { fields.namedItem(key).value = value; });
}, (data) => save(API.profile, "PUT", data, "Profile saved."));

setupDialog("score", "add-score", (fields) => {
  fields.date.value = dateKey();
  fields.date.max = dateKey();
}, (data) => save(API.scores, "POST",
  { ...data, holes: Number(data.holes), strokes: Number(data.strokes) }, "Score logged."));

const BOSTON = [42.3601, -71.0589];
const pinIcon = (selected) => L.divIcon({
  className: "course-pin" + (selected ? " selected" : ""), html: "<span></span>", iconSize: [28, 28], iconAnchor: [14, 28],
});
const courseMap = { map: null, layer: null, markers: new Map(), selected: null, loadedAt: null, located: false };

function setMapStatus(message) {
  get("map-status").textContent = message;
}

function selectCourse(name) {
  const { markers } = courseMap;
  markers.get(courseMap.selected)?.setIcon(pinIcon(false));
  courseMap.selected = name;
  markers.get(name)?.setIcon(pinIcon(true));
  get("post-form").elements.course.value = name;
  setMapStatus("Selected " + name + ".");
}

async function loadCourses() {
  const center = courseMap.map.getCenter();
  if (courseMap.loadedAt && courseMap.loadedAt.distanceTo(center) < 8000) return;
  courseMap.loadedAt = center;
  setMapStatus("Finding golf courses nearby…");
  try {
    const { courses } = await request(API.courses + "?lat=" + center.lat.toFixed(4) + "&lng=" + center.lng.toFixed(4));
    for (const course of courses) {
      if (courseMap.markers.has(course.name)) continue;
      const marker = L.marker([course.lat, course.lng], {
        icon: pinIcon(course.name === courseMap.selected), title: course.name, alt: course.name,
      }).bindTooltip(course.name, { direction: "top", offset: [0, -26] });
      marker.on("click", () => selectCourse(course.name));
      marker.addTo(courseMap.layer);
      courseMap.markers.set(course.name, marker);
    }
    setMapStatus(courses.length ? "Tap a pin to choose that course. Drag the map to see more."
      : "No golf courses found here. Drag the map or type the course name.");
  } catch (error) {
    courseMap.loadedAt = null;
    setMapStatus(error instanceof ApiError ? error.message : "Could not load nearby courses. Type the course name instead.");
  }
}

function openCourseMap() {
  if (!courseMap.map) {
    courseMap.map = L.map("course-map").setView(BOSTON, 11);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(courseMap.map);
    courseMap.layer = L.layerGroup().addTo(courseMap.map);
    courseMap.map.on("moveend", loadCourses);
  }
  courseMap.markers.get(courseMap.selected)?.setIcon(pinIcon(false));
  courseMap.selected = null;
  requestAnimationFrame(() => courseMap.map.invalidateSize());
  if (courseMap.located) {
    void loadCourses();
    return;
  }
  setMapStatus("Finding your location…");
  if (!navigator.geolocation) {
    void loadCourses();
    return;
  }
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    courseMap.located = true;
    const here = [coords.latitude, coords.longitude];
    L.circleMarker(here, { radius: 7, weight: 3, color: "#ffffff", fillColor: "#2f6fd6", fillOpacity: 1 })
      .bindTooltip("You are here").addTo(courseMap.map);
    courseMap.map.setView(here, 11);
    void loadCourses();
  }, () => {
    courseMap.located = true;
    void loadCourses().then(() => {
      if (!courseMap.markers.size) return;
      setMapStatus("Showing Boston. Allow location access to center the map on you.");
    });
  }, { timeout: 8000, maximumAge: 10 * 60 * 1000 });
}

const filters = ["hole-filter"];
get("tee-time").replaceChildren(...TEE_TIMES.map((time) => new Option(formatTime(time), time)));
setupDialog("post", "new-post", (fields) => {
  fields.date.min = dateKey();
  fields.date.value = dateKey();
  fields.time.value = "08:00";
  // Wait for showModal so the map can measure its size.
  setTimeout(openCourseMap);
}, async (data) => {
  await save(API.posts, "POST", {
    ...data, holes: Number(data.holes), spots: Number(data.spots),
  }, "Round posted.");
  for (const id of filters) get(id).value = "";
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
