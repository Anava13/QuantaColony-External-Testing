// The website demo: Colony Detection on two plates, with the Stats window's density plot under the plate.
//
//   Guided tutorial   the practice plate with the study's training guide, ending in the training check
//   Explore freely    a real plate, every setting and tool available, no guide
//
// Colony Detection's decisions run in Python (quantacolony/study/demo.py WebDemo, through ../app/bridge.js),
// the same engine the study runs. This file shows the screens, turns mouse gestures into the tool calls the
// desktop tools make (quantacolony/gui/tools.py), and redraws the density plot (density.js) after every
// change. It follows ../app/main.js, the study's page, without the study: no form, no scored plates, no
// review, nothing recorded or sent.

import { Engine } from "../app/bridge.js";
import { PlateView, isTyping } from "../app/canvas.js";
import { DensityView } from "./density.js";

const $ = id => document.getElementById(id);
const SETTLE_MS = 300;           // settings: detect once the control has been still this long
const ADVANCE_MS = 1200;         // a finished step stays this long, so its checkmarks are seen, then moves on
const EDGE_PX = 6;               // screen pixels around a drawn circle's edge that count as the edge
const PANELS = { ModifyGlobalParameters: "panel-settings", DeleteIndividualColonies: "panel-delete",
                 DeleteManyColonies: "panel-delete-region", AddIndividualColonies: "panel-add",
                 AddManyColonies: "panel-region" };
const CHIPS = { ModifyGlobalParameters: "Detect automatically · adjust settings on the left",
                DeleteIndividualColonies: "Delete colonies · click outlines to select them",
                DeleteManyColonies: "Delete a region · drag a box over outlines",
                AddIndividualColonies: "Add colonies · drag across a colony from edge to edge",
                AddManyColonies: "Detect in a region · drag a box over missed colonies" };
const EXPLORE_TIPS = [
  "Change any setting in Step 1: detection runs again, and the curve below follows.",
  "Delete outlines on things that are not colonies, and add colonies the detection missed (Step 2).",
  "The dashed curve is the distribution before your last change.",
  "Point at a tick under the curve to find that colony on the plate.",
];

const state = { engine: new Engine(), which: null, plate: null, view: null, guide: null, settleTimer: null,
                gesture: null, check: null, passed: false, sections: {} };

// ===== opening a plate ==================================================================
async function choose(which, reset = false) {
  if (!reset && which === state.which) return;
  if (state.which && !(await settleUnadded("mode"))) return;
  $("choose").classList.add("hidden");
  for (const b of ["btn-reset", "btn-undo", "btn-redo", "btn-finish"]) $(b).classList.remove("hidden");
  $("which").classList.remove("hidden");
  await busy(() => (reset ? state.engine.call("reset") : state.engine.call("open", which)));
  if (reset && which === "guided") { state.check = null; state.passed = false; state.zoomedTo = null; }
  if (state.which) state.sections[state.which] = openSections();       // each plate keeps its open sections
  if (reset) delete state.sections[which];
  state.which = which;
  state.lastMode = null;
  for (const b of $("which").children) b.classList.toggle("on", b.dataset.which === which);
  state.density.clear();
  state.plate = state.engine.call("plate");
  await state.plateView.setImage(state.engine.image(state.plate.width, state.plate.height));
  // The tutorial starts with every section closed (opening them is its first tasks); a real plate starts
  // with Step 1 open.
  const open = new Set(state.sections[which] || (which === "explore" ? ["grp-auto"] : []));
  for (const d of document.querySelectorAll("details.group, details.sec")) d.open = open.has(d.id);
  refresh();
}

async function busy(work) {
  $("busy").classList.remove("hidden");
  await new Promise(r => setTimeout(r, 20));          // let the page paint before Python runs
  try { return await work(); } finally { $("busy").classList.add("hidden"); }
}

function openSections() {
  return [...document.querySelectorAll("details[open]")].map(d => d.id);
}

