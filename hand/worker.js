// Heavy work for the hand tool: finding nails and cutting rings out of photos. Same maths as in the app.
'use strict';

// ---- Small neural network that marks fingernails ----

function readNet(buffer) {
  const d = new DataView(buffer);
  let at = 0;
  const int = () => { at += 4; return d.getInt32(at - 4); };
  const float = () => { at += 4; return d.getFloat32(at - 4); };
  if (int() !== 0x4E41494C) throw new Error('bad weights');
  return Array.from({ length: int() }, () => {
    const c = { inCh: int(), outCh: int(), k: int(), stride: int(), groups: int(), relu: int() === 1 };
    const scale = float();
    c.weight = new Float32Array(c.outCh * (c.inCh / c.groups) * c.k * c.k);
    for (let i = 0; i < c.weight.length; i++) { c.weight[i] = d.getInt16(at) * scale; at += 2; }
    c.bias = new Float32Array(c.outCh);
    for (let i = 0; i < c.outCh; i++) c.bias[i] = float();
    return c;
  });
}

const makeMap = (ch, w, h) => ({ ch, w, h, v: new Float32Array(ch * w * h) });

function convolve(c, x) {
  const s = c.stride, out = makeMap(c.outCh, Math.floor((x.w + s - 1) / s), Math.floor((x.h + s - 1) / s));
  const per = c.inCh / c.groups, pad = c.k >> 1, src = x.v, dst = out.v, size = out.w * out.h;
  for (let o = 0; o < c.outCh; o++) {
    const base = o * size;
    dst.fill(c.bias[o], base, base + size);
    const first = c.groups === 1 ? 0 : o * per;
    for (let i = 0; i < per; i++) {
      const plane = (first + i) * x.w * x.h;
      for (let ky = 0; ky < c.k; ky++) for (let kx = 0; kx < c.k; kx++) {
        const weight = c.weight[((o * per + i) * c.k + ky) * c.k + kx];
        if (!weight) continue;
        const dx = kx - pad, from = dx < 0 ? 1 : 0;
        let to = out.w;
        while (to > 0 && (to - 1) * s + dx >= x.w) to--;
        for (let oy = 0; oy < out.h; oy++) {
          const iy = oy * s + ky - pad;
          if (iy < 0 || iy >= x.h) continue;
          let p = plane + iy * x.w + from * s + dx, q = base + oy * out.w + from;
          const end = base + oy * out.w + to;
          for (; q < end; q++, p += s) dst[q] += src[p] * weight;
        }
      }
    }
    if (c.relu) for (let p = base; p < base + size; p++) if (dst[p] < 0) dst[p] = 0;
  }
  return out;
}

function runNet(net, rgb) {
  let at = 0;
  const conv = (x) => convolve(net[at++], x);
  const block = (x) => {
    const stride = net[at].stride, y = conv(conv(x));
    if (y.ch === x.ch && stride === 1) for (let i = 0; i < y.v.length; i++) y.v[i] += x.v[i];
    return y;
  };
  const upAndAdd = (x, skip) => {
    const out = makeMap(skip.ch, skip.w, skip.h);
    for (let c = 0, o = 0; c < out.ch; c++) for (let y = 0; y < out.h; y++) {
      const row = (c * x.h + (y >> 1)) * x.w;
      for (let px = 0; px < out.w; px++, o++) out.v[o] = x.v[row + (px >> 1)] + skip.v[o];
    }
    return out;
  };
  const s0 = conv(rgb), s1 = block(block(s0)), s2 = block(block(s1)), s3 = block(block(block(s2)));
  let x = block(block(block(s3)));
  for (const skip of [s3, s2, s1]) x = block(upAndAdd(conv(x), skip));
  return conv(conv(upAndAdd(conv(x), s0)));
}

// ---- Nails in picture pixels; angle points to the fingertip ----

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function nailHas(n, x, y, margin = 1.25) {
  const dx = x - n.cx, dy = y - n.cy, c = Math.cos(n.angle), s = Math.sin(n.angle);
  return Math.abs(dx * c + dy * s) <= n.length / 2 * margin && Math.abs(dy * c - dx * s) <= n.width / 2 * margin;
}

