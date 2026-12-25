"use strict";
// Microscope Lab front end. All measurement points are stored in image pixels
// (1280x720), so they stay correct whatever size the picture is shown at.

const W = 1280, H = 720;
const $ = (s) => document.querySelector(s);
const live = $("#live"), still = $("#still"), overlay = $("#overlay");
const octx = overlay.getContext("2d"), sctx = still.getContext("2d");

const TOOL_HINTS = {
  line: "Click two points to measure a length.",
  angle: "Click three points. The middle click is the corner of the angle.",
  circle: "Click one edge, then the opposite edge (across the widest part).",
  area: "Click around the outline. Click the first point again or double-click to finish.",
  count: "Click each thing you want to count. Switch tool to start a new count.",
  color: "Click a spot to read its colour.",
  calibrate: "Draw a line along a known distance on the ruler.",
  grid: "Live auto scale: finds the grid or ruler marks by itself. Drag a box to choose the area yourself.",
};
const COLORS = ["#3fb6a8", "#f2b84b", "#ff7b72", "#79c0ff", "#d2a8ff", "#7ee787"];

const state = {
  tool: "line",
  draft: [],          // points of the shape being drawn
  cursor: null,       // mouse position in image px
  measurements: [],   // {type, pts, rgb?}
  calibrations: [],
  cal: null,          // active {name, px_per_mm} or null
  frozen: false,
  frozenFromGallery: false,
  calLine: null,      // finished calibration line [p, q]
  gridBox: null,      // [x0, y0, x1, y1] box dragged over a grid
  gridDrag: null,     // start point while dragging
  grid: null,         // detection result
  connected: false,
};

// ---------------------------------------------------------------- helpers
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
// Circles are drawn edge to edge across the diameter, but stored as
// [centre, point on edge] so older snapshots keep working.
const circleFromDiameter = (a, b) => [mid(a, b), b];
function toast(msg, ms = 3000) {
  const t = $("#toast"); t.textContent = msg;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.textContent = ""), ms);
}
async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function fmtLen(px) {
  if (!state.cal) return `${px.toFixed(0)} px`;
  const mm = px / state.cal.px_per_mm;
  return mm < 1 ? `${(mm * 1000).toFixed(0)} µm` : `${mm.toFixed(mm < 10 ? 2 : 1)} mm`;
}
function fmtArea(px2) {
  if (!state.cal) return `${px2.toFixed(0)} px²`;
  const mm2 = px2 / state.cal.px_per_mm ** 2;
  return mm2 < 0.01 ? `${(mm2 * 1e6).toFixed(0)} µm²` : `${mm2.toFixed(3)} mm²`;
}
function angleAt(a, b, c) {
  const a1 = Math.atan2(a[1] - b[1], a[0] - b[0]), a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
  let d = Math.abs(a1 - a2) * 180 / Math.PI;
  return d > 180 ? 360 - d : d;
}
function polyArea(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; s += x1 * y2 - x2 * y1; }
  return Math.abs(s) / 2;
}
function polyPerim(p) { let s = 0; for (let i = 0; i < p.length; i++) s += dist(p[i], p[(i + 1) % p.length]); return s; }
const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");

// Text description of one measurement: [label, value]
function describe(m) {
  switch (m.type) {
    case "line": return ["Length", fmtLen(dist(m.pts[0], m.pts[1]))];
    case "angle": return ["Angle", `${angleAt(...m.pts).toFixed(1)}°`];
    case "circle": {
      const r = dist(m.pts[0], m.pts[1]);
      return ["Circle", `⌀ ${fmtLen(2 * r)}, area ${fmtArea(Math.PI * r * r)}`];
    }
    case "area": return ["Area", `${fmtArea(polyArea(m.pts))}, edge ${fmtLen(polyPerim(m.pts))}`];
    case "count": return ["Count", `${m.pts.length}`];
    case "color": return ["Colour", `${hex(m.rgb)}  rgb(${m.rgb.join(", ")})`];
  }
}

// ---------------------------------------------------------------- drawing
function scale() { return W / overlay.getBoundingClientRect().width || 1; }

