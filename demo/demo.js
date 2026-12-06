// The website demo: Colony Detection on one real plate, with the Stats window's density plot under it.
//
//   Guided tutorial   the plate from poorly tuned settings, with the guided tutorial (study/demo_guide.py)
//   Explore freely    the same plate from the program's own estimate, every setting and tool available
//
// Colony Detection's decisions run in Python (quantacolony/study/demo.py WebDemo, through ../app/bridge.js),
// the same engine the study runs. Python takes a few seconds to load, so the page opens on a snapshot of
// the plate's first state (snapshot.json and plate.jpg, written by tools/study/export_web.py from the same
// engine): the plate, its outlines, the guide and the density plot show at once. Anything that needs
// detection waits for Python with a "Starting the detection engine" note, then runs.
//
// This file shows the screens, turns mouse gestures into the tool calls the desktop tools make
// (quantacolony/gui/tools.py), and redraws the density plot (density.js) whenever the accepted colonies
// change. It follows ../app/main.js, the study's page, without the study: nothing is recorded or sent.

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
  "The curve shows the accepted colonies only; it changes when colonies are added or deleted.",
  "The dashed curve is the distribution before the last change.",
  "Point at a tick under the curve to find that colony on the plate.",
];

const state = { engine: new Engine(), live: false, loaded: 0, snap: null, which: null, plate: null, view: null,
                guide: null, settleTimer: null, gesture: null, sections: {} };

// ===== the engine, or the snapshot until it has loaded ===================================
// Before Python is ready, what the page reads comes from the snapshot; anything that changes the plate
// waits in whenLive.
function call(name, ...args) {
  if (state.live) return state.engine.call(name, ...args);
  const s = state.snap[state.which || "explore"];
  const read = { view: s.view, tutorial: s.tutorial, density: s.density, plate: s.plate,
                 unadded: { drawn: 0, region: 0 } };
  if (name in read) return read[name];
  throw new Error(`${name} needs the detection engine`);
}

async function whenLive(work) {
  if (!state.live) {
    while (!state.liveReady) await new Promise(r => setTimeout(r, 50));   // the snapshot is still arriving
    state.waiting = (state.waiting || 0) + 1;
    showStarting();
    try { await state.liveReady; } finally { state.waiting -= 1; showStarting(); }
  }
  return work();
}

// Until Python is ready, a spinning circle on the plate says the engine is starting, and the cursor over
// the plate shows it is busy; it pulses when something waits for it.
function showStarting() {
  const pill = $("starting");
  pill.classList.toggle("hidden", state.live);
  pill.classList.toggle("waiting", !state.live && state.waiting > 0);
  $("stage").classList.toggle("loading", !state.live);
  if (!state.live) $("starting-text").textContent = `Starting the detection engine… ${Math.round(100 * state.loaded)}%`;
}

async function busy(work) {
  $("busy").classList.remove("hidden");
  await new Promise(r => setTimeout(r, 20));          // let the page paint before Python runs
  try { return await work(); } finally { $("busy").classList.add("hidden"); }
}

function act(name, ...args) {
  if (!state.live) { whenLive(() => act(name, ...args)); return; }
  call(name, ...args);
  refresh();
}

// ===== opening the plate ================================================================
async function choose(which, reset = false) {
  if (!reset && which === state.which) return;
  if (state.which && !(await settleUnadded("mode"))) return;
  $("choose").classList.add("hidden");
  document.body.classList.add("started");
  if (reset) {
    await whenLive(() => busy(() => call("reset")));
    if (which === "guided") state.zoomedTo = null;
  } else if (state.live) {
    await busy(() => call("open", which));
  }
  if (state.which) state.sections[state.which] = openSections();       // each way keeps its open sections
  if (reset) delete state.sections[which];
  state.which = which;
  state.lastMode = null;
  for (const b of $("which").children) b.classList.toggle("on", b.dataset.which === which);
  state.density.clear();
  state.plateView.fit();                                       // each way opens on the whole plate
  // The tutorial starts with every section closed (opening them is its first tasks); explore starts with
  // Step 1 open.
  const open = new Set(state.sections[which] || (which === "explore" ? ["grp-auto"] : []));
  state.quiet = true;
  for (const d of document.querySelectorAll("details.group, details.sec")) d.open = open.has(d.id);
  await new Promise(r => setTimeout(r, 0));          // the toggle events fire before refresh reads the sections
  state.quiet = false;
  refresh();
}

function openSections() {
  return [...document.querySelectorAll("details[open]")].map(d => d.id);
}

