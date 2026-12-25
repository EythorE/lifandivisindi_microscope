"use strict";
// Grid / line-pattern detection for Microscope Lab. Pure functions, no DOM:
// loaded both by the page and by grid-worker.js.
//
// 1. Tilt: the picture is averaged along many trial angles; at the true angle the
//    lines line up and the averaged profile has the most contrast.
// 2. Each dark line in the profile is located on its own: its centre is the
//    darkness-weighted middle of the part darker than half depth, and its width is
//    measured at half depth.
// 3. A straight-line fit through all line centres gives the spacing; the scatter
//    around that fit tells how trustworthy the result is.

// Average the box along direction theta. Returns values p[i] and their position u[i]
// (distance along the axis, in box pixels).
function gridProfile(G, w, h, theta, step) {
  const c = Math.cos(theta), sn = Math.sin(theta);
  const umin = Math.min(0, w * c, h * sn, w * c + h * sn), umax = Math.max(0, w * c, h * sn, w * c + h * sn);
  const nb = Math.ceil((umax - umin) / step) + 2;
  const sum = new Float64Array(nb), cnt = new Float64Array(nb);
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const b = Math.floor((x * c + y * sn - umin) / step);
    sum[b] += G[y * w + x]; cnt[b]++;
  }
  let max = 0; for (const v of cnt) max = Math.max(max, v);
  const p = [], u = [];
  for (let i = 0; i < nb; i++) if (cnt[i] > 0.5 * max) { p.push(sum[i] / cnt[i]); u.push(umin + (i + 0.5) * step); }
  return { p, u };
}

function variance(a) { let m = 0; for (const v of a) m += v; m /= a.length; let s = 0; for (const v of a) s += (v - m) ** 2; return s / a.length; }

function roughPeriod(p) {
  const L = p.length; let m = 0; for (const v of p) m += v; m /= L;
  const q = p.map((v, n) => (v - m) * (0.5 - 0.5 * Math.cos(2 * Math.PI * n / (L - 1))));
  let best = 0, bf = 0;
  for (let f = 2 / L; f < 1 / 6; f += 0.1 / L) {
    const w = 2 * Math.PI * f, cw = Math.cos(w), sw = Math.sin(w);
    let c = 1, s = 0, re = 0, im = 0;
    for (let n = 0; n < L; n++) { re += q[n] * c; im += q[n] * s; const t = c * cw - s * sw; s = s * cw + c * sw; c = t; }
    const v = re * re + im * im; if (v > best) { best = v; bf = f; }
  }
  return 1 / bf;
}

// Least-squares line c = per*n + off, dropping outliers twice.
function fitLines(c, n) {
  let per = 0, off = 0, keep = c.map(() => true);
  for (let pass = 0; pass < 3; pass++) {
    const idx = keep.flatMap((k, i) => (k ? [i] : []));
    const N = idx.length; let sn = 0, sc = 0, snn = 0, snc = 0;
    for (const i of idx) { sn += n[i]; sc += c[i]; snn += n[i] * n[i]; snc += n[i] * c[i]; }
    per = (N * snc - sn * sc) / (N * snn - sn * sn); off = (sc - per * sn) / N;
    const res = c.map((v, i) => Math.abs(v - (per * n[i] + off)));
    const med = [...idx.map((i) => res[i])].sort((a, b) => a - b)[Math.floor(N / 2)];
    keep = res.map((r) => r <= Math.max(3 * 1.4826 * med, 0.5));
  }
  const idx = keep.flatMap((k, i) => (k ? [i] : []));
  const rms = Math.sqrt(idx.reduce((s, i) => s + (c[i] - (per * n[i] + off)) ** 2, 0) / idx.length);
  return { per, off, keep, rms, n: idx.map((i) => n[i]) };
}