function label(ctx, text, x, y, color, k) {
  ctx.font = `600 ${13 * k}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width, pad = 4 * k, h = 18 * k;
  x = Math.min(Math.max(x, 2), W - w - 2 * pad - 2);
  y = Math.min(Math.max(y, h + 2), H - 2);
  ctx.fillStyle = "rgba(0,0,0,.7)";
  ctx.fillRect(x, y - h, w + 2 * pad, h);
  ctx.fillStyle = color;
  ctx.fillText(text, x + pad, y - 5 * k);
}

function dot(ctx, p, r, color) {
  ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 2 * Math.PI); ctx.fillStyle = color; ctx.fill();
}

function drawShape(ctx, m, color, k, n, preview = false) {
  const pts = m.pts;
  ctx.strokeStyle = color; ctx.lineWidth = 2 * k; ctx.setLineDash(preview ? [6 * k, 4 * k] : []);
  const text = n != null && !preview ? `${n}. ${describe(m)[1]}` : null;
  switch (m.type) {
    case "line": case "calibrate":
      ctx.beginPath(); ctx.moveTo(...pts[0]); if (pts[1]) ctx.lineTo(...pts[1]); ctx.stroke();
      // end ticks
      if (pts[1]) {
        const a = Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]) + Math.PI / 2, t = 7 * k;
        for (const p of pts) {
          ctx.beginPath(); ctx.moveTo(p[0] - Math.cos(a) * t, p[1] - Math.sin(a) * t);
          ctx.lineTo(p[0] + Math.cos(a) * t, p[1] + Math.sin(a) * t); ctx.stroke();
        }
        if (preview) label(ctx, m.type === "calibrate" ? `${dist(pts[0], pts[1]).toFixed(1)} px` : fmtLen(dist(pts[0], pts[1])),
          pts[1][0] + 10 * k, pts[1][1] - 8 * k, color, k);
      }
      if (text) label(ctx, text, (pts[0][0] + pts[1][0]) / 2 + 8 * k, (pts[0][1] + pts[1][1]) / 2 - 8 * k, color, k);
      break;
    case "angle":
      ctx.beginPath(); ctx.moveTo(...pts[0]); for (const p of pts.slice(1)) ctx.lineTo(...p); ctx.stroke();
      if (pts.length === 3) {
        const b = pts[1], r = 26 * k;
        let a1 = Math.atan2(pts[0][1] - b[1], pts[0][0] - b[0]), a2 = Math.atan2(pts[2][1] - b[1], pts[2][0] - b[0]);
        let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        ctx.beginPath(); ctx.arc(b[0], b[1], r, a1, a1 + d, d < 0); ctx.stroke();
        if (preview) label(ctx, `${angleAt(...pts).toFixed(1)}°`, b[0] + 12 * k, b[1] - 12 * k, color, k);
        if (text) label(ctx, text, b[0] + 12 * k, b[1] - 12 * k, color, k);
      }
      break;
    case "circle": {
      const r = pts[1] ? dist(pts[0], pts[1]) : 0;
      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], r, 0, 2 * Math.PI); ctx.stroke();
      dot(ctx, pts[0], 2.5 * k, color);
      if (preview && pts[1]) label(ctx, `⌀ ${fmtLen(2 * r)}`, pts[1][0] + 10 * k, pts[1][1], color, k);
      if (text) label(ctx, text, pts[0][0] + r * 0.72, pts[0][1] - r * 0.72, color, k);
      break;
    }
    case "area":
      ctx.beginPath(); ctx.moveTo(...pts[0]); for (const p of pts.slice(1)) ctx.lineTo(...p);
      if (!preview) { ctx.closePath(); ctx.fillStyle = color + "33"; ctx.fill(); }
      ctx.stroke();
      if (preview) { dot(ctx, pts[0], 5 * k, color); }
      if (text) {
        const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        label(ctx, text, cx, cy, color, k);
      }
      break;
    case "count":
      pts.forEach((p, i) => {
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.arc(p[0], p[1], 9 * k, 0, 2 * Math.PI); ctx.stroke();
        ctx.font = `700 ${11 * k}px system-ui`; ctx.fillStyle = color; ctx.textAlign = "center";
        ctx.fillText(String(i + 1), p[0], p[1] - 12 * k); ctx.textAlign = "left";
      });
      if (n != null && pts.length) { const p = pts[pts.length - 1]; label(ctx, `${n}. count ${pts.length}`, p[0] + 14 * k, p[1] + 20 * k, color, k); }
      break;
    case "color":
      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], 7 * k, 0, 2 * Math.PI); ctx.stroke();
      if (text) label(ctx, text, pts[0][0] + 12 * k, pts[0][1] - 8 * k, color, k);
      break;
  }
  ctx.setLineDash([]);
}

function drawScaleBar(ctx, k) {
  if (!state.cal) return;
  const ppm = state.cal.px_per_mm;
  // pick a round length that is 120-260 display px wide
  const target = (200 * k) / ppm; // mm
  const nice = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50];
  const mm = nice.reduce((best, v) => (Math.abs(v - target) < Math.abs(best - target) ? v : best));
  const len = mm * ppm, x = W - len - 24 * k, y = H - 24 * k;
  ctx.fillStyle = "rgba(0,0,0,.55)";
  ctx.fillRect(x - 10 * k, y - 26 * k, len + 20 * k, 38 * k);
  ctx.fillStyle = "#fff"; ctx.fillRect(x, y, len, 5 * k);
  ctx.font = `600 ${13 * k}px system-ui`; ctx.textAlign = "center";
  ctx.fillText(mm < 1 ? `${Math.round(mm * 1000)} µm` : `${mm} mm`, x + len / 2, y - 7 * k);
  ctx.textAlign = "left";
}

function drawOverlay(ctx = octx, k = scale(), withDraft = true) {
  ctx.clearRect(0, 0, W, H);
  state.measurements.forEach((m, i) => drawShape(ctx, m, COLORS[i % COLORS.length], k, i + 1));
  if (state.calLine) drawShape(ctx, { type: "calibrate", pts: state.calLine }, "#ffffff", k, null, true);
  if (withDraft) drawGrid(ctx, k);
  if (withDraft && state.draft.length) {
    const type = state.tool === "calibrate" ? "calibrate" : state.tool;
    const pts = state.cursor && type !== "count" ? [...state.draft, state.cursor] : state.draft;
    const color = type === "calibrate" ? "#ffffff" : COLORS[state.measurements.length % COLORS.length];
    if (type === "circle" && pts.length === 2) {
      // show the diameter being drawn, and the circle it makes
      ctx.strokeStyle = color; ctx.lineWidth = 1.5 * k; ctx.setLineDash([4 * k, 4 * k]);
      ctx.beginPath(); ctx.moveTo(...pts[0]); ctx.lineTo(...pts[1]); ctx.stroke(); ctx.setLineDash([]);
      dot(ctx, pts[0], 3 * k, color);
      drawShape(ctx, { type, pts: circleFromDiameter(...pts) }, color, k, null, true);
    } else if (type === "circle") {
      dot(ctx, pts[0], 3 * k, color);
    } else {
      drawShape(ctx, { type, pts }, color, k, type === "count" ? state.measurements.length + 1 : null, type !== "count");
    }
  }
  drawScaleBar(ctx, k);
}

// ---------------------------------------------------------------- frame access
function currentFrameCanvas() {
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  if (state.frozen) ctx.drawImage(still, 0, 0);
  else ctx.drawImage(live, 0, 0, W, H);
  return c;
}

async function freeze(on, img = null) {
  if (on) {
    let bmp = img;
    if (!bmp) {
      const r = await fetch("/frame.jpg", { cache: "no-store" });
      if (!r.ok) { toast("No picture to freeze"); return; }
      bmp = await createImageBitmap(await r.blob());
    }
    sctx.drawImage(bmp, 0, 0, W, H);
  } else {
    state.frozenFromGallery = false;
  }
  state.frozen = on;
  state.gridDirty = true; state.gridHist = [];
  still.hidden = !on;
  $("#frozen-badge").hidden = !on;
  $("#freeze").classList.toggle("active", on);
  $("#freeze").textContent = on ? "▶ Go live" : "❄ Freeze";
  updateSignal();
}

// ---------------------------------------------------------------- input
function toImg(e) {
  const r = overlay.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
}

function finishDraft() {
  const t = state.tool, d = state.draft;
  if (t === "area" && d.length >= 3) state.measurements.push({ type: "area", pts: d });
  else if (t === "count" && d.length) state.measurements.push({ type: "count", pts: d });
  state.draft = [];
  renderList(); drawOverlay();
}

overlay.addEventListener("pointermove", (e) => {
  state.cursor = toImg(e);
  if (state.gridDrag) state.gridBox = boxFrom(state.gridDrag, state.cursor);
  if (state.draft.length || state.gridDrag) drawOverlay();
});
overlay.addEventListener("pointerup", (e) => {
  if (!state.gridDrag) return;
  state.gridBox = boxFrom(state.gridDrag, toImg(e)); state.gridDrag = null;
  const [x0, y0, x1, y1] = state.gridBox;
  if (x1 - x0 < 60 || y1 - y0 < 60) { state.gridBox = null; toast("Box too small: searching the whole picture"); }
  state.gridHist = []; state.gridDirty = true; showGridResult(); drawOverlay();
});
overlay.addEventListener("pointerleave", () => { state.cursor = null; drawOverlay(); });
overlay.addEventListener("dblclick", (e) => { e.preventDefault(); if (state.tool === "area") finishDraft(); });
overlay.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const p = toImg(e), t = state.tool, d = state.draft;
  if (t === "grid") {
    overlay.setPointerCapture(e.pointerId);
    state.gridDrag = p; state.gridBox = boxFrom(p, p);
    return drawOverlay();
  }
  if (t === "color") {
    const c = currentFrameCanvas().getContext("2d");
    const px = c.getImageData(Math.round(p[0]) - 2, Math.round(p[1]) - 2, 5, 5).data; // 5x5 average
    const rgb = [0, 1, 2].map((ch) => { let s = 0; for (let i = ch; i < px.length; i += 4) s += px[i]; return Math.round(s / 25); });
    state.measurements.push({ type: "color", pts: [p], rgb });
  } else if (t === "area") {
    if (d.length >= 3 && dist(p, d[0]) < 14 * scale()) return finishDraft();
    // ignore the second click of a double-click
    if (d.length && dist(p, d[d.length - 1]) < 2) return;
    d.push(p);
  } else if (t === "count") {
    d.push(p);
  } else {
    d.push(p);
    const need = { line: 2, calibrate: 2, circle: 2, angle: 3 }[t];
    if (d.length === need) {
      if (t === "calibrate") { state.calLine = d.slice(); showCalForm(); }
      else if (t === "circle") state.measurements.push({ type: "circle", pts: circleFromDiameter(d[0], d[1]) });
      else state.measurements.push({ type: t, pts: d.slice() });
      state.draft = [];
    }
  }
  renderList(); drawOverlay();
});

function setTool(t) {
  if (t !== "grid" && state.gridActive) stopGrid();
  if (state.tool === "count" || state.tool === "area") finishDraft();
  state.tool = t; state.draft = [];
  document.querySelectorAll("#tools button").forEach((b) => b.classList.toggle("active", b.dataset.tool === t));
  $("#hint").textContent = TOOL_HINTS[t];
  drawOverlay();
}
document.querySelectorAll("#tools button").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select")) return;
  const keys = { 1: "line", 2: "angle", 3: "circle", 4: "area", 5: "count", 6: "color" };
  if (keys[e.key]) setTool(keys[e.key]);
  else if (e.key === "Escape") { state.draft = []; drawOverlay(); }
  else if (e.key === "Enter") finishDraft();
  else if (e.key === "f" || e.key === "F") freeze(!state.frozen);
  else if (e.key === "s" || e.key === "S") snapshot();
  else if ((e.key === "z" && (e.ctrlKey || e.metaKey)) || e.key === "Backspace") {
    if (state.draft.length) state.draft.pop(); else state.measurements.pop();
    renderList(); drawOverlay();
  }
});
window.addEventListener("resize", () => drawOverlay());

// ---------------------------------------------------------------- measurement list
function renderList() {
  const ol = $("#mlist"); ol.innerHTML = "";
  state.measurements.forEach((m, i) => {
    const li = document.createElement("li");
    const [name, val] = describe(m);
    li.style.color = COLORS[i % COLORS.length];
    li.innerHTML = `<span>${name}: </span><span class="val"></span>`;
    li.querySelector(".val").textContent = val;
    if (m.type === "color") {
      const sw = document.createElement("span"); sw.className = "swatch"; sw.style.background = hex(m.rgb);
      li.prepend(sw, " ");
    }
    const del = document.createElement("button"); del.textContent = "✕"; del.title = "Remove";
    del.onclick = () => { state.measurements.splice(i, 1); renderList(); drawOverlay(); };
    li.append(del); ol.append(li);
  });
}
$("#clear").onclick = () => { state.measurements = []; state.draft = []; renderList(); drawOverlay(); };
$("#csv").onclick = () => {
  const rows = [["#", "type", "value", "scale", "points (image px)"]];
  state.measurements.forEach((m, i) => rows.push([i + 1, m.type, describe(m)[1], state.cal ? state.cal.name : "none",
    m.pts.map((p) => `${p[0].toFixed(1)};${p[1].toFixed(1)}`).join(" ")]));
  const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `measurements-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
  a.click();
};