function samplePart(px, w, h, left, top, step, nw, nh) {
  const map = makeMap(3, nw, nh), n = clamp(Math.ceil(step), 1, 8), size = nw * nh, q = 1 / (n * n * 127.5);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    let r = 0, g = 0, b = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      const fx = left + (x + (sx + 0.5) / n) * step - 0.5, fy = top + (y + (sy + 0.5) / n) * step - 0.5;
      if (fx < -1 || fy < -1 || fx > w || fy > h) { r += 127; g += 127; b += 127; continue; }
      const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
      const xa = clamp(x0, 0, w - 1), xb = clamp(x0 + 1, 0, w - 1), ya = clamp(y0, 0, h - 1) * w, yb = clamp(y0 + 1, 0, h - 1) * w;
      const a = (ya + xa) * 4, c = (ya + xb) * 4, d = (yb + xa) * 4, e = (yb + xb) * 4;
      const ka = (1 - ax) * (1 - ay), kc = ax * (1 - ay), kd = (1 - ax) * ay, ke = ax * ay;
      r += px[a] * ka + px[c] * kc + px[d] * kd + px[e] * ke;
      g += px[a + 1] * ka + px[c + 1] * kc + px[d + 1] * kd + px[e + 1] * ke;
      b += px[a + 2] * ka + px[c + 2] * kc + px[d + 2] * kd + px[e + 2] * ke;
    }
    const p = y * nw + x;
    map.v[p] = r * q - 1; map.v[size + p] = g * q - 1; map.v[2 * size + p] = b * q - 1;
  }
  return map;
}

function measureNail(points, out, size) {
  let dx = 0, dy = 0, score = 0;
  for (const p of points) {
    const s = Math.min(out.v[p], 4);
    score += s; dx += out.v[size + p] * s; dy += out.v[2 * size + p] * s;
  }
  if (score / points.length < 1.5 || Math.hypot(dx, dy) < 1e-3) return null;
  const angle = Math.atan2(dy, dx), c = Math.cos(angle), s = Math.sin(angle);
  const along = Float32Array.from(points, p => p % out.w * c + Math.floor(p / out.w) * s).sort();
  const across = Float32Array.from(points, p => -(p % out.w) * s + Math.floor(p / out.w) * c).sort();
  const cut = Math.floor(points.length / 60), last = points.length - 1 - cut;
  const ma = (along[cut] + along[last]) / 2, mb = (across[cut] + across[last]) / 2;
  // Half a pixel to the middle of the cell
  return {
    cx: ma * c - mb * s + 0.5, cy: ma * s + mb * c + 0.5, angle,
    length: along[last] - along[cut] + 1, width: across[last] - across[cut] + 1, score,
  };
}

function netPieces(out) {
  const w = out.w, size = w * out.h, seen = new Uint8Array(size), stack = new Int32Array(size), result = [];
  for (let i = 0; i < size; i++) if (out.v[i] <= 0) seen[i] = 1;
  for (let start = 0; start < size; start++) {
    if (seen[start]) continue;
    let top = 0;
    const points = [], visit = (q) => { if (!seen[q]) { seen[q] = 1; stack[top++] = q; } };
    visit(start);
    while (top) {
      const p = stack[--top], x = p % w;
      points.push(p);
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < size - w) visit(p + w);
    }
    if (points.length < 12) continue;
    const nail = measureNail(points, out, size);
    if (nail) result.push(nail);
  }
  return result;
}

