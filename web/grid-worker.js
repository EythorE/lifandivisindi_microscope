"use strict";
// Runs pattern detection off the main thread so the page stays smooth.
importScripts("/static/grid.js");
let canvas = null;
self.onmessage = async ({ data }) => {
  const { id, bitmap, box, prevTilt } = data;
  try {
    const w = bitmap.width, h = bitmap.height;
    if (!canvas || canvas.width !== w || canvas.height !== h) canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0); bitmap.close();
    const G = grayFromRGBA(ctx.getImageData(0, 0, w, h).data, w * h);
    const t = performance.now();
    const result = detectPattern(G, w, h, box, prevTilt);
    result.ms = performance.now() - t;
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, result: { found: false, reason: "Error: " + err.message } });
  }
};