// ===== everything shown ================================================================
function refresh() {
  const v = state.view = state.engine.call("view");
  const t = state.guide = state.engine.call("tutorial", openSections());
  const hide = !!t.hide_outlines;
  state.plateView.setView(hide ? { ...v, colonies: [], pending: [], candidates: [] } : v);
  state.plateView.ring = null;
  state.plateView.dots = !t.done && t.dots ? t.dots : [];
  state.plateView.dotsCapture = !t.done && !!t.dots_capture;
  state.plateView.arrow = !t.done && t.arrow ? t.arrow : [];
  state.plateView.draw();
  $("plate-label").textContent = state.which === "guided" ? "Practice plate" : "A real plate";
  for (const b of document.querySelectorAll(".mode")) b.classList.toggle("on", b.dataset.mode === v.mode);
  for (const [mode, panel] of Object.entries(PANELS)) $(panel).classList.toggle("hidden", mode !== v.mode);
  if (state.lastMode !== v.mode) {                               // the tool's group open, the other closed
    state.lastMode = v.mode;
    const auto = v.mode === "ModifyGlobalParameters";
    if (!hide && ($("grp-auto").open || $("grp-manual").open)) {
      $("grp-auto").open = auto;
      $("grp-manual").open = !auto;
    }
  }
  placeSettings(v.mode === "AddManyColonies");
  $("count").textContent = hide ? "–" : v.count;
  $("chip").textContent = hide ? "The practice plate" : CHIPS[v.mode];
  setControls(v.settings);
  $("ctl-contour").checked = v.contour;
  $("count-detail").textContent = hide ? "" : `${v.count - v.added} automatic · ${v.added} added`;
  $("status").textContent = hide ? "" : v.status;
  $("btn-add").disabled = !!t.block_add;                        // the Snap step: right-click first
  $("btn-undo").disabled = v.undo === 0;
  $("btn-redo").disabled = v.redo === 0;
  renderGuide();
  renderDensity(hide);
}

// While Detect in a region is on, the settings sit under it (they apply inside its box); otherwise under
// Step 1. Estimate settings works on the whole plate, so it stays out of the region's panel.
function placeSettings(inRegion) {
  const settings = $("panel-settings");
  const home = inRegion ? $("region-settings") : $("grp-auto");
  if (settings.parentElement !== home) home.appendChild(settings);
  if (inRegion) settings.classList.remove("hidden");
  $("btn-estimate").classList.toggle("hidden", inRegion);
  $("settings-moved").classList.toggle("hidden", !inRegion);
}

// ===== the Stats window ================================================================
function renderDensity(hide) {
  const empty = $("kde-empty");
  if (hide) {                                                  // the guide's first step shows the photo alone
    state.density.clear();
    $("kde-summary").textContent = "";
    empty.textContent = "The distribution of colony sizes appears here once colonies are detected.";
    empty.classList.remove("hidden");
    return;
  }
  const d = state.engine.call("density");
  const kinds = Object.fromEntries(state.view.colonies.map(c => [c.id, c.kind]));
  state.density.update(d, kinds, state.view.selected);
  $("kde-summary").textContent = d.n
    ? `${d.n} colonies · median radius ${fmtNum(d.median)} ${d.unit}`
      + (d.bandwidth ? ` · bandwidth ${fmtNum(d.bandwidth)} ${d.unit}` : "") : "";
  const few = d.n < 3;
  empty.textContent = few ? "A density curve needs at least 3 colonies." : "";
  empty.classList.toggle("hidden", !few);
}

function fmtNum(v) { return v >= 100 ? Math.round(v).toString() : Number(v).toFixed(1); }

// A tick under the curve rings its colony on the plate.
function ringColony(id) {
  const c = id === null ? null : state.view.colonies.find(k => k.id === id);
  state.plateView.setRing(c ? [c.x, c.y, Math.max(c.r * 1.6, c.r + 6)] : null);
}

// ===== settings controls ===============================================================
function setControls(s) {
  for (const input of document.querySelectorAll("#panel-settings [data-field]")) {
    if (document.activeElement === input && input.type === "number") continue;
    const value = s[input.dataset.field];
    if (input.type === "checkbox") input.checked = !!value;
    else input.value = value;
    const out = input.parentElement.querySelector("output");
    if (out) out.textContent = Number(value).toFixed(input.dataset.field === "sense" ? 3 : 2);
  }
  for (const b of $("ctl-shape").children) b.classList.toggle("on", b.dataset.v === s.shape);
  for (const b of $("ctl-color").children) b.classList.toggle("on", b.dataset.v === s.color);
  $("split-rows").classList.toggle("hidden", !s.split);
  $("circular-only").classList.toggle("hidden", s.shape !== "Circular");     // Largest object: Circular only
}