/** First in the whole picture, then again closer up around what was found. hint: left, top, right, bottom. */
function findNails(net, px, w, h, hint) {
  const look = (box, side) => {
    const bw = box[2] - box[0], bh = box[3] - box[1], k = side / Math.max(bw, bh);
    const fit = (v) => Math.max(1, Math.ceil(v * k / 32 - 0.01)) * 32;
    return netPieces(runNet(net, samplePart(px, w, h, box[0], box[1], 1 / k, fit(bw), fit(bh)))).map(n => ({
      ...n, cx: box[0] + n.cx * 2 / k, cy: box[1] + n.cy * 2 / k, length: n.length * 2 / k, width: n.width * 2 / k,
    }));
  };
  let found = look([0, 0, w, h], 384), box = hint;
  if (found.length) {
    const pad = Math.max(...found.map(n => Math.max(n.length, n.width))) * 1.6;
    box = [
      Math.max(0, Math.min(...found.map(n => n.cx)) - pad), Math.max(0, Math.min(...found.map(n => n.cy)) - pad),
      Math.min(w, Math.max(...found.map(n => n.cx)) + pad), Math.min(h, Math.max(...found.map(n => n.cy)) + pad),
    ];
  }
  if (box && Math.max(box[2] - box[0], box[3] - box[1]) < Math.max(w, h) * 0.75) {
    const closer = look(box, 384);
    if (closer.length >= found.length) found = closer;
  }
  // Each nail once more on its own: the outline gets exact
  const exact = found.map(f => {
    const r = Math.max(f.length, f.width) * 1.8;
    const best = look([f.cx - r, f.cy - r, f.cx + r, f.cy + r], 160).filter(n => nailHas(n, f.cx, f.cy)).sort((a, b) => b.score - a.score)[0];
    return best && best.length >= f.length * 0.6 && best.length <= f.length * 1.7 ? best : f;
  });
  const result = [];
  for (const f of exact.sort((a, b) => b.score - a.score)) {
    if (!result.some(n => Math.hypot(n.cx - f.cx, n.cy - f.cy) < Math.min(n.width, f.width) * 0.6)) result.push(f);
  }
  // Specks: much smaller than the other nails on the photo
  const areas = result.map(n => n.length * n.width).sort((a, b) => a - b), usual = areas.length ? areas[Math.floor(areas.length * 2 / 3)] : 0;
  return result.filter(n => n.length * n.width > usual * 0.17).slice(0, 20);
}

/** Quick look at each fingertip for the live camera. A finger is the tip, its direction and the length of the last joint. */
function lookAtFingers(net, px, w, h, fingers) {
  return fingers.map(f => {
    const c = Math.cos(f.angle), s = Math.sin(f.angle), r = f.len * 1.25, k = 128 / (2 * r);
    const left = f.x + c * f.len * 0.1 - r, top = f.y + s * f.len * 0.1 - r;
    const seen = netPieces(runNet(net, samplePart(px, w, h, left, top, 1 / k, 128, 128)))
      .map(n => ({ ...n, cx: left + n.cx * 2 / k, cy: top + n.cy * 2 / k, length: n.length * 2 / k, width: n.width * 2 / k }))
      .filter(n => Math.hypot(n.cx - f.x, n.cy - f.y) < f.len * 0.75 && Math.cos(n.angle - f.angle) > 0.5
        && n.width > f.len * 0.2 && n.width < f.len * 1.1);
    const best = Math.max(0, ...seen.map(n => n.score));
    // The nail of the next finger may peek into the window
    return seen.filter(n => n.score > best * 0.4).sort((a, b) => Math.hypot(a.cx - f.x, a.cy - f.y) - Math.hypot(b.cx - f.x, b.cy - f.y))[0] || null;
  });
}

// ---- Rings: remove the background, level the band, stone on top ----