// ---------------------------------------------------------------- calibration
function renderCalSelect() {
  const sel = $("#cal-select"); sel.innerHTML = "";
  const none = new Option("No scale (pixels)", ""); sel.append(none);
  state.calibrations.forEach((c, i) => sel.append(new Option(`${c.name} — ${c.px_per_mm.toFixed(1)} px/mm`, i)));
  const idx = state.cal ? state.calibrations.findIndex((c) => c.name === state.cal.name && c.px_per_mm === state.cal.px_per_mm) : -1;
  sel.value = idx >= 0 ? String(idx) : "";
  $("#cal-del").disabled = idx < 0;
}
$("#cal-select").onchange = (e) => {
  state.cal = e.target.value === "" ? null : state.calibrations[+e.target.value];
  localStorage.setItem("activeCal", state.cal ? state.cal.name : "");
  renderCalSelect(); renderList(); drawOverlay();
};
$("#cal-del").onclick = async () => {
  if (!state.cal || !confirm(`Delete scale “${state.cal.name}”?`)) return;
  const list = state.calibrations.filter((c) => c !== state.cal);
  state.calibrations = await api("/api/calibrations", { method: "PUT", body: list });
  state.cal = null; renderCalSelect(); renderList(); drawOverlay();
};
$("#cal-start").onclick = () => {
  if (!$("#grid-form").hidden) hideGridForm();
  setTool("calibrate");
  if (!state.frozen) freeze(true);
  toast("Draw a line along a known distance on the ruler");
};
function showCalForm() {
  $("#cal-form").hidden = false; $("#cal-start").hidden = true;
  $("#cal-px").textContent = `Line is ${dist(...state.calLine).toFixed(1)} px long.`;
  $("#cal-name").value ||= `Scale ${state.calibrations.length + 1}`;
  $("#cal-len").focus(); $("#cal-len").select();
}
async function saveCalibration(name, ppm) {
  const list = state.calibrations.filter((c) => c.name !== name).concat({ name, px_per_mm: ppm });
  state.calibrations = await api("/api/calibrations", { method: "PUT", body: list });
  state.cal = state.calibrations.find((c) => c.name === name);
  localStorage.setItem("activeCal", name);
  renderCalSelect(); renderList(); drawOverlay();
  toast(`Scale “${name}” saved: ${ppm.toFixed(1)} px per mm`);
}