function readControls() {
  const s = { ...state.view.settings };
  for (const input of document.querySelectorAll("#panel-settings [data-field]")) {
    s[input.dataset.field] = input.type === "checkbox" ? input.checked : Number(input.value);
  }
  return s;
}

function settingChanged(field, settle = true, trigger = "settings", override = {}) {
  state.engine.call("setting_changing", field);
  const input = document.querySelector(`[data-field="${field}"]`);
  const out = input?.parentElement.querySelector("output");
  if (out && input) out.textContent = Number(input.value).toFixed(field === "sense" ? 3 : 2);
  clearTimeout(state.settleTimer);
  const apply = () => busy(() => {
    const result = state.engine.call("apply_settings", { ...readControls(), ...override }, trigger);
    refresh();
    if (!result.ok) $("status").textContent = result.error;
  });
  if (settle) state.settleTimer = setTimeout(apply, SETTLE_MS); else apply();
}

function wireControls() {
  for (const input of document.querySelectorAll("#panel-settings [data-field]")) {
    input.addEventListener("input", () => settingChanged(input.dataset.field, input.type !== "checkbox"));
  }
  for (const b of $("ctl-shape").children) b.onclick = () => settingChanged("detection_type", false, "shape", { shape: b.dataset.v });
  for (const b of $("ctl-color").children) b.onclick = () => settingChanged("level", false, "settings", { color: b.dataset.v });
  $("btn-estimate").onclick = () => busy(() => { state.engine.call("estimate"); refresh(); });
  for (const b of document.querySelectorAll(".mode")) b.onclick = () => setMode(b.dataset.mode);
  $("btn-delete").onclick = $("btn-delete-region").onclick = () => act("delete_selected");
  $("btn-add").onclick = () => busy(() => act("add_pending"));
  $("btn-add-region").onclick = () => act("add_pending");
  for (const b of document.querySelectorAll(".btn-clear")) b.onclick = () => act("clear");
  $("ctl-contour").onchange = e => busy(() => act("set_contour", e.target.checked));
  $("btn-undo").onclick = () => act("undo");
  $("btn-redo").onclick = () => act("redo");
  $("btn-finish").onclick = finishPlate;
  $("btn-reset").onclick = () => {
    const what = state.which === "guided" ? "Start the tutorial over from step 1?" : "Start this plate over from its first detection?";
    if (confirm(what)) choose(state.which, true);
  };
  for (const b of [...$("which").children, ...document.querySelectorAll(".choice")]) b.onclick = () => choose(b.dataset.which);
  $("btn-zoom-in").onclick = () => state.plateView.zoomBy(1.4);
  $("btn-zoom-out").onclick = () => state.plateView.zoomBy(1 / 1.4);
  $("btn-fit").onclick = () => state.plateView.fit();
  for (const d of document.querySelectorAll("details")) d.addEventListener("toggle", () => {
    if (d.open && d.classList.contains("group")) {              // Step 1 and Step 2: one open at a time
      for (const other of document.querySelectorAll("details.group[open]")) if (other !== d) other.open = false;
    }
    if (d.open && d.classList.contains("sec")) {                // one settings section open at a time
      for (const other of document.querySelectorAll("details.sec[open]")) if (other !== d) other.open = false;
    }
    if (state.plate) refresh();
  });
}

function act(name, ...args) { state.engine.call(name, ...args); refresh(); }

async function setMode(mode) {
  if (mode === state.view.mode) return;
  if (await settleUnadded("mode")) act("set_mode", mode);
}

