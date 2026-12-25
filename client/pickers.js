// Styled replacements for the browser's own dropdowns and date pickers. The original
// <select> and <input type="date"> stay in the form (hidden) and keep holding the value,
// so form data, validation and existing "change" listeners work unchanged.

import { dateKey } from "./shared/contracts.js";
import { locale, t } from "./i18n.js";

const syncers = new WeakMap();
let openPanel = null;
let panelId = 0;

const formatDate = (value) => value ? new Intl.DateTimeFormat(locale(), {
  weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
}).format(new Date(value + "T12:00:00Z")) : t("Choose a date");
// Narrow weekday names, Sunday first: "Su Mo …" in English, "日 一 …" in Chinese.
const weekdays = () => Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale(), {
  weekday: locale() === "en-US" ? "short" : "narrow", timeZone: "UTC",
}).format(new Date(Date.UTC(2023, 0, 1 + i))).slice(0, 2));
const pad = (n) => String(n).padStart(2, "0");
const isoDay = (year, month, day) => year + "-" + pad(month + 1) + "-" + pad(day);

function closePanel(returnFocus = false) {
  if (!openPanel) return;
  const { panel, trigger } = openPanel;
  panel.hidden = true;
  trigger.setAttribute("aria-expanded", "false");
  openPanel = null;
  if (returnFocus) trigger.focus();
}

function place(panel, trigger) {
  const box = trigger.getBoundingClientRect();
  panel.style.minWidth = box.width + "px";
  panel.hidden = false;
  const height = panel.offsetHeight;
  const below = window.innerHeight - box.bottom;
  const top = below < height + 12 && box.top > below ? box.top - height - 6 : box.bottom + 6;
  panel.style.top = Math.max(8, top) + "px";
  panel.style.left = Math.min(box.left, window.innerWidth - panel.offsetWidth - 8) + "px";
}

function makeShell(field, className) {
  field.classList.add("native-hidden");
  field.tabIndex = -1;
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "picker-trigger " + className;
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const text = document.createElement("span");
  text.className = "picker-value";
  trigger.append(text);
  field.after(trigger);
  const panel = document.createElement("div");
  panel.className = "picker-panel";
  panel.id = "picker-" + (++panelId);
  panel.hidden = true;
  trigger.setAttribute("aria-controls", panel.id);
  // Inside a modal dialog the panel must live in the dialog to appear above it.
  (field.closest("dialog") ?? document.body).append(panel);
  return { trigger, text, panel };
}

function commit(field, value) {
  if (field.value === value) return;
  field.value = value;
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

export function enhanceSelect(select) {
  const { trigger, text, panel } = makeShell(select, "select-trigger");
  panel.setAttribute("role", "listbox");
  let active = 0;

  const items = () => [...panel.children];
  const sync = () => {
    text.textContent = select.selectedOptions[0]?.text ?? "";
  };
  const highlight = (index) => {
    const list = items();
    active = Math.max(0, Math.min(index, list.length - 1));
    list.forEach((item, i) => item.classList.toggle("active", i === active));
    list[active]?.scrollIntoView({ block: "nearest" });
    if (list[active]) panel.setAttribute("aria-activedescendant", list[active].id);
  };
  const choose = (index) => {
    const option = select.options[index];
    if (option) commit(select, option.value);
    sync();
    closePanel(true);
  };
  const open = () => {
    closePanel();
    panel.replaceChildren(...[...select.options].map((option, i) => {
      const item = document.createElement("div");
      item.className = "picker-option";
      item.id = panel.id + "-" + i;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.selected));
      item.textContent = option.text;
      item.addEventListener("pointerdown", (event) => event.preventDefault());
      item.addEventListener("click", () => choose(i));
      item.addEventListener("pointermove", () => highlight(i));
      return item;
    }));
    openPanel = { panel, trigger };
    trigger.setAttribute("aria-expanded", "true");
    place(panel, trigger);
    highlight(Math.max(0, select.selectedIndex));
    items()[active]?.scrollIntoView({ block: "center" });
  };

  trigger.addEventListener("click", () => openPanel?.panel === panel ? closePanel() : open());
  trigger.addEventListener("keydown", (event) => {
    const isOpen = openPanel?.panel === panel;
    if (!isOpen && ["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      open();
    } else if (isOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      highlight(active + (event.key === "ArrowDown" ? 1 : -1));
    } else if (isOpen && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      highlight(event.key === "Home" ? 0 : items().length - 1);
    } else if (isOpen && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      choose(active);
    } else if (isOpen && event.key.length === 1) {
      const start = items().findIndex((item, i) => i > active && item.textContent.toLowerCase().startsWith(event.key.toLowerCase()));
      const index = start >= 0 ? start : items().findIndex((item) => item.textContent.toLowerCase().startsWith(event.key.toLowerCase()));
      if (index >= 0) highlight(index);
    }
  });
  syncers.set(select, sync);
  sync();
}