function hideCalForm() {
  $("#cal-form").hidden = true; $("#cal-start").hidden = false;
  state.calLine = null; setTool("line");
}
$("#cal-cancel").onclick = hideCalForm;
$("#cal-save").onclick = async () => {
  const mm = parseFloat($("#cal-len").value) * parseFloat($("#cal-unit").value);
  const name = $("#cal-name").value.trim() || "Scale";
  if (!(mm > 0)) return toast("Enter the real length of the line");
  const cal = { name, px_per_mm: dist(...state.calLine) / mm };
  const list = state.calibrations.filter((c) => c.name !== name).concat(cal);
  try {
    state.calibrations = await api("/api/calibrations", { method: "PUT", body: list });
    state.cal = state.calibrations.find((c) => c.name === name);
    localStorage.setItem("activeCal", name);
    $("#cal-name").value = "";
    hideCalForm(); renderCalSelect(); renderList(); drawOverlay();
    toast(`Scale “${name}” saved: ${cal.px_per_mm.toFixed(1)} px per mm`);
  } catch (err) { toast("Could not save: " + err.message); }
};

// ---------------------------------------------------------------- snapshot
async function snapshot() {
  if (!state.frozen && !state.connected) return toast("No picture to save");
  const base = currentFrameCanvas();
  const raw = base.toDataURL("image/jpeg", 0.92);
  const ann = document.createElement("canvas"); ann.width = W; ann.height = H;
  const actx = ann.getContext("2d");
  actx.drawImage(base, 0, 0);
  const ov = document.createElement("canvas"); ov.width = W; ov.height = H;
  drawOverlay(ov.getContext("2d"), 1.3, false);
  actx.drawImage(ov, 0, 0);
  const hasMarks = state.measurements.length || state.cal;
  try {
    await api("/api/snapshot", {
      method: "POST",
      body: {
        raw, annotated: hasMarks ? ann.toDataURL("image/jpeg", 0.92) : null,
        note: $("#note").value,
        measurements: state.measurements.map((m) => ({ ...m, text: describe(m).join(": ") })),
        calibration: state.cal,
      },
    });
    toast("📷 Saved to the gallery");
    $("#note").value = "";
  } catch (err) { toast("Could not save: " + err.message); }
}
$("#snap").onclick = snapshot;
$("#freeze").onclick = () => freeze(!state.frozen);