// ===== everything shown ================================================================
function refresh() {
  const v = state.view = call("view");
  const t = state.guide = call("tutorial", openSections());
  const hide = !!t.hide_outlines;
  state.plateView.setView(hide ? { ...v, colonies: [], pending: [], candidates: [] } : v);
  state.plateView.ring = null;
  state.plateView.dots = !t.done && t.dots ? t.dots : [];
  state.plateView.dotsCapture = !t.done && !!t.dots_capture;
  state.plateView.arrow = !t.done && t.arrow ? t.arrow : [];
  state.plateView.draw();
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
  $("chip").textContent = hide ? "A plate of yeast colonies" : CHIPS[v.mode];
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
// The curve follows the accepted colonies: it changes when detection runs, or when colonies are added or
// deleted. Drawn circles and region outlines not added yet are left out (WebDemo.density).
function renderDensity(hide) {
  const empty = $("kde-empty");
  if (hide) {                                                  // the guide's first step shows the photo alone
    state.density.clear();
    $("kde-summary").textContent = "";
    empty.textContent = "The size distribution of the accepted colonies appears here once colonies are detected.";
    empty.classList.remove("hidden");
    return;
  }
  const d = call("density");
  const kinds = Object.fromEntries(state.view.colonies.map(c => [c.id, c.kind]));
  state.density.update(d, kinds, state.view.selected);
  $("kde-summary").textContent = d.n
    ? `${d.n} accepted colonies · median radius ${fmtNum(d.median)} ${d.unit}`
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
  const input = document.querySelector(`[data-field="${field}"]`);
  const out = input?.parentElement.querySelector("output");
  if (out && input) out.textContent = Number(input.value).toFixed(field === "sense" ? 3 : 2);
  clearTimeout(state.settleTimer);
  const apply = () => whenLive(() => busy(() => {
    call("setting_changing", field);
    const result = call("apply_settings", { ...readControls(), ...override }, trigger);
    refresh();
    if (!result.ok) $("status").textContent = result.error;
  }));
  if (settle) state.settleTimer = setTimeout(apply, SETTLE_MS); else apply();
}

function wireControls() {
  for (const input of document.querySelectorAll("#panel-settings [data-field]")) {
    input.addEventListener("input", () => settingChanged(input.dataset.field, input.type !== "checkbox"));
  }
  for (const b of $("ctl-shape").children) b.onclick = () => settingChanged("detection_type", false, "shape", { shape: b.dataset.v });
  for (const b of $("ctl-color").children) b.onclick = () => settingChanged("level", false, "settings", { color: b.dataset.v });
  $("btn-estimate").onclick = () => whenLive(() => busy(() => { call("estimate"); refresh(); }));
  for (const b of document.querySelectorAll(".mode")) b.onclick = () => setMode(b.dataset.mode);
  $("btn-delete").onclick = $("btn-delete-region").onclick = () => act("delete_selected");
  $("btn-add").onclick = () => whenLive(() => busy(() => act("add_pending")));
  $("btn-add-region").onclick = () => act("add_pending");
  for (const b of document.querySelectorAll(".btn-clear")) b.onclick = () => act("clear");
  $("ctl-contour").onchange = e => whenLive(() => busy(() => act("set_contour", e.target.checked)));
  $("btn-undo").onclick = () => act("undo");
  $("btn-redo").onclick = () => act("redo");
  $("btn-finish").onclick = () => whenLive(finishPlate);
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
    if (state.which && !state.quiet) refresh();
  });
}

async function setMode(mode) {
  if (mode === state.view.mode) return;
  await whenLive(async () => { if (await settleUnadded("mode")) act("set_mode", mode); });
}