// Drawn circles and region outlines count only once added. Before Finish image or a tool change drops
// them, ask: add them, discard them, or go back. Resolves true when the action can go ahead.
async function settleUnadded(before) {
  const u = state.engine.call("unadded");
  const n = u.drawn + u.region;
  if (!n) return true;
  const what = u.drawn ? (u.drawn === 1 ? "1 drawn circle" : `${u.drawn} drawn circles`)
                       : (u.region === 1 ? "1 outline found in the region" : `${u.region} outlines found in the region`);
  $("unadded-text").textContent = `${what[0].toUpperCase() + what.slice(1)} ${n === 1 ? "is" : "are"} not added to the `
    + `colonies yet, so ${n === 1 ? "it does" : "they do"} not count. Add ${n === 1 ? "it" : "them"} to the accepted `
    + `detections before you ${before === "finish" ? "finish this plate" : "change tools"}?`;
  const dialog = $("unadded");
  const choice = await new Promise(resolve => {
    for (const b of dialog.querySelectorAll("button")) b.onclick = () => { dialog.close(); resolve(b.value); };
    dialog.oncancel = () => resolve("back");
    dialog.showModal();
  });
  if (choice === "back") return false;
  await busy(() => act("resolve_unadded", choice, before));
  return true;
}

// ===== tools (quantacolony/gui/tools.py) ================================================
const tools = {
  press(x, y, button) {
    const mode = state.view.mode;
    if (mode === "DeleteIndividualColonies" && button === "left") { act("delete_click", x, y); return; }
    if (mode === "DeleteManyColonies" || mode === "AddManyColonies") {
      state.gesture = { kind: "box", x0: x, y0: y };
      return;
    }
    if (mode === "AddIndividualColonies") {
      const tolerance = state.plateView.screenToImage(EDGE_PX);
      const [index, part] = state.engine.call("hit_circle", x, y, tolerance);
      if (button === "right") { if (index >= 0) act("remove_circle", index, "right"); return; }
      if (index >= 0) {
        const c = state.view.pending[index];
        state.gesture = { kind: part === "edge" ? "resize" : "move", index, x0: x, y0: y, cx: c.x, cy: c.y, r: c.r };
      } else {
        state.gesture = { kind: "draw", index: state.engine.call("add_circle", x, y, 0.5), x0: x, y0: y };
      }
      refresh();
    }
  },
  move(x, y, pressed) {
    const g = state.gesture;
    if (!pressed || !g) return;
    if (g.kind === "box") {
      state.plateView.drag = { x0: g.x0, y0: g.y0, x1: x, y1: y,
                               color: state.view.mode === "DeleteManyColonies" ? "#FF6B5E" : "#7BF501" };   // delete red, add green
      state.plateView.draw();
      return;
    }
    const [cx, cy, r] = circleGeometry(g, x, y);
    state.engine.call("update_circle", g.index, cx, cy, r, false);
    state.view = state.engine.call("view");
    state.plateView.setView(state.view);
  },
  release(x, y, button) {
    const g = state.gesture;
    state.gesture = null;
    if (!g || button !== "left") return;
    if (g.kind === "box") {
      state.plateView.drag = null;
      if (Math.abs(x - g.x0) < 1 || Math.abs(y - g.y0) < 1) { state.plateView.draw(); return; }
      if (state.view.mode === "DeleteManyColonies") act("select_rect", g.x0, g.y0, x, y);
      else busy(() => act("start_region", g.x0, g.y0, x, y));
      return;
    }
    const moved = Math.hypot(x - g.x0, y - g.y0);
    if (g.kind === "draw" && moved < state.plateView.screenToImage(2)) { act("remove_circle", g.index, "click"); return; }
    const [cx, cy, r] = circleGeometry(g, x, y);
    busy(() => act("update_circle", g.index, cx, cy, r, true));
  },
};

function circleGeometry(g, x, y) {
  if (g.kind === "draw") return [(g.x0 + x) / 2, (g.y0 + y) / 2, Math.max(Math.hypot(x - g.x0, y - g.y0) / 2, 0.5)];
  if (g.kind === "move") return [g.cx + x - g.x0, g.cy + y - g.y0, g.r];
  return [g.cx, g.cy, Math.max(Math.hypot(x - g.cx, y - g.cy), 0.5)];
}

function wireKeys() {
  window.addEventListener("keydown", e => {
    if (!state.view || !$("choose").classList.contains("hidden") || isTyping(e)) return;
    const mode = state.view.mode;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); act(e.shiftKey ? "redo" : "undo"); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); act("redo"); return; }
    if (e.key >= "1" && e.key <= "5" && !e.ctrlKey && !e.metaKey) { setMode(Object.keys(PANELS)[Number(e.key) - 1]); return; }
    if (e.key === "Escape") { act("clear"); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && mode.startsWith("Delete")) { e.preventDefault(); act("delete_selected"); return; }
    if (e.key === "Enter" && mode.startsWith("Add")) {
      e.preventDefault();
      if (!(mode === "AddIndividualColonies" && state.guide && state.guide.block_add)) busy(() => act("add_pending"));
    }
  });
}