function cutRing(px, w, h, maxSide) {
  const size = w * h, R = (p) => px[p * 4], G = (p) => px[p * 4 + 1], B = (p) => px[p * 4 + 2], A = (p) => px[p * 4 + 3];
  const border = [];
  for (let p = 0; p < size; p++) { const x = p % w; if (x < 2 || x >= w - 2 || p < 2 * w || p >= size - 2 * w) border.push(p); }
  const clear = border.filter(p => A(p) < 40).length > border.length * 0.4;
  const near = (p, visit) => {
    const x = p % w;
    if (x > 0) visit(p - 1);
    if (x < w - 1) visit(p + 1);
    if (p >= w) visit(p - w);
    if (p < size - w) visit(p + w);
  };
  const component = (start, seen, accept) => {
    const list = [start];
    seen[start] = 1;
    for (let i = 0; i < list.length; i++) near(list[i], q => { if (!seen[q] && accept(q)) { seen[q] = 1; list.push(q); } });
    return list;
  };
  const groups = new Map();
  for (const p of border) {
    const key = (R(p) >> 4 << 8) | (G(p) >> 4 << 4) | (B(p) >> 4);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const main = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  const mean = (f) => Math.floor(main.reduce((s, p) => s + f(p), 0) / main.length);
  const bg = [mean(R), mean(G), mean(B)];
  const toBg = (p) => Math.floor(Math.hypot(R(p) - bg[0], G(p) - bg[1], B(p) - bg[2]));
  const luma = (r, g, b) => (r * 77 + g * 150 + b * 29) >> 8;
  const tint = (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b);

  const otsu = (values) => {
    const hist = new Float64Array(442);
    let sum = 0, n = 0;
    for (const v of values) { hist[Math.min(441, v)]++; sum += v; n++; }
    let n0 = 0, s0 = 0, best = 0, bestVar = -1;
    for (let t = 0; t < 442; t++) {
      n0 += hist[t]; s0 += t * hist[t];
      const n1 = n - n0;
      if (!n0 || !n1) continue;
      const d = s0 / n0 - (sum - s0) / n1, v = n0 * n1 * d * d;
      if (v > bestVar) { bestVar = v; best = t; }
    }
    return best;
  };

  const findObject = () => {
    const dist = new Int32Array(size);
    for (let p = 0; p < size; p++) dist[p] = toBg(p);
    const closest = border.map(p => dist[p]).sort((a, b) => a - b).slice(0, Math.max(1, Math.floor(border.length * 0.7)));
    const spread = closest[Math.floor(closest.length * 0.9)];
    // Even studio background: keep the limit low, silver is almost white. Cloth: split folds from metal
    const plain = spread <= 14 && border.filter(p => dist[p] <= spread + 6).length >= border.length * 0.8;
    let limit = Math.max(9, spread + 6);
    if (!plain) {
      const bgTint = tint(...bg);
      for (let p = 0; p < size; p++) dist[p] += Math.abs(tint(R(p), G(p), B(p)) - bgTint);
      const first = otsu(dist);
      limit = clamp(otsu(dist.filter(v => v > first)), spread, Math.max(spread, 70));
    }
    const back = new Uint8Array(size);
    let filled = 0;
    for (const p of border) if (!back[p] && dist[p] <= limit) filled += component(p, back, q => dist[q] <= limit).length;
    if (filled < size * 0.05) return null;
    // Finger opening: a large enclosed piece of the same background
    const seen = back.slice();
    for (let p = 0; p < size; p++) {
      if (seen[p] || dist[p] > limit) continue;
      const piece = component(p, seen, q => dist[q] <= limit);
      if (piece.length >= size * 0.01) for (const q of piece) back[q] = 1;
    }
    // Shadows and folds fade in gradually, metal starts with a jump: follow small steps of shade
    const step = clamp(Math.floor(1200 / Math.max(w, h)), 2, 5), bgLum = Math.max(1, luma(...bg));
    const fits = (p) => {
      if (!plain) return dist[p] <= 100;
      const lum = luma(R(p), G(p), B(p));
      if (lum < bgLum * 0.3 || lum > bgLum) return false;
      const k = lum / bgLum;
      return Math.abs(R(p) - bg[0] * k) + Math.abs(G(p) - bg[1] * k) + Math.abs(B(p) - bg[2] * k) <= 18;
    };
    const queue = [];
    for (let p = 0; p < size; p++) if (back[p]) queue.push(p);
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      near(p, q => {
        if (back[q] || Math.floor(Math.hypot(R(p) - R(q), G(p) - G(q), B(p) - B(q))) > step || !fits(q)) return;
        back[q] = 1;
        queue.push(q);
      });
    }
    return queue.length > size * 0.15 ? back.map(v => 1 - v) : null;
  };

  let mask;
  if (clear) { mask = new Uint8Array(size); for (let p = 0; p < size; p++) mask[p] = A(p) > 40 ? 1 : 0; } else mask = findObject();
  if (!mask) return null;

  // Drop specks and leftovers of the background
  const seen = mask.map(v => 1 - v), parts = [];
  for (let p = 0; p < size; p++) if (!seen[p]) {
    const list = component(p, seen, () => true);
    parts.push({ list, weight: list.reduce((s, q) => s + toBg(q), 0), edge: list.some(q => q % w === 0 || q % w === w - 1 || q < w || q >= size - w) });
  }
  if (parts.length) {
    const top = parts.reduce((a, b) => (b.weight > a.weight ? b : a));
    for (const part of parts) if (part.weight < top.weight * 0.05 || (!top.edge && part.edge)) for (const p of part.list) mask[p] = 0;
  }
  if (mask.reduce((a, b) => a + b, 0) < size * 0.01) return null;

  const alpha = new Uint8Array(size);
  for (let p = 0; p < size; p++) {
    if (!mask[p]) continue;
    if (clear) { alpha[p] = A(p); continue; }
    const x = p % w, y = Math.floor(p / w);
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const qx = x + dx, qy = y + dy;
      if (qx < 0 || qy < 0 || qx >= w || qy >= h || mask[qy * w + qx]) n++;
    }
    alpha[p] = n * 255 / 9;
  }

  // Turn so that the band lies across the finger
  const angle = levelAngle(mask, w, h), c = Math.cos(angle), s = Math.sin(angle);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let p = 0; p < size; p++) if (mask[p]) {
    const x = p % w, y = Math.floor(p / w), rx = x * c - y * s, ry = x * s + y * c;
    x0 = Math.min(x0, rx); x1 = Math.max(x1, rx); y0 = Math.min(y0, ry); y1 = Math.max(y1, ry);
  }
  const k = Math.min(1, maxSide / Math.max(x1 - x0 + 1, y1 - y0 + 1));
  const ow = Math.max(1, Math.round((x1 - x0 + 1) * k)) + 2, oh = Math.max(1, Math.round((y1 - y0 + 1) * k)) + 2;
  const out = new Uint8ClampedArray(ow * oh * 4), n = k < 0.75 ? 2 : 1;
  for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
    let a = 0, r = 0, g = 0, b = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      const rx = (ox - 1 + (sx + 0.5) / n) / k - 0.5 + x0, ry = (oy - 1 + (sy + 0.5) / n) / k - 0.5 + y0;
      const fx = rx * c + ry * s, fy = -rx * s + ry * c, ix = Math.floor(fx), iy = Math.floor(fy);
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const qx = ix + dx, qy = iy + dy;
        if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
        const q = qy * w + qx, part = (1 - Math.abs(fx - qx)) * (1 - Math.abs(fy - qy)) * alpha[q];
        a += part; r += part * R(q); g += part * G(q); b += part * B(q);
      }
    }
    if (a < 1) continue;
    const o = (oy * ow + ox) * 4;
    out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / (n * n);
  }
  return { px: out, w: ow, h: oh };
}