// Drawn circles and region outlines count only once added. Before Finish image or a tool change drops
// them, ask: add them, discard them, or go back. Resolves true when the action can go ahead.
async function settleUnadded(before) {
  const u = call("unadded");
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
// A gesture on the plate before Python is ready is not kept (it cannot be replayed sensibly); the note
// says the engine is starting.
const tools = {
  press(x, y, button) {
    if (!state.live) { whenLive(() => {}); return; }
    const mode = state.view.mode;
    if (mode === "DeleteIndividualColonies" && button === "left") { act("delete_click", x, y); return; }
    if (mode === "DeleteManyColonies" || mode === "AddManyColonies") {
      state.gesture = { kind: "box", x0: x, y0: y };
      return;
    }
    if (mode === "AddIndividualColonies") {
      const tolerance = state.plateView.screenToImage(EDGE_PX);
      const [index, part] = call("hit_circle", x, y, tolerance);
      if (button === "right") { if (index >= 0) act("remove_circle", index, "right"); return; }
      if (index >= 0) {
        const c = state.view.pending[index];
        state.gesture = { kind: part === "edge" ? "resize" : "move", index, x0: x, y0: y, cx: c.x, cy: c.y, r: c.r };
      } else {
        state.gesture = { kind: "draw", index: call("add_circle", x, y, 0.5), x0: x, y0: y };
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
    call("update_circle", g.index, cx, cy, r, false);
    state.view = call("view");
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
    if (!state.view || !state.which || isTyping(e)) return;
    const mode = state.view.mode;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); act(e.shiftKey ? "redo" : "undo"); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); act("redo"); return; }
    if (e.key >= "1" && e.key <= "5" && !e.ctrlKey && !e.metaKey) { setMode(Object.keys(PANELS)[Number(e.key) - 1]); return; }
    if (e.key === "Escape") { act("clear"); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && mode.startsWith("Delete")) { e.preventDefault(); act("delete_selected"); return; }
    if (e.key === "Enter" && mode.startsWith("Add")) {
      e.preventDefault();
      if (!(mode === "AddIndividualColonies" && state.guide && state.guide.block_add)) whenLive(() => busy(() => act("add_pending")));
    }
  });
}

// ===== the guide (study/demo_guide.py) =================================================
function renderGuide() {
  const t = state.guide;
  const guide = $("guide");
  if (t.explore) { point(""); renderExplore(guide); return; }
  if (t.done) { point(""); renderFinished(guide); return; }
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
}

function renderExplore(guide) {
  guide.innerHTML = `<div class="step">Explore freely</div><h2>A real plate</h2>
    <p>Yeast colonies from a real experiment, six days after plating. Measure the plate however you like: each
      colony you can tell apart gets one outline on its outer edge, and nothing else is outlined.</p><ul class="tips"></ul>`;
  for (const text of EXPLORE_TIPS) {
    const li = document.createElement("li");
    li.textContent = text;
    guide.querySelector("ul").appendChild(li);
  }
}

function renderFinished(guide) {
  guide.innerHTML = `<div class="step">Guided tutorial</div><h2>Tutorial complete</h2>
    <p>You measured a real plate with every Colony Detection tool. In QuantaColony, Finish image saves the
      colonies to your project and opens the next photo; the Stats module then compares plates like the curve
      below. You can keep correcting this plate, or start from the program's own estimate.</p>
    <div class="buttons"><button class="primary">Explore freely</button></div>`;
  guide.querySelector("button").onclick = () => choose("explore");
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
  const result = await busy(() => call("finish_image"));
  if (state.which === "guided" && result.early) {
    $("status").textContent = "Finish image ends the tutorial at its last step; carry on with the step on the right.";
    return;
  }
  if (state.which === "guided") { refresh(); return; }
  $("explore-finish-text").textContent = `This plate has ${result.count} accepted colonies. In QuantaColony, Finish `
    + "image saves them to your project and opens the next photo, and the Stats module plots every plate together. "
    + "This demo saves nothing, so you can keep changing this plate.";
  $("explore-finish").showModal();
}

// ===== start ============================================================================
// The snapshot first, so the page is complete at once; Python loads behind it.
async function showSnapshot() {
  const [snap, image] = await Promise.all([
    fetch("snapshot.json").then(r => r.json()),
    fetch("plate.jpg").then(r => r.blob()),
  ]);
  state.snap = snap;
  await state.plateView.setImage(image);
  state.which = "explore";                                     // behind the first question: the full program
  state.quiet = true;
  $("grp-auto").open = true;
  await new Promise(r => setTimeout(r, 0));
  state.quiet = false;
  refresh();
  state.which = null;
}

async function startEngine() {
  await state.engine.load((fraction, text) => { state.loaded = fraction; showStarting(); });
  if (state.which) state.engine.call("open", state.which);
  state.live = true;
  showStarting();
  if (state.which) { refresh(); state.density.ghost = null; state.density.draw(); }
}

async function main() {
  state.plateView = new PlateView($("plate"), tools);
  state.density = new DensityView($("kde"), ringColony);
  wireControls();
  wireKeys();
  await showSnapshot();                                         // the page first, then Python behind it
  for (const b of document.querySelectorAll(".choice")) b.disabled = false;
  showStarting();
  state.liveReady = startEngine().catch(error => {
    $("starting").classList.add("failed");
    $("starting-text").textContent = "The detection engine could not load in this browser: " + error.message;
    throw error;
  });
}

main();
window.__demo = state;            // for automated checks