function findLines(G, w, h, theta) {
  const { p, u } = gridProfile(G, w, h, theta, 1);
  const T = roughPeriod(p), L = p.length;
  const centres = [], widths = [];
  let k = 0; { let m = 0; for (let i = 1; i <= Math.min(L - 1, Math.ceil(T)); i++) if (p[i] < p[m]) m = i; k = m; }
  while (k - T >= 0) k -= T;
  for (; k < L; ) {
    // search window one period wide, clipped to the profile; a line whose dark part
    // runs into the clip edge is skipped below, so only whole lines are used
    const lo = Math.max(0, Math.round(k - T / 2)), hi = Math.min(L - 1, Math.round(k + T / 2));
    if (hi - lo < T / 2) { k += T; continue; }
    let m = lo; for (let i = lo; i <= hi; i++) if (p[i] < p[m]) m = i;
    const win = p.slice(lo, hi + 1).sort((a, b) => a - b), bg = win[Math.floor(win.length * 0.9)];
    const thr = (bg + p[m]) / 2;
    if (bg - p[m] < 10) { k += T; continue; }        // too little contrast
    let l = m, r = m;
    while (l > lo && p[l - 1] < thr) l--;
    while (r < hi && p[r + 1] < thr) r++;
    if (l === lo || r === hi) { k = m + T; continue; } // line cut by the window/box edge
    const xl = (l - 1) + (p[l - 1] - thr) / (p[l - 1] - p[l]);
    const xr = r + (p[r] - thr) / (p[r] - p[r + 1]);
    let sw = 0, sx = 0; for (let i = l; i <= r; i++) { const wt = thr - p[i]; sw += wt; sx += i * wt; }
    const ci = sx / sw, i0 = Math.floor(ci);
    centres.push(u[i0] + (ci - i0) * (u[Math.min(i0 + 1, L - 1)] - u[i0]));
    widths.push((xr - xl) * (u[1] - u[0]));
    k = m + T;
  }
  if (centres.length < 2) return null;
  const n = centres.map((c) => Math.round((c - centres[0]) / T));
  const fit = fitLines(centres, n);
  const ws = widths.filter((_, i) => fit.keep[i]).sort((a, b) => a - b);
  return { theta, period: fit.per, off: fit.off, nmin: Math.min(...fit.n), nmax: Math.max(...fit.n),
           count: fit.n.length, rms: fit.rms, width: ws[Math.floor(ws.length / 2)] };
}


function cropGray(G, FW, x0, y0, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) out.set(G.subarray((y0 + y) * FW + x0, (y0 + y) * FW + x0 + w), y * w);
  return out;
}

// Strength of a repeating pattern in a 1-D profile: height of the first clear
// autocorrelation peak above the dip before it (about 2 for a clean pattern).
function periodicity(q, maxLag) {
  const L = q.length; let m = 0; for (const v of q) m += v; m /= L;
  let e = 0; const d = new Float64Array(L); for (let i = 0; i < L; i++) { d[i] = q[i] - m; e += d[i] * d[i]; }
  if (e / L < 40) return { score: 0, lag: 0 };         // flat: std < ~6 grey levels
  const r = new Float64Array(maxLag + 2);
  for (let l = 0; l <= maxLag + 1; l++) { let s = 0; for (let i = 0; i + l < L; i++) s += d[i] * d[i + l]; r[l] = (s / e) * (L / (L - l)); }
  let minV = 1, best = 0, lag = 0;
  for (let l = 2; l <= maxLag; l++) {
    minV = Math.min(minV, r[l]);
    if (l >= 6 && r[l] > r[l - 1] && r[l] >= r[l + 1] && r[l] - minV > best) { best = r[l] - minV; lag = l; }
  }
  return { score: best, lag };
}

// Find where in the picture a regular pattern is. Tiles that repeat both ways are
// "grid", tiles that repeat one way are "lines" (e.g. ruler marks). Returns the
// bounding box of the biggest connected group of such tiles, or null.
function autoRegion(G, FW, FH) {
  const B = 200, S = 100, TH = 0.9;
  const tiles = [];
  const starts = (n) => { const a = []; for (let v = 0; v + B <= n; v += S) a.push(v); if (a[a.length - 1] !== n - B) a.push(n - B); return a; };
  for (const y0 of starts(FH)) for (const x0 of starts(FW)) {
    const col = new Float64Array(B), row = new Float64Array(B);
    for (let y = 0; y < B; y++) { const o = (y0 + y) * FW + x0; for (let x = 0; x < B; x++) { const v = G[o + x]; col[x] += v; row[y] += v; } }
    const px = periodicity(col, B / 2), py = periodicity(row, B / 2);
    tiles.push({ x0, y0, gx: px.score > TH, gy: py.score > TH, lag: Math.max(px.lag, py.lag) });
  }
  const pick = (want) => {
    const good = tiles.filter(want);
    if (!good.length) return null;
    // biggest connected group (neighbouring tiles overlap by half)
    const seen = new Set(); let bestGroup = [];
    for (const t of good) {
      if (seen.has(t)) continue;
      const group = [t]; seen.add(t);
      for (let i = 0; i < group.length; i++) for (const u of good)
        if (!seen.has(u) && Math.abs(u.x0 - group[i].x0) <= S && Math.abs(u.y0 - group[i].y0) <= S) { seen.add(u); group.push(u); }
      if (group.length > bestGroup.length) bestGroup = group;
    }
    // grow by a quarter tile: pattern often continues a bit past the scored tiles,
    // and stray marks that sneak in are rejected by the line fit
    const g = B / 4;
    return [Math.max(0, Math.min(...bestGroup.map((t) => t.x0)) - g), Math.max(0, Math.min(...bestGroup.map((t) => t.y0)) - g),
            Math.min(FW, Math.max(...bestGroup.map((t) => t.x0 + B)) + g), Math.min(FH, Math.max(...bestGroup.map((t) => t.y0 + B)) + g)];
  };
  // Each direction gets its own area: vertical lines are looked for where the
  // picture repeats left-to-right, horizontal lines where it repeats top-to-bottom.
  const bx = pick((t) => t.gx), by = pick((t) => t.gy);
  return bx || by ? { bx, by } : null;
}