// ---------------------------------------------------------------- time-lapse
let tlRunning = false;
$("#tl-btn").onclick = async () => {
  try {
    if (tlRunning) await api("/api/timelapse/stop", { method: "POST" });
    else await api("/api/timelapse/start", { method: "POST", body: { interval: +$("#tl-int").value, max_frames: +$("#tl-max").value } });
    pollStatus();
  } catch (err) { toast(err.message); }
};
function renderTimelapse(tl) {
  tlRunning = tl.running;
  const btn = $("#tl-btn");
  btn.textContent = tl.running ? "⏹ Stop time-lapse" : "▶ Start time-lapse";
  btn.classList.toggle("running", tl.running);
  const s = $("#tl-status");
  if (tl.running) s.textContent = `Recording: ${tl.count} pictures, one every ${tl.interval} s`;
  else if (tl.video === "making") s.textContent = "Making the video…";
  else if (tl.folder) {
    s.innerHTML = "";
    s.append(`Last one: ${tl.count} pictures. `);
    if (tl.video) { const a = document.createElement("a"); a.href = `/captures/${tl.folder}/${tl.video}`; a.target = "_blank"; a.textContent = "Watch video"; s.append(a); }
  }
}

// ---------------------------------------------------------------- status
function updateSignal() { $("#no-signal").hidden = state.connected || state.frozen; }
async function pollStatus() {
  try {
    const st = await api("/api/status");
    const was = state.connected;
    state.connected = st.connected;
    $(".dot").classList.toggle("ok", st.connected);
    $("#status-text").textContent = st.connected ? `Live · ${st.fps} fps` : "Microscope not found";
    if (st.connected && !was) live.src = "/stream.mjpg?" + Date.now(); // (re)start stream
    renderTimelapse(st.timelapse);
  } catch {
    state.connected = false;
    $(".dot").classList.remove("ok");
    $("#status-text").textContent = "Server not reachable";
  }
  updateSignal();
}
setInterval(pollStatus, 1500);

// ---------------------------------------------------------------- gallery
document.querySelectorAll("nav .tab").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("nav .tab").forEach((x) => x.classList.toggle("active", x === b));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === b.dataset.view));
  if (b.dataset.view === "gallery") loadGallery();
  else drawOverlay();
}));

function showView(name) { document.querySelector(`nav .tab[data-view="${name}"]`).click(); }