export function enhanceDate(input) {
  const { trigger, text, panel } = makeShell(input, "date-trigger");
  trigger.setAttribute("aria-haspopup", "dialog");
  panel.classList.add("calendar");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", t("Choose a date"));
  let view = null;
  let focusDay = null;

  const sync = () => {
    text.textContent = formatDate(input.value);
    panel.setAttribute("aria-label", t("Choose a date"));
  };
  const allowed = (value) => (!input.min || value >= input.min) && (!input.max || value <= input.max);

  function render() {
    const { year, month } = view;
    const heading = document.createElement("div");
    heading.className = "calendar-head";
    const title = document.createElement("strong");
    title.textContent = new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(Date.UTC(year, month, 1)));
    const nav = (label, step, symbol) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calendar-nav";
      button.setAttribute("aria-label", label);
      button.textContent = symbol;
      const target = new Date(Date.UTC(year, month + step, 1));
      const firstOfTarget = isoDay(target.getUTCFullYear(), target.getUTCMonth(), 1);
      const lastOfTarget = isoDay(target.getUTCFullYear(), target.getUTCMonth(),
        new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate());
      button.disabled = (input.min && lastOfTarget < input.min) || (input.max && firstOfTarget > input.max);
      button.addEventListener("click", () => {
        view = { year: target.getUTCFullYear(), month: target.getUTCMonth() };
        focusDay = null;
        render();
      });
      return button;
    };
    heading.append(nav(t("Previous month"), -1, "‹"), title, nav(t("Next month"), 1, "›"));

    const grid = document.createElement("div");
    grid.className = "calendar-grid";
    grid.setAttribute("role", "grid");
    for (const day of weekdays()) {
      const cell = document.createElement("span");
      cell.className = "calendar-weekday";
      cell.textContent = day;
      grid.append(cell);
    }
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    for (let i = 0; i < first; i++) grid.append(document.createElement("span"));
    const today = dateKey();
    let focusTarget = null;
    for (let day = 1; day <= days; day++) {
      const value = isoDay(year, month, day);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calendar-day";
      button.textContent = day;
      button.dataset.value = value;
      button.disabled = !allowed(value);
      button.tabIndex = -1;
      if (value === input.value) button.classList.add("selected");
      if (value === today) button.classList.add("today");
      button.setAttribute("aria-label", formatDate(value));
      button.setAttribute("aria-pressed", String(value === input.value));
      button.addEventListener("click", () => {
        commit(input, value);
        sync();
        closePanel(true);
      });
      if (value === (focusDay ?? input.value)) focusTarget = button;
      grid.append(button);
    }
    focusTarget ??= grid.querySelector(".calendar-day:not(:disabled)");
    if (focusTarget) focusTarget.tabIndex = 0;

    const footer = document.createElement("div");
    footer.className = "calendar-foot";
    if (today && allowed(today)) {
      const todayButton = document.createElement("button");
      todayButton.type = "button";
      todayButton.className = "text-button";
      todayButton.textContent = t("Today");
      todayButton.addEventListener("click", () => {
        commit(input, today);
        sync();
        closePanel(true);
      });
      footer.append(todayButton);
    }
    panel.replaceChildren(heading, grid, footer);
    return focusTarget;
  }

  function moveFocus(from, days) {
    const date = new Date(from + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + days);
    const value = date.toISOString().slice(0, 10);
    if (!allowed(value)) return;
    focusDay = value;
    view = { year: date.getUTCFullYear(), month: date.getUTCMonth() };
    render()?.focus({ preventScroll: true });
  }

  panel.addEventListener("keydown", (event) => {
    const day = event.target.closest?.(".calendar-day");
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (day && steps[event.key]) {
      event.preventDefault();
      moveFocus(day.dataset.value, steps[event.key]);
    }
  });

  const open = () => {
    closePanel();
    const start = input.value || dateKey();
    view = { year: Number(start.slice(0, 4)), month: Number(start.slice(5, 7)) - 1 };
    focusDay = null;
    openPanel = { panel, trigger };
    trigger.setAttribute("aria-expanded", "true");
    const target = render();
    place(panel, trigger);
    target?.focus({ preventScroll: true });
  };
  trigger.addEventListener("click", () => openPanel?.panel === panel ? closePanel() : open());
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      open();
    }
  });
  syncers.set(input, sync);
  sync();
}

// Call after changing a field's value from code (form reset, filling a form).
export function syncPickers(root = document) {
  for (const field of root.querySelectorAll("select, input[type=date]")) syncers.get(field)?.();
}

document.addEventListener("pointerdown", (event) => {
  if (openPanel && !openPanel.panel.contains(event.target) && !openPanel.trigger.contains(event.target)) closePanel();
});
document.addEventListener("keydown", (event) => {
  if (!openPanel) return;
  if (event.key === "Escape") {
    // Keep Escape from also closing the surrounding dialog.
    event.preventDefault();
    event.stopPropagation();
    closePanel(true);
  } else if (event.key === "Tab" && !openPanel.panel.contains(document.activeElement)) {
    closePanel();
  }
}, true);
document.addEventListener("focusout", () => {
  setTimeout(() => {
    if (!openPanel) return;
    const focus = document.activeElement;
    if (!openPanel.panel.contains(focus) && !openPanel.trigger.contains(focus)) closePanel();
  });
});
window.addEventListener("resize", () => closePanel());
// Follow the field when the page or dialog scrolls; close if it scrolls out of view.
document.addEventListener("scroll", (event) => {
  if (!openPanel || openPanel.panel.contains(event.target)) return;
  const box = openPanel.trigger.getBoundingClientRect();
  if (box.bottom < 0 || box.top > window.innerHeight) closePanel();
  else place(openPanel.panel, openPanel.trigger);
}, true);