// Full detection on a grey frame G (FW x FH). box = [x0,y0,x1,y1] or null for
// automatic search. prevTilt (degrees) narrows the angle search when tracking live.
function detectPattern(G, FW, FH, box, prevTilt) {
  let bx = box, by = box;
  if (!box) {
    const r = autoRegion(G, FW, FH);
    if (!r) return { found: false, reason: "No grid or line pattern found in the picture." };
    ({ bx, by } = r);
  }
  const crop = (b) => {
    if (!b) return null;
    const [x0, y0, x1, y1] = b.map(Math.round), w = x1 - x0, h = y1 - y0;
    return w < 40 || h < 40 ? null : { g: cropGray(G, FW, x0, y0, w, h), w, h, region: [x0, y0, x1, y1] };
  };
  const cx = crop(bx), cy = crop(by);
  if (!cx && !cy) return { found: false, reason: "Area too small." };
  const rad = Math.PI / 180;
  // x-lines (vertical) are found by projecting onto the x axis, y-lines onto the y axis
  const sharp = (a, step) =>
    (cx ? variance(gridProfile(cx.g, cx.w, cx.h, a * rad, step).p) : 0) +
    (cy ? variance(gridProfile(cy.g, cy.w, cy.h, Math.PI / 2 + a * rad, step).p) : 0);
  const search = (from, to, by_, step) => { let best = from, bv = -1; for (let a = from; a <= to + 1e-9; a += by_) { const v = sharp(a, step); if (v > bv) { bv = v; best = a; } } return best; };
  const area = (cx ? cx.w * cx.h : 0) + (cy ? cy.w * cy.h : 0);
  const fast = area > 600000 ? 3 : 2;
  let a = prevTilt == null ? null : search(prevTilt - 2, prevTilt + 2, 0.25, fast);
  if (a == null || Math.abs(a - prevTilt) > 1.9) a = search(-15, 15, 0.5, fast);   // lost track: search everything
  a = search(a - 0.5, a + 0.5, 0.1, fast);
  a = search(a - 0.1, a + 0.1, 0.02, 1);
  const lines = (c, theta) => {
    if (!c) return null;
    const r = findLines(c.g, c.w, c.h, theta);
    return r && r.count >= 3 && r.rms < 1.5 ? { ...r, region: c.region } : null;
  };
  let X = lines(cx, a * rad), Y = lines(cy, Math.PI / 2 + a * rad);
  // A square grid has the same spacing both ways. If they disagree, one of them
  // latched onto something else: keep the direction with more lines.
  if (X && Y && Math.abs(X.period - Y.period) / ((X.period + Y.period) / 2) > 0.05) {
    if (X.count >= Y.count) Y = null; else X = null;
  }
  const region = [cx, cy].filter(Boolean).map((c) => c.region)
    .reduce((u, r) => [Math.min(u[0], r[0]), Math.min(u[1], r[1]), Math.max(u[2], r[2]), Math.max(u[3], r[3])]);
  if (!X && !Y) return { found: false, reason: "Pattern found, but not 3 clear lines in a row.", region };
  const axes = [X, Y].filter(Boolean);
  const period = axes.reduce((s, r) => s + r.period * r.count, 0) / axes.reduce((s, r) => s + r.count, 0);
  return {
    found: true, kind: X && Y ? "grid" : "lines", region, tilt: a, X, Y, period,
    diff: X && Y ? Math.abs(X.period - Y.period) / period : 0,
    width: axes.reduce((s, r) => s + r.width, 0) / axes.length,
    rms: Math.max(...axes.map((r) => r.rms)),
  };
}

function grayFromRGBA(d, n) {
  const G = new Float32Array(n);
  for (let i = 0; i < n; i++) G[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
  return G;
}

if (typeof module !== "undefined") module.exports = { detectPattern, autoRegion, grayFromRGBA };