async function loadGallery() {
  const items = await api("/api/gallery");
  const grid = $("#gallery-grid"); grid.innerHTML = "";
  $("#gallery-empty").hidden = items.length > 0;
  for (const it of items) {
    const card = document.createElement("div"); card.className = "card";
    const when = it.time ? new Date(it.time).toLocaleString() : "";
    if (it.type === "timelapse" && it.video) {
      const v = document.createElement("video"); v.src = it.video; v.controls = true; v.loop = true; v.poster = it.raw;
      card.append(v);
    } else {
      const img = document.createElement("img"); img.src = it.annotated || it.raw; img.loading = "lazy";
      card.append(img);
    }
    const body = document.createElement("div"); body.className = "body";
    const w = document.createElement("div"); w.className = "when";
    w.textContent = it.type === "timelapse" ? `Time-lapse · ${it.frames} pictures · ${when}` : when;
    body.append(w);
    if (it.note) { const n = document.createElement("div"); n.textContent = it.note; body.append(n); }
    if (it.measurements?.length) {
      const m = document.createElement("div"); m.className = "meas";
      m.textContent = it.measurements.map((x) => x.text).filter(Boolean).join(" · ");
      body.append(m);
    }
    const btns = document.createElement("div"); btns.className = "btns";
    if (it.type === "snapshot") {
      const open = document.createElement("button"); open.textContent = "Open in Lab";
      open.onclick = () => openSnapshot(it);
      btns.append(open);
      const a = document.createElement("a"); a.href = it.raw; a.download = ""; a.textContent = "Download"; btns.append(a);
    } else {
      const a = document.createElement("a"); a.href = it.video || it.raw; a.target = "_blank";
      a.textContent = it.video ? "Download video" : "Last picture"; btns.append(a);
    }
    const del = document.createElement("button"); del.textContent = "🗑"; del.title = "Delete"; del.style.marginLeft = "auto";
    del.onclick = async () => {
      if (!confirm("Delete this for good?")) return;
      try { await api(`/api/gallery/${encodeURIComponent(it.id)}`, { method: "DELETE" }); loadGallery(); }
      catch (err) { alert(err.message); }
    };
    btns.append(del); body.append(btns); card.append(body); grid.append(card);
  }
}

async function openSnapshot(it) {
  const r = await fetch(it.raw);
  const bmp = await createImageBitmap(await r.blob());
  state.measurements = (it.measurements || []).map(({ text, ...m }) => m);
  if (it.calibration) {
    let c = state.calibrations.find((x) => x.name === it.calibration.name && x.px_per_mm === it.calibration.px_per_mm);
    if (!c) { c = it.calibration; }
    state.cal = c;
  }
  showView("lab");
  await freeze(true, bmp);
  state.frozenFromGallery = true;
  renderCalSelect(); renderList(); drawOverlay();
  toast("Opened saved snapshot. Press “Go live” to return to the microscope.");
}

// ---------------------------------------------------------------- start
(async function init() {
  try { state.calibrations = await api("/api/calibrations"); } catch { state.calibrations = []; }
  const saved = localStorage.getItem("activeCal");
  state.cal = state.calibrations.find((c) => c.name === saved) || null;
  renderCalSelect();
  setTool("line");
  live.src = "/stream.mjpg";
  await pollStatus();
})();

// ---------------------------------------------------------------- live auto scale
// Detection itself lives in grid.js and runs in a Web Worker (grid-worker.js).
const boxFrom = (a, b) => [
  Math.max(0, Math.min(a[0], b[0])), Math.max(0, Math.min(a[1], b[1])),
  Math.min(W, Math.max(a[0], b[0])), Math.min(H, Math.max(a[1], b[1]))];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NICE_SPACINGS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2];   // mm

// Guess the line spacing from a scale we already know (the active one, else the
// most recently saved one). Returns mm or null.
function guessSpacing(periodPx) {
  const ref = state.cal || state.calibrations[state.calibrations.length - 1];
  if (!ref) return null;
  const mm = periodPx / ref.px_per_mm;
  return NICE_SPACINGS.reduce((b, v) => (Math.abs(Math.log(v / mm)) < Math.abs(Math.log(b / mm)) ? v : b));
}

let gridWorker = null, gridReq = 0;
const gridWaiting = new Map();
function workerDetect(bitmap, box, prevTilt) {
  if (!gridWorker) {
    gridWorker = new Worker("/static/grid-worker.js");
    gridWorker.onmessage = ({ data }) => { const f = gridWaiting.get(data.id); gridWaiting.delete(data.id); f && f(data.result); };
  }
  const id = ++gridReq;
  return new Promise((resolve) => { gridWaiting.set(id, resolve); gridWorker.postMessage({ id, bitmap, box, prevTilt }, [bitmap]); });
}

async function gridLoop() {
  if (state.gridLooping) return;
  state.gridLooping = true;
  try {
    while (state.gridActive) {
      if (state.gridDrag || (state.frozen && !state.gridDirty)) { await sleep(100); continue; }
      const t0 = performance.now();
      state.gridDirty = false;
      let bitmap;
      try {
        if (state.frozen) bitmap = await createImageBitmap(still);
        else {
          const r = await fetch("/frame.jpg", { cache: "no-store" });
          if (!r.ok) throw new Error("no frame");
          bitmap = await createImageBitmap(await r.blob());
        }
      } catch { await sleep(500); continue; }
      const prev = state.grid && state.grid.found ? state.grid.tilt : null;
      const res = await workerDetect(bitmap, state.gridBox, prev);
      if (!state.gridActive || state.gridDrag) continue;
      applyGridResult(res);
      await sleep(Math.max(30, 120 - (performance.now() - t0)));
    }
  } finally { state.gridLooping = false; }
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; }