function levelAngle(mask, w, h) {
  const size = w * h;
  let n = 0, mx = 0, my = 0;
  for (let p = 0; p < size; p++) if (mask[p]) { n++; mx += p % w; my += Math.floor(p / w); }
  mx /= n; my /= n;
  // The outline filled per row and column: the opening must not affect the shape
  const filled = new Uint8Array(size);
  for (let y = 0; y < h; y++) {
    let a = 0, b = w - 1;
    while (a < w && !mask[y * w + a]) a++;
    if (a === w) continue;
    while (!mask[y * w + b]) b--;
    filled.fill(1, y * w + a, y * w + b + 1);
  }
  for (let x = 0; x < w; x++) {
    let a = 0, b = h - 1;
    while (a < h && !mask[a * w + x]) a++;
    while (b >= 0 && !mask[b * w + x]) b--;
    for (let y = 0; y < h; y++) if (y < a || y > b) filled[y * w + x] = 0;
  }
  let m = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
  for (let p = 0; p < size; p++) if (filled[p]) { m++; cx += p % w; cy += Math.floor(p / w); }
  cx /= m; cy /= m;
  for (let p = 0; p < size; p++) if (filled[p]) {
    const dx = p % w - cx, dy = Math.floor(p / w) - cy;
    xx += dx * dx; yy += dy * dy; xy += dx * dy;
  }
  const root = Math.sqrt((xx - yy) ** 2 + 4 * xy * xy), stretch = Math.sqrt((xx + yy + root) / Math.max(1, xx + yy - root));
  const axis = 0.5 * Math.atan2(2 * xy, xx - yy), shift = Math.hypot(mx - cx, my - cy) / Math.sqrt(m), up = Math.atan2(my - cy, mx - cx);
  let turn = 0;
  if (shift > 0.05) {
    // A clear stone: put it on top unless the photo is laid out differently
    let a = -Math.PI / 2 - up;
    if (a < -Math.PI) a += 2 * Math.PI;
    if (Math.abs(a) < Math.PI / 3) turn = a;
  } else if (stretch > 1.15 && Math.abs(axis) < Math.PI * 0.28) turn = -axis;
  // Seen from above, the near side of the band is at the bottom and must look at the fingertip
  const nearSideDown = shift > 0.01 && Math.sin(up + turn) > 0.7 && stretch > 1.15 && Math.abs(axis) < Math.PI / 4;
  return nearSideDown ? turn + Math.PI : turn;
}