// ===== the guide (study/guide.py STEPS) ================================================
function renderGuide() {
  const t = state.guide;
  const guide = $("guide");
  if (t.explore) { point(""); renderExplore(guide); return; }
  if (t.done) { point(""); renderPassed(guide); return; }
  const keepOpen = state.contextOpen === t.key;               // the context toggle stays as the visitor left it
  guide.innerHTML = `<div class="step"></div><h2></h2><ul class="checks"></ul><div class="buttons"></div>` +
    `<details class="context"><summary>More context</summary><p class="text"></p></details>`;
  guide.querySelector(".step").textContent = `Guided tutorial · step ${t.number} of ${t.total}`;
  guide.querySelector("h2").textContent = t.title;
  guide.querySelector(".text").textContent = t.text;
  const context = guide.querySelector("details.context");
  context.open = keepOpen;
  context.addEventListener("toggle", e => { e.stopPropagation(); state.contextOpen = context.open ? t.key : null; });
  const list = guide.querySelector("ul");
  const first = t.bullets.findIndex(b => !b.done);
  t.bullets.forEach((b, i) => {
    const li = document.createElement("li");
    li.className = b.info ? "info" : (b.done ? "done" : i === first ? "next" : "") + (b.restore ? " restore" : "");
    li.innerHTML = b.info ? `<span class="dot">•</span><span></span>` : `<span class="box">${b.done ? "✓" : ""}</span><span></span>`;
    li.lastChild.textContent = b.text;
    list.appendChild(li);
  });
  const buttons = guide.querySelector(".buttons");
  // A step with tasks moves on by itself once every task is checked; a step without tasks has Next.
  const tracked = t.bullets.some(b => !b.info);
  if (!tracked) {
    const next = document.createElement("button");
    next.textContent = "Next";
    next.className = "primary";
    next.onclick = () => act("pass_step", openSections());
    buttons.appendChild(next);
  }
  if (tracked && t.met && t.key !== "finish") {
    const note = document.createElement("span");
    note.className = "moving-on";
    note.textContent = "Done. Moving on…";
    buttons.appendChild(note);
    if (state.advancing !== t.key) {
      state.advancing = t.key;
      setTimeout(() => {
        state.advancing = null;
        if (state.which === "guided" && state.guide && state.guide.key === t.key) act("pass_step", openSections());
      }, ADVANCE_MS);
    }
  }
  point(t.anchor);
  if (t.ring && t.ring.length && state.zoomedTo !== t.key) {   // bring the step's part of the plate into view once
    state.zoomedTo = t.key;
    const view = state.plateView, side = Math.min(view.canvas.clientWidth, view.canvas.clientHeight) || 600;
    view.centerOn(t.ring[0], t.ring[1], Math.min(4 * view.fitScale, side / (3 * t.ring[2])));
  }
  if (t.key === "finish" && state.check && !state.check.passed) renderCheck(guide);
}

function renderExplore(guide) {
  guide.innerHTML = `<div class="step">Explore freely</div><h2>A real plate</h2>
    <p>A photo of yeast colonies from a real experiment. Measure it however you like: every colony should end up
      with one outline on its outer edge, and nothing else outlined.</p><ul class="tips"></ul>`;
  for (const text of EXPLORE_TIPS) {
    const li = document.createElement("li");
    li.textContent = text;
    guide.querySelector("ul").appendChild(li);
  }
}

function renderPassed(guide) {
  const c = state.check;
  guide.innerHTML = `<div class="step">Guided tutorial</div><h2>Tutorial complete</h2><p class="passed"></p>
    <p>You measured the practice plate as closely as new QuantaColony users must before they measure real
      plates. Try the same tools on a real plate next.</p><div class="buttons"><button class="primary">Explore a real plate</button></div>`;
  guide.querySelector(".passed").textContent = c
    ? `Training check passed: ${c.found} of ${c.required} colonies found, ${c.correct} of ${c.outlines} outlines correct.` : "";
  guide.querySelector("button").onclick = () => choose("explore");
}