function applyGridResult(res) {
  state.grid = res;
  if (res.found) {
    if (state.gridKind !== res.kind) { state.gridKind = res.kind; state.gridHist = []; }
    if (!state.gridLenEdited) {
      const g = guessSpacing(res.period);
      if (g) { $("#grid-len").value = g; $("#grid-unit").value = "1"; state.gridGuessed = true; }
    }
    state.gridHist.push(res.period);
    if (state.gridHist.length > 10) state.gridHist.shift();
  }
  showGridResult(); drawOverlay();
}

function gridStats() {
  const h = state.gridHist;
  if (!h.length) return null;
  const m = median(h);
  return { period: m, spread: (Math.max(...h) - Math.min(...h)) / m, n: h.length };
}

function gridPpm() {
  const st = gridStats(), mm = parseFloat($("#grid-len").value) * parseFloat($("#grid-unit").value);
  return st && mm > 0 ? st.period / mm : null;
}

function gridQuality() {
  const g = state.grid, st = gridStats();
  if (!g || !g.found || !st) return "none";
  const good = g.rms < 1 && g.diff < 0.015 && st.n >= (state.frozen ? 1 : 4) && st.spread < 0.01;
  return good ? "good" : "warn";
}

function drawGrid(ctx, k) {
  if (!state.gridActive && !state.gridBox) return;
  ctx.save();
  if (state.gridBox) {
    const [x0, y0, x1, y1] = state.gridBox;
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5 * k; ctx.setLineDash([6 * k, 4 * k]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); ctx.setLineDash([]);
  }
  const g = state.grid;
  if (g && g.found && !state.gridDrag) {
    const [x0, y0, x1, y1] = g.region;
    if (!state.gridBox) {   // automatically found area
      ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.lineWidth = 1 * k; ctx.setLineDash([3 * k, 5 * k]);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); ctx.setLineDash([]);
    }
    for (const ax of [g.X, g.Y]) {
      if (!ax) continue;
      const [rx0, ry0, rx1, ry1] = ax.region;   // each direction has its own area
      ctx.save();
      ctx.beginPath(); ctx.rect(rx0, ry0, rx1 - rx0, ry1 - ry0); ctx.clip();
      const Lg = Math.hypot(rx1 - rx0, ry1 - ry0) * 2;
      const c = Math.cos(ax.theta), s = Math.sin(ax.theta);
      for (let n = ax.nmin; n <= ax.nmax; n++) {
        const u = ax.period * n + ax.off, px = rx0 + u * c, py = ry0 + u * s;
        const seg = () => { ctx.beginPath(); ctx.moveTo(px - s * Lg, py + c * Lg); ctx.lineTo(px + s * Lg, py - c * Lg); ctx.stroke(); };
        ctx.strokeStyle = "rgba(255,200,0,.25)"; ctx.lineWidth = ax.width; seg();   // measured line width
        ctx.strokeStyle = "rgba(0,255,220,.95)"; ctx.lineWidth = 1.2 * k; seg();   // line centre
      }
      ctx.restore();
    }
  }
  if (state.gridActive) drawTiltHud(ctx, k, g);
  ctx.restore();
}

// Tilt gauge at the top of the picture. The needle shows the tilt 10x enlarged.
function drawTiltHud(ctx, k, g) {
  const found = g && g.found && !state.gridDrag;
  const tilt = found && Math.abs(g.tilt) >= 0.005 ? g.tilt : 0, abs = Math.abs(tilt);
  const col = !found ? "#8b98a5" : abs < 0.15 ? "#3fb950" : abs < 1 ? "#f2b84b" : "#ff7b72";
  const lines = !found
    ? [state.gridDrag ? "Drawing a box…" : "Searching…", (g && g.reason) || "Point at the grid or ruler marks"]
    : [`Tilt ${tilt >= 0 ? "+" : ""}${tilt.toFixed(2)}°`,
       abs < 0.15 ? "✔ Card is straight" : tilt > 0 ? "↺ Turn card counter-clockwise" : "↻ Turn card clockwise"];
  const ppm = found ? gridPpm() : null;
  if (ppm) lines.push(`${ppm.toFixed(1)} px/mm · ${g.kind === "grid" ? "grid" : "lines"}`);
  ctx.font = `700 ${20 * k}px system-ui, sans-serif`;
  const tw = Math.max(...lines.map((t, i) => { ctx.font = `${i ? 600 : 700} ${(i ? 14 : 20) * k}px system-ui, sans-serif`; return ctx.measureText(t).width; }));
  const R = 30 * k, pad = 12 * k, bw = 2 * R + 4 * pad + tw + 8 * k, bh = Math.max(2 * R + 2 * pad, (20 + 18 * (lines.length - 1)) * k + 2 * pad);
  const bx = (W - bw) / 2, by = 12 * k;
  ctx.fillStyle = "rgba(10,14,18,.78)";
  ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 10 * k); ctx.fill();
  ctx.strokeStyle = col; ctx.lineWidth = 2 * k; ctx.stroke();
  // gauge
  const cx = bx + pad + R, cy = by + bh / 2;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = 1.5 * k; ctx.stroke();
  ctx.setLineDash([3 * k, 3 * k]); ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.stroke(); ctx.setLineDash([]);
  if (found) {
    const a = Math.max(-80, Math.min(80, tilt * 10)) * Math.PI / 180;
    ctx.strokeStyle = col; ctx.lineWidth = 3 * k;
    ctx.beginPath(); ctx.moveTo(cx - Math.cos(a) * R, cy - Math.sin(a) * R); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
  }
  ctx.fillStyle = "rgba(255,255,255,.5)"; ctx.font = `600 ${9 * k}px system-ui`; ctx.textAlign = "center";
  ctx.fillText("×10", cx, cy + R - 4 * k); ctx.textAlign = "left";
  // text
  let ty = by + pad + 18 * k;
  lines.forEach((t, i) => {
    ctx.font = `${i ? 600 : 700} ${(i ? 14 : 20) * k}px system-ui, sans-serif`;
    ctx.fillStyle = i === 0 ? col : "#e6edf3";
    ctx.fillText(t, cx + R + 2 * pad, ty);
    ty += (i ? 18 : 22) * k;
  });
}