/** Where the band is and which pixels lie in front of the finger. holeAspect is 0 when the opening isn't visible. */
function ringShape(px, w, h) {
  const size = w * h, open = new Int32Array(size), stack = new Int32Array(size), holeTop = new Int32Array(w).fill(h);
  const solid = (p) => px[p * 4 + 3] > 60;
  for (let p = 0; p < size; p++) open[p] = px[p * 4 + 3] < 60 ? 0 : -1;
  const fill = (start, mark) => {
    let top = 0, n = 0;
    const visit = (p) => { if (open[p] === 0) { open[p] = mark; n++; stack[top++] = p; } };
    visit(start);
    while (top) {
      const p = stack[--top], x = p % w;
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < size - w) visit(p + w);
    }
    return n;
  };
  for (let x = 0; x < w; x++) { fill(x, 1); fill(size - w + x, 1); }
  for (let y = 0; y < h; y++) { fill(y * w, 1); fill(y * w + w - 1, 1); }
  let hole = 0, holeSize = 0, mark = 1;
  for (let p = 0; p < size; p++) if (open[p] === 0) { const n = fill(p, ++mark); if (n > holeSize) { hole = mark; holeSize = n; } }
  const left = [], right = [];
  for (let y = 0; y < h; y++) {
    let a = 0, b = w - 1;
    while (a < w && !solid(y * w + a)) a++;
    while (b >= 0 && !solid(y * w + b)) b--;
    left.push(a); right.push(b);
  }
  let from = 0, to = h - 1, holeWidth = 0, aspect = 0;
  if (holeSize > size * 0.02) {
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let p = 0; p < size; p++) if (open[p] === hole) {
      const x = p % w, y = Math.floor(p / w);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      holeTop[x] = Math.min(holeTop[x], y);
    }
    holeWidth = x1 - x0 + 1; from = y0; to = y1; aspect = (y1 - y0 + 1) / holeWidth;
  }
  const rows = Array.from({ length: to - from + 1 }, (_, i) => from + i), span = (y) => right[y] - left[y] + 1;
  const widest = Math.max(1, ...rows.map(span)), wide = rows.filter(y => span(y) >= widest * 0.98), row = wide[wide.length >> 1];
  return {
    centerX: (left[row] + right[row] + 1) / 2, pivotY: aspect ? row + 0.5 : h / 2,
    bandWidth: Math.max(widest * 0.85, (widest + holeWidth) / 2), holeAspect: aspect, holeTop,
  };
}

/** The picture as it lies on a finger: only the part in front of it, band ends fade out. */
function wornRing(px, w, h) {
  const shape = ringShape(px, w, h);
  if (shape.holeAspect) {
    const fade = shape.bandWidth * 0.15;
    for (let y = 0; y < h; y++) {
      const keep = clamp(1 - (y - shape.pivotY) / fade, 0, 1);
      for (let x = 0; x < w; x++) px[(y * w + x) * 4 + 3] = y >= shape.holeTop[x] ? 0 : px[(y * w + x) * 4 + 3] * keep;
    }
  }
  delete shape.holeTop;
  return shape;
}

let net = null;
const loadNet = () => (net = net || fetch('nails.bin').then(r => { if (!r.ok) throw new Error('no weights'); return r.arrayBuffer(); }).then(readNet).catch(e => { net = null; throw e; }));

self.onmessage = async ({ data }) => {
  const { id, kind, px, w, h } = data;
  try {
    let result = null;
    if (kind === 'nails') result = findNails(await loadNet(), px, w, h, data.hint);
    else if (kind === 'fingers') result = lookAtFingers(await loadNet(), px, w, h, data.fingers);
    else {
      const ring = kind === 'ring' ? cutRing(px, w, h, 512) : { px, w, h };
      if (ring) {
        const whole = ring.px.slice(), shape = wornRing(ring.px, ring.w, ring.h);
        result = { whole, front: ring.px, w: ring.w, h: ring.h, shape };
      }
    }
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String(e && e.message || e) });
  }
};