// The training check's result under the finish step: the two shares against the cutoffs, and a button that
// steps through a few places to look again (the view moves there; nothing is drawn on the plate).
function renderCheck(guide) {
  const c = state.check;
  const pct = v => `${Math.round(100 * v)}%`;
  const box = document.createElement("div");
  box.className = "check";
  box.innerHTML = `<h3></h3><ul class="shares"><li></li><li></li></ul>
    <p class="small">Here are a few places to look again; the rest of the plate is up to you. Correct it, then press
    Finish image again.</p><button class="next-problem"></button>`;
  box.querySelector("h3").textContent = `Not passed yet (check ${c.attempt})`;
  const [a, b] = box.querySelectorAll(".shares li");
  a.textContent = `Colonies found: ${pct(c.found_share)}; needed ${pct(c.found_min)}`;
  b.textContent = `Outlines correct: ${pct(c.correct_share)}; needed ${pct(c.correct_min)}`;
  a.className = c.found_share >= c.found_min ? "ok" : "short";
  b.className = c.correct_share >= c.correct_min ? "ok" : "short";
  const next = box.querySelector(".next-problem");
  const problems = c.problems || [];
  next.textContent = problems.length ? `Show a place to look again (1 of ${problems.length})` : "No places to show";
  next.disabled = !problems.length;
  next.onclick = () => {
    const k = state.problem = ((state.problem ?? -1) + 1) % problems.length;
    const [x, y, r, label] = problems[k];
    const view = state.plateView;
    view.centerOn(x, y, Math.max(3 * view.fitScale, Math.min(8 * view.fitScale, 60 / Math.max(r, 3))));
    next.textContent = `Show a place to look again (${(k + 1) % problems.length + 1} of ${problems.length})`;
    $("status").textContent = `Place ${k + 1} of ${problems.length}, at the center of the view: ${label}.`;
  };
  guide.appendChild(box);
}

// The control the next unchecked task uses stays outlined; inside a collapsed group or section, the
// outermost collapsed one's title is outlined, so the visitor opens it first.
function point(anchor) {
  const target = anchorElement(anchor);
  if (state.pointed === target) return;
  if (state.pointed) state.pointed.classList.remove("spot");
  state.pointed = target;
  if (target) {
    target.classList.add("spot");
    target.scrollIntoView({ block: "nearest" });
  }
}

function anchorElement(anchor) {
  if (!anchor || anchor === "plate") return null;
  let el = $(anchor);
  if (!el) return null;
  if (el.tagName === "DETAILS") el = el.querySelector("summary");
  let closed = null;
  for (let d = el.parentElement; d; d = d.parentElement) {
    if (d.tagName === "DETAILS" && !d.open) closed = d;
  }
  return closed ? closed.querySelector("summary") : el;
}

// ===== Finish image =====================================================================
async function finishPlate() {
  if (!(await settleUnadded("finish"))) return;
  const result = await busy(() => state.engine.call("finish_image"));
  if (state.which === "guided") {
    if (result.training) { state.check = result.training; state.problem = -1; }
    refresh();
    return;
  }
  $("explore-finish-text").textContent = `This plate has ${result.count} colonies. In QuantaColony, Finish image `
    + "saves them to your project and opens the next photo, and the Stats module plots every plate together. "
    + "This demo saves nothing, so you can keep changing this plate.";
  $("explore-finish").showModal();
}

// ===== start ============================================================================
function progress(fraction, text) {
  $("loading-bar").style.width = `${Math.round(fraction * 100)}%`;
  $("loading-text").textContent = fraction < 1 ? text : "Choose how to start.";
}

async function main() {
  state.plateView = new PlateView($("plate"), tools);
  state.density = new DensityView($("kde"), ringColony);
  wireControls();
  wireKeys();
  try {
    await state.engine.load(progress);
    for (const b of document.querySelectorAll(".choice")) b.disabled = false;
    $("loading-bar").parentElement.classList.add("hidden");
  } catch (error) {
    $("loading-text").textContent = "The demo could not load in this browser: " + error.message;
  }
}

main();
window.__demo = state;            // for automated checks