function showGridResult() {
  const r = $("#grid-result"), g = state.grid, st = gridStats(), ppm = gridPpm(), q = gridQuality();
  r.className = "small" + (q === "good" ? " good" : q === "warn" ? " warn" : "");
  $("#grid-save").disabled = !ppm;
  $("#grid-auto").hidden = !state.gridBox;
  r.innerHTML = "";
  const add = (t) => { const d = document.createElement("div"); d.textContent = t; r.append(d); };
  if (!g || !g.found) {
    add(g ? g.reason : "Looking for a grid or ruler marks…");
    if (st) add(`Last good reading: ${st.period.toFixed(2)} px` + (ppm ? ` → ${ppm.toFixed(1)} px/mm` : ""));
    return;
  }
  const um = (px) => (ppm ? ` (${(px / ppm * 1000).toFixed(0)} µm)` : "");
  add(`${q === "good" ? "✔" : "⚠"} Found ${g.kind === "grid" ? "a grid" : "a row of lines"}: spacing ${st.period.toFixed(2)} px` +
      (ppm ? ` → ${ppm.toFixed(1)} px/mm` : ""));
  add(`Steadiness: ±${(st.spread * 50).toFixed(2)}% over ${st.n} reading${st.n > 1 ? "s" : ""}` + (state.frozen ? " (frozen picture)" : ""));
  const ax = (name, a) => (a ? `${name} ${a.period.toFixed(2)} px, ${a.count} lines, off by ${a.rms.toFixed(2)} px` : `${name}: –`);
  add(`${ax("Across", g.X)} · ${ax("Down", g.Y)}`);
  add(`Line width ${g.width.toFixed(1)} px${um(g.width)} · tilt ${(Math.abs(g.tilt) < 0.005 ? 0 : g.tilt).toFixed(2)}° · ${Math.round(g.ms)} ms`);
  if (state.gridGuessed && !state.gridLenEdited) add(`Spacing ${$("#grid-len").value} mm was guessed from your existing scale: check it against the card.`);
  if (q !== "good") add(state.gridHist.length < 4 && !state.frozen ? "Hold still while readings collect…"
    : "Not steady yet: sharpen the focus, keep the microscope still, or drag a box over clean grid.");
}

function stopGrid() {
  state.gridActive = false;
  state.gridBox = state.grid = state.gridDrag = null;
  state.gridHist = []; state.gridKind = null;
  $("#grid-form").hidden = true;
  drawOverlay();
}
function hideGridForm() { stopGrid(); setTool("line"); }

$("#grid-start").onclick = () => {
  if (state.gridActive) return;
  if (!$("#cal-form").hidden) hideCalForm();
  $("#grid-form").hidden = false;
  $("#grid-name").value ||= `Scale ${state.calibrations.length + 1}`;
  state.gridBox = state.grid = null; state.gridHist = []; state.gridKind = null; state.gridLenEdited = false; state.gridGuessed = false;
  setTool("grid");
  state.gridActive = true; state.gridDirty = true;
  showGridResult(); drawOverlay();
  gridLoop();
};
$("#grid-auto").onclick = () => { state.gridBox = null; state.gridHist = []; state.gridDirty = true; showGridResult(); drawOverlay(); };
$("#grid-len").oninput = $("#grid-unit").onchange = () => { state.gridLenEdited = true; showGridResult(); drawOverlay(); };
$("#grid-cancel").onclick = hideGridForm;
$("#grid-save").onclick = async () => {
  const ppm = gridPpm(), name = $("#grid-name").value.trim() || "Scale";
  if (!ppm) return;
  try { await saveCalibration(name, ppm); $("#grid-name").value = ""; hideGridForm(); }
  catch (err) { toast("Could not save: " + err.message); }
};
