/* Mapsmith - core logic (no DOM). Works in the browser and in node (see test/).
 * Copyright (c) 2026 Delaybrain. SPDX-License-Identifier: GPL-3.0-or-later (see LICENSE in the repository root).
 *
 * Map detection:
 *  - Delphi map directory (PowerPC):
 *      2D entry [nx ny 0 0][X ptr][Y ptr][Z ptr], 1D entry [n 0 0 0][X ptr][Z ptr]
 *  - Inline axes (Bosch style, checked on EDC16 / EDC17 / MED17 files):
 *      layout A [nx][X..][ny][Y..][Z..]   layout B [nx][ny][X..][Y..][Z..]   1D [n][X..][Z..]
 *      16-bit words. Axes strictly increasing (unused end points repeat the last value),
 *      data must be smooth. Data stored column by column is shown transposed.
 *  - Manual definitions.
 * Values are 16-bit words, row-major: Z[row * nx + col], rows = Y axis, columns = X axis.
 *
 * A "copy" is {at, from, to}: map cells from..to (inclusive) are stored back to back from `at`.
 */
(function (root) {
  'use strict';
  const ECU = {};

  ECU.hex = (n, w) => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(w || 0, '0');
  ECU.parseHex = (s) => {
    if (s == null) return NaN;
    s = String(s).trim();
    if (!s) return NaN;
    return /^0x/i.test(s) || /[a-f]/i.test(s) ? parseInt(s.replace(/^0x/i, ''), 16) : parseInt(s, 10);
  };

  ECU.reader = function (buf, le) {
    return {
      le: !!le,
      u16: le ? (o) => buf[o] | (buf[o + 1] << 8) : (o) => (buf[o] << 8) | buf[o + 1],
      s16(o) { const v = this.u16(o); return v >= 0x8000 ? v - 0x10000 : v; },
      u32: le
        ? (o) => (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)) >>> 0
        : (o) => ((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0,
    };
  };

  ECU.write16 = function (buf, o, v, le) {
    v &= 0xffff;
    if (le) { buf[o] = v & 0xff; buf[o + 1] = v >> 8; } else { buf[o] = v >> 8; buf[o + 1] = v & 0xff; }
  };

  // 'u' or 's' if the n words at o form an axis (unsigned or signed), else null.
  // strict: strictly increasing over all n words.
  // lenient (directory mode): the first n-2 words non-decreasing (some axes end with unused
  // filler entries), last > first, at most half of the words 0xFFFF (erased flash).
  function axisKind(r, o, n, strict) {
    let ff = 0;
    for (let i = 0; i < n; i++) if (r.u16(o + 2 * i) === 0xffff) ff++;
    // both readings are tried; the one that rises over more words wins (-200 … 20 read unsigned
    // is 65336 … 65526 and then 10, 20, which would pass as an unsigned axis with two filler words)
    let best = null, bestLen = 0;
    for (const kind of ['u', 's']) {
      const get = kind === 'u' ? (k) => r.u16(k) : (k) => r.s16(k);
      let len = 1, prev = get(o);
      const first = prev;
      for (let i = 1; i < n; i++) {
        const v = get(o + 2 * i);
        if (strict ? v <= prev : v < prev) break;
        prev = v; len++;
      }
      if (prev <= first) continue;
      if (strict) { if (len === n && ff === 0) return kind; continue; }
      if (len >= Math.max(2, n - 2) && ff * 2 <= n && len > bestLen) { best = kind; bestLen = len; }
    }
    return best;
  }
  ECU.axisKind = axisKind;

  const overlaps = (a, al, b, bl) => a < b + bl && b < a + al;
  ECU.overlaps = overlaps;

  // 16-bit values that only make sense as signed numbers: some just below 65536 (= small negative), none in the
  // middle range. 65535 alone does not count (often "no limit"); a map of only high values must reach -8192 … -1.
  ECU.looksSigned = function (v) {
    let hi = 0, mid = 0, lo = 0, ffff = 0, max = 0;
    for (const x of v) { if (x >= 0xC000) { hi++; if (x === 0xffff) ffff++; } else if (x >= 0x4000) mid++; else lo++; if (x > max) max = x; }
    if (!hi || mid || hi === ffff) return false;
    return lo > 0 || max >= 0xE000;
  };

  /* ---------- Delphi directory ---------- */
  ECU.detectDelphi = function (buf, opt) {
    opt = opt || {};
    const r = ECU.reader(buf, opt.le), N = buf.length, base = opt.base || 0;
    const fits = (p, bytes) => { const o = p - base; return o >= 0 && o + bytes <= N && (o & 1) === 0; };
    const cands = [];
    for (let o = 0; o + 12 <= N; o += 4) {
      if (buf[o + 2] || buf[o + 3]) continue;
      const nx = buf[o], ny = buf[o + 1];
      if (nx < 2 || nx > 64) continue;
      if (ny >= 2 && ny <= 64 && o + 16 <= N) {
        const X = r.u32(o + 4), Y = r.u32(o + 8), Z = r.u32(o + 12);
        if (!fits(X, 2 * nx) || !fits(Y, 2 * ny) || !fits(Z, 2 * nx * ny)) continue;
        const x = X - base, y = Y - base, z = Z - base;
        if (overlaps(o, 16, z, 2 * nx * ny) || overlaps(o, 16, x, 2 * nx) || overlaps(o, 16, y, 2 * ny)) continue;
        if (x === z || y === z) continue;                       // an axis is never the value array itself
        const xs = axisKind(r, x, nx), ys = axisKind(r, y, ny);
        if (!xs || !ys) continue;
        cands.push({ desc: o, dlen: 16, type: '2D', nx, ny, X: x, Y: y, Z: z, xs, ys });
      } else if (ny === 0) {
        const X = r.u32(o + 4), Z = r.u32(o + 8);
        if (!fits(X, 2 * nx) || !fits(Z, 2 * nx)) continue;
        const x = X - base, z = Z - base;
        if (overlaps(o, 12, z, 2 * nx) || overlaps(o, 12, x, 2 * nx) || x === z) continue;
        const xs = axisKind(r, x, nx);
        if (!xs) continue;
        cands.push({ desc: o, dlen: 12, type: '1D', nx, ny: 1, X: x, Y: null, Z: z, xs, ys: null });
      }
    }
    // Keep dense clusters only (the real directory), drop isolated look-alikes.
    const clusters = [];
    let cur = [];
    for (const c of cands) {
      if (cur.length && c.desc - (cur[cur.length - 1].desc + cur[cur.length - 1].dlen) > 4096) { clusters.push(cur); cur = []; }
      cur.push(c);
    }
    if (cur.length) clusters.push(cur);
    const maps = [];
    let end = -1;
    for (const cl of clusters) {
      if (cl.length < 8) continue;
      // a real directory is a packed table: most entries follow each other with at most a few bytes between them
      // (median gap 0 to 4 in the files we know). Look-alikes in other files lie hundreds of bytes apart.
      const gaps = cl.slice(1).map((c, i) => c.desc - (cl[i].desc + cl[i].dlen)).sort((p, q) => p - q);
      if (gaps[gaps.length >> 1] > 8) continue;
      if (new Set(cl.map((c) => c.Z)).size < cl.length * 0.3) continue;   // most entries have their own values (a few may share)
      // Entries whose data would sit inside the directory itself are look-alikes.
      const lo = cl[0].desc, hi = cl[cl.length - 1].desc + cl[cl.length - 1].dlen;
      const inDir = (p) => p != null && p >= lo && p < hi;
      for (const c of cl) {
        if (c.desc < end || inDir(c.X) || inDir(c.Y) || inDir(c.Z)) continue;
        end = c.desc + c.dlen;
        maps.push(c);
      }
    }
    maps.forEach((m, i) => { m.idx = i; m.id = 'd' + m.desc.toString(16); m.src = 'delphi'; if (ECU.looksSigned(ECU.values(buf, m, false, opt.le))) m.sg = 1; });
    const info = maps.length
      ? { kind: 'Delphi map directory', from: maps[0].desc, to: maps[maps.length - 1].desc, count: maps.length }
      : null;
    return { maps, info };
  };

  /* ---------- Inline axes (Bosch style) ---------- */
  // Bosch axes: strictly increasing, unused points at the end filled with the last value.
  // two: also accept a 2-point axis (both points rising), used only near confirmed maps
  function axisPadded(r, o, n, two) {
    for (const kind of ['u', 's']) {
      const get = kind === 'u' ? (k) => r.u16(k) : (k) => r.s16(k);
      let k = 1, prev = get(o), bad = false;
      if (r.u16(o) === 0xffff) continue;
      while (k < n) { const v = get(o + 2 * k); if (v <= prev) break; if (r.u16(o + 2 * k) === 0xffff) { bad = true; break; } prev = v; k++; }
      if (bad || (k < Math.max(3, Math.ceil(n / 2)) && !(two && n === 2 && k === 2))) continue;
      let tail = true;
      for (let i = k; i < n; i++) if (get(o + 2 * i) !== prev) { tail = false; break; }
      if (tail) return kind;
    }
    return null;
  }
  ECU.axisPadded = axisPadded;

  // Smoothness of a table: mean |difference| between neighbours relative to the value range.
  // Real maps change gradually (well below 0.2); program code or text looks random (about 0.33).
  // fast = which axis varies fastest in memory: 'x' (first axis, row by row) or 'y' (column by column).
  function roughness(r, z, nx, ny, fast, signed) {
    let lo = Infinity, hi = -Infinity, sum = 0, cnt = 0;
    const get = signed ? (o) => r.s16(o) : (o) => r.u16(o);
    for (let k = 0; k < nx * ny; k++) { const v = get(z + 2 * k); if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi === lo) return { rough: 0, constant: true, lo, hi };
    const at = fast === 'y' ? (i, j) => get(z + 2 * (i * ny + j)) : (i, j) => get(z + 2 * (j * nx + i));
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v = at(i, j);
        if (i + 1 < nx) { sum += Math.abs(at(i + 1, j) - v); cnt++; }
        if (j + 1 < ny) { sum += Math.abs(at(i, j + 1) - v); cnt++; }
      }
    }
    return { rough: sum / cnt / (hi - lo), constant: false, lo, hi };
  }
  ECU.roughness = roughness;

  ECU.detectInline = function (buf, opt) {
    opt = opt || {};
    const r = ECU.reader(buf, opt.le), N = buf.length;
    const MAX = 64;
    const avoid = opt.avoid || [];               // [start, length] regions already known (e.g. directory maps)
    const free = (a, l) => !avoid.some(([s, n]) => overlaps(a, l, s, n));
    // Data check; for 2D both memory orders are tried and the smoother one wins.
    // strict: roughness <= 0.2. relaxed (only near confirmed maps): <= 0.45, or every row of the
    // fast direction monotone (short curves are never "smooth" by the roughness measure).
    const dataOk = (z, nx, ny, relaxed) => {
      if (z + 2 * nx * ny > N) return null;
      let ff = 0;
      for (let k = 0; k < nx * ny; k++) if (r.u16(z + 2 * k) === 0xffff) ff++;
      if (ff * 4 > nx * ny) return null;          // erased flash
      const qx = roughness(r, z, nx, ny, 'x');
      if (qx.constant) return Object.assign(qx, { fast: 'x' });
      // try both memory orders, unsigned and signed (maps that cross zero look rough as unsigned)
      let best = Object.assign(qx, { fast: 'x', sg: false });
      for (const [fast, sg] of [['y', false], ['x', true], ['y', true]]) {
        if (fast === 'y' && ny < 2) continue;
        const q = roughness(r, z, nx, ny, fast, sg);
        if (q.rough < best.rough - 1e-9) best = Object.assign(q, { fast, sg });
      }
      if (best.rough <= 0.2) return best;
      if (!relaxed) return null;
      if (best.rough <= 0.45) return best;
      return monotoneRows(z, nx, ny) ? Object.assign(best, { fast: 'x' }) : null;
    };
    const monotoneRows = (z, nx, ny) => {
      for (let j = 0; j < ny; j++) {
        let up = true, down = true;
        for (let i = 1; i < nx; i++) {
          const d = r.u16(z + 2 * (j * nx + i)) - r.u16(z + 2 * (j * nx + i - 1));
          if (d < 0) up = false; if (d > 0) down = false;
        }
        if (!up && !down) return false;
      }
      return true;
    };
    const tryAt = (o, relaxed) => {
      const MIN = relaxed ? 2 : 3, MIN1 = relaxed ? 3 : 4;
      let m = null;
      const a = r.u16(o);
      if (a >= MIN && a <= MAX) {
        const nx = a;
        const xa = o + 2;
        // layout A: [nx][X][ny][Y][Z]
        if (xa + 2 * nx + 2 <= N && axisPadded(r, xa, nx, relaxed)) {
          const ny = r.u16(xa + 2 * nx), ya = xa + 2 * nx + 2;
          if (ny >= MIN && ny <= MAX && ya + 2 * ny <= N && axisPadded(r, ya, ny, relaxed)) {
            const q = dataOk(ya + 2 * ny, nx, ny, relaxed);
            if (q) m = { type: '2D', layout: 'A', nx, ny, X: xa, Y: ya, Z: ya + 2 * ny, q };
          }
        }
        // layout B: [nx][ny][X][Y][Z]
        if (!m) {
          const ny = r.u16(o + 2), xb = o + 4;
          if (ny >= MIN && ny <= MAX && xb + 2 * (nx + ny) <= N &&
              axisPadded(r, xb, nx, relaxed) && axisPadded(r, xb + 2 * nx, ny, relaxed)) {
            const q = dataOk(xb + 2 * (nx + ny), nx, ny, relaxed);
            if (q) m = { type: '2D', layout: 'B', nx, ny, X: xb, Y: xb + 2 * nx, Z: xb + 2 * (nx + ny), q };
          }
        }
        // 1D: [n][X][Z]. Strict pass: constant curves only with a fully increasing axis of 6+ points.
        if (!m && nx >= MIN1 && xa + 4 * nx <= N && axisPadded(r, xa, nx)) {
          const q = dataOk(xa + 2 * nx, nx, 1, relaxed);
          if (q && (!q.constant || relaxed || (nx >= 6 && axisKind(r, xa, nx, true))))
            m = { type: '1D', layout: '1D', nx, ny: 1, X: xa, Y: null, Z: xa + 2 * nx, q };
        }
      }
      // layout C: two 8-bit counts [nx][ny], then 16-bit axes and data (seen in EDC17)
      if (!m) {
        const nx = buf[o], ny = buf[o + 1], xc = o + 2;
        if (nx >= MIN && nx <= MAX && ny >= MIN && ny <= MAX && xc + 2 * (nx + ny) <= N &&
            axisPadded(r, xc, nx, relaxed) && axisPadded(r, xc + 2 * nx, ny, relaxed)) {
          const q = dataOk(xc + 2 * (nx + ny), nx, ny, relaxed);
          if (q) m = { type: '2D', layout: 'C', nx, ny, X: xc, Y: xc + 2 * nx, Z: xc + 2 * (nx + ny), q };
        }
      }
      return m;
    };
    const maps = [];
    const accept = (o, m) => {
      m.start = o;
      m.end = m.Z + 2 * m.nx * m.ny;
      m.xs = axisPadded(r, m.X, m.nx, true); m.ys = m.Y != null ? axisPadded(r, m.Y, m.ny, true) : null;
      if (m.q.sg) m.sg = true;                    // values look signed
      if (m.q.fast === 'y') {
        // stored column by column: show the fast axis as columns so Z[row * nx + col] holds
        m.transposed = true;
        [m.X, m.Y] = [m.Y, m.X]; [m.nx, m.ny] = [m.ny, m.nx]; [m.xs, m.ys] = [m.ys, m.xs];
      }
      maps.push(m);
    };
    // pass 1: strict rules over the whole file
    let o = 0;
    while (o + 16 <= N) {
      const m = tryAt(o, false);
      if (m && free(o, m.Z + 2 * m.nx * m.ny - o)) { accept(o, m); o = m.end; } else o += 2;
    }
    // pass 1b: 8-bit maps [nx:u8][ny:u8][X:u8..][Y:u8..][Z:u8..] (ME7 / MED17 style), any byte address
    {
      const inc8 = (a, n) => { let k = 1; while (k < n && buf[a + k] > buf[a + k - 1]) k++; if (k < Math.max(3, Math.ceil(n / 2))) return false; for (let i = k; i < n; i++) if (buf[a + i] !== buf[a + k - 1]) return false; return true; };
      const rough8 = (z, nx, ny, fast) => {
        let lo = 255, hi = 0, s = 0, c = 0;
        for (let k = 0; k < nx * ny; k++) { const x = buf[z + k]; if (x < lo) lo = x; if (x > hi) hi = x; }
        if (hi === lo) return -1;
        const at = fast === 'y' ? (i, j) => buf[z + i * ny + j] : (i, j) => buf[z + j * nx + i];
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const x = at(i, j);
          if (i + 1 < nx) { s += Math.abs(at(i + 1, j) - x); c++; }
          if (j + 1 < ny) { s += Math.abs(at(i, j + 1) - x); c++; }
        }
        return s / c / (hi - lo);
      };
      const taken = maps.map((m) => [m.start, m.end]).sort((x, y) => x[0] - y[0]);
      let ti = 0;
      for (let p = 0; p + 10 < N; p++) {
        while (ti < taken.length && taken[ti][1] <= p) ti++;
        if (ti < taken.length && taken[ti][0] <= p) { p = taken[ti][1] - 1; continue; }
        const nx = buf[p], ny = buf[p + 1];
        if (nx < 3 || nx > 32 || ny < 3 || ny > 32) continue;
        const X = p + 2, Y = X + nx, Z = Y + ny, end = Z + nx * ny;
        if (end > N || (ti < taken.length && end > taken[ti][0])) continue;
        if (!inc8(X, nx) || !inc8(Y, ny)) continue;
        const rx = rough8(Z, nx, ny, 'x'), ry = rough8(Z, nx, ny, 'y');
        const best = Math.min(rx < 0 ? 0 : rx, ry < 0 ? 0 : ry);
        if (best > 0.15 || !free(p, end - p)) continue;
        const m = { type: '2D', layout: 'D', nx, ny, X, Y, Z, cb: 1, xcb: 1, xs: 'u', ys: 'u', start: p, end, q: { rough: best } };
        if (rx >= 0 && ry < rx) { m.transposed = true; [m.X, m.Y] = [m.Y, m.X]; [m.nx, m.ny] = [m.ny, m.nx]; }
        maps.push(m);
        p = end - 1;
      }
      maps.sort((x, y) => x.start - y.start);
    }
    // pass 1c: mixed cell sizes (Bosch ME9 / MED9 / MED17): two 8-bit or two 16-bit counts, then the X axis, the Y axis
    // and the values, each 8 or 16 bit (16-bit arrays start on an even address). Same strict checks as above.
    if (!opt.noMixed) {
      const rd = (o, w) => (w === 1 ? buf[o] : r.u16(o));
      const even = (o, w) => (w === 2 && (o & 1) ? o + 1 : o);
      const incW = (a, n, w) => {
        let k = 1; while (k < n && rd(a + w * k, w) > rd(a + w * (k - 1), w)) k++;
        if (k < Math.max(3, Math.ceil(n / 2))) return false;
        const last = rd(a + w * (k - 1), w); if (w === 2 && last === 0xffff) return false;
        for (let i = k; i < n; i++) if (rd(a + w * i, w) !== last) return false;
        return true;
      };
      const roughW = (z, nx, ny, w, fast) => {
        let lo = Infinity, hi = -Infinity, s = 0, c = 0, ff = 0;
        for (let k = 0; k < nx * ny; k++) { const x = rd(z + w * k, w); if (x < lo) lo = x; if (x > hi) hi = x; if (w === 2 && x === 0xffff) ff++; }
        if (hi === lo || ff * 4 > nx * ny) return -1;
        const at = fast === 'y' ? (i, j) => rd(z + w * (i * ny + j), w) : (i, j) => rd(z + w * (j * nx + i), w);
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const x = at(i, j);
          if (i + 1 < nx) { s += Math.abs(at(i + 1, j) - x); c++; }
          if (j + 1 < ny) { s += Math.abs(at(i, j + 1) - x); c++; }
        }
        return s / c / (hi - lo);
      };
      const COMBOS = [[1, 1, 2], [1, 2, 2], [2, 1, 2], [2, 2, 1], [1, 2, 1], [2, 1, 1]];   // [X, Y, values]; 1-1-1 and 2-2-2 are found above
      const taken = maps.map((m) => [m.start, m.end]).sort((x, y) => x[0] - y[0]), found = [];
      let ti = 0;
      for (let p = 0; p + 12 < N; p++) {
        while (ti < taken.length && taken[ti][1] <= p) ti++;
        if (ti < taken.length && taken[ti][0] <= p) { p = taken[ti][1] - 1; continue; }
        const next = ti < taken.length ? taken[ti][0] : N;
        const heads = [];
        if (buf[p] >= 3 && buf[p] <= 32 && buf[p + 1] >= 3 && buf[p + 1] <= 32) heads.push([buf[p], buf[p + 1], p + 2]);
        if (!(p & 1)) { const a = r.u16(p), b = r.u16(p + 2); if (a >= 3 && a <= 32 && b >= 3 && b <= 32) heads.push([a, b, p + 4]); }
        let hit = null;
        for (const [nx, ny, s0] of heads) {
          for (const [wx, wy, wz] of COMBOS) {
            const X = even(s0, wx); if (X + wx * nx > next || !incW(X, nx, wx)) continue;
            const Y = even(X + wx * nx, wy); if (Y + wy * ny > next || !incW(Y, ny, wy)) continue;
            const Z = even(Y + wy * ny, wz), end = Z + wz * nx * ny; if (end > next) continue;
            const rx = roughW(Z, nx, ny, wz, 'x'), ry = roughW(Z, nx, ny, wz, 'y');
            if (rx < 0) continue;
            const best = Math.min(rx, ry);
            if (best > (wz === 1 ? 0.15 : 0.2) || !free(p, end - p)) continue;
            hit = { type: '2D', layout: 'M' + wx + wy + wz, nx, ny, X, Y, Z, cb: wz, xcb: wx, ycb: wy, xs: 'u', ys: 'u', start: p, end, q: { rough: best } };
            if (ry < rx) { hit.transposed = true; [hit.X, hit.Y] = [hit.Y, hit.X]; [hit.nx, hit.ny] = [hit.ny, hit.nx]; [hit.xcb, hit.ycb] = [hit.ycb, hit.xcb]; }
            break;
          }
          if (hit) break;
        }
        if (hit) { found.push(hit); p = hit.end - 1; }
      }
      if (found.length) { maps.push(...found); maps.sort((x, y) => x.start - y.start); }
    }
    // pass 2: relaxed rules, only in 4 KB blocks where pass 1 found maps (and their neighbours)
    if (!opt.strictOnly && maps.length) {
      const BS = 4096, nb = Math.ceil(N / BS), cov = new Float64Array(nb);
      for (const m of maps) for (let b = Math.floor(m.start / BS); b <= Math.floor((m.end - 1) / BS); b++) {
        cov[b] += Math.min(m.end, (b + 1) * BS) - Math.max(m.start, b * BS);
      }
      const near = new Uint8Array(nb);
      for (let b = 0; b < nb; b++) if (cov[b] >= BS * 0.15) for (let k = b - 1; k <= b + 1; k++) if (k >= 0 && k < nb) near[k] = 1;
      const taken = maps.map((m) => [m.start, m.end]).sort((x, y) => x[0] - y[0]);
      let ti = 0;
      for (o = 0; o + 12 <= N;) {
        if (!near[Math.floor(o / BS)]) { o = (Math.floor(o / BS) + 1) * BS; continue; }
        while (ti < taken.length && taken[ti][1] <= o) ti++;
        if (ti < taken.length && taken[ti][0] <= o) { o = taken[ti][1]; continue; }
        const m = tryAt(o, true);
        const nextStart = ti < taken.length ? taken[ti][0] : Infinity;
        if (m && m.Z + 2 * m.nx * m.ny <= nextStart && free(o, m.Z + 2 * m.nx * m.ny - o)) { m.relaxed = true; accept(o, m); o = m.end; } else o += 2;
      }
      maps.sort((x, y) => x.start - y.start);
      // pass 2b: curves with 8-bit parts, [n][X][values] with n, X and values each 8 or 16 bit, any byte address,
      // only in the same blocks. A curve counts when its values are monotone or smooth and not constant.
      if (!opt.noMixed) {
        const rd = (q, w) => (w === 1 ? buf[q] : r.u16(q));
        const even = (q, w) => (w === 2 && (q & 1) ? q + 1 : q);
        const COMB = [[1, 1], [1, 2], [2, 1]];             // [X, values]; 16/16 is found by pass 1 and 2
        const tk = maps.map((m) => [m.start, m.end]).sort((x, y) => x[0] - y[0]), add = [];
        let tj = 0;
        for (let p = 0; p + 10 < N; p++) {
          if (!near[Math.floor(p / BS)]) { p = (Math.floor(p / BS) + 1) * BS - 1; continue; }
          while (tj < tk.length && tk[tj][1] <= p) tj++;
          if (tj < tk.length && tk[tj][0] <= p) { p = tk[tj][1] - 1; continue; }
          const next = tj < tk.length ? tk[tj][0] : N;
          const heads = [];
          if (buf[p] >= 4 && buf[p] <= 32) heads.push([buf[p], p + 1]);
          if (!(p & 1) && !buf[p] && buf[p + 1] >= 4 && buf[p + 1] <= 32 && !r.le) heads.push([buf[p + 1], p + 2]);
          if (!(p & 1) && !buf[p + 1] && buf[p] >= 4 && buf[p] <= 32 && r.le) heads.push([buf[p], p + 2]);
          let hit = null;
          for (const [n, s0] of heads) {
            for (const [wx, wz] of COMB) {
              const X = even(s0, wx), Z = even(X + wx * n, wz), end = Z + wz * n;
              if (end > next) continue;
              let ok = true; for (let i = 1; i < n; i++) if (rd(X + wx * i, wx) <= rd(X + wx * (i - 1), wx)) { ok = false; break; }   // curves: fully increasing axis
              if (!ok) continue;
              let lo = Infinity, hi = -Infinity, up = true, dn = true, s = 0, ff = 0;
              for (let i = 0; i < n; i++) { const v = rd(Z + wz * i, wz); if (v < lo) lo = v; if (v > hi) hi = v; if (wz === 2 && v === 0xffff) ff++; if (i) { const d = v - rd(Z + wz * (i - 1), wz); if (d < 0) up = false; if (d > 0) dn = false; s += Math.abs(d); } }
              if (hi === lo || ff || !(up || dn || s / (n - 1) / (hi - lo) <= 0.2) || !free(p, end - p)) continue;
              hit = { type: '1D', layout: 'M' + wx + wz, nx: n, ny: 1, X, Y: null, Z, cb: wz, xcb: wx, xs: 'u', ys: null, start: p, end, relaxed: true, q: {} };
              break;
            }
            if (hit) break;
          }
          if (hit) { add.push(hit); p = hit.end - 1; }
        }
        if (add.length) { maps.push(...add); maps.sort((x, y) => x.start - y.start); }
      }
    }
    maps.forEach((m, i) => { m.idx = i; m.id = 'i' + m.start.toString(16); m.desc = m.start; m.src = 'inline'; });
    const info = maps.length
      ? { kind: 'Inline-axis maps (Bosch style)', from: maps[0].start, to: maps[maps.length - 1].start, count: maps.length }
      : null;
    return { maps, info };
  };

  /* ---------- tables without axes (pattern search) ---------- */
  // Finds blocks of cells that form a smooth table: neighbouring rows are similar and the values
  // along a row change gradually. For maps whose axes are stored elsewhere (MED17, EEC-V, Siemens).
  // opt: { le, cb: 1|2, ranges: [[from, to], ...], avoid: [[start, len], ...] }
  ECU.detectBlocks = function (buf, opt) {
    opt = opt || {};
    const cb = opt.cb || 2, le = opt.le, N = buf.length;
    const WMIN = 4, WMAX = opt.wmax || 32, HMIN = 3, HMAX = 64;
    const ranges = opt.ranges || [[0, N]];
    const avoid = (opt.avoid || []).slice().sort((a, b) => a[0] - b[0]);
    const n = Math.floor(N / cb);
    const v = new Int32Array(n);
    for (let i = 0; i < n; i++) v[i] = ECU.readAt(buf, i * cb, cb, false, le);
    const blocked = new Uint8Array(n);
    for (const [s, l] of avoid) for (let i = Math.floor(s / cb); i < Math.min(n, Math.ceil((s + l) / cb)); i++) blocked[i] = 1;
    const FF = cb === 1 ? 0xff : 0xffff;
    const maps = [];
    // test w columns starting at cell i: returns number of similar rows (0 if fewer than HMIN)
    const rowsAt = (i, w) => {
      let lo = Infinity, hi = -Infinity;
      // quick reject on the first two rows before the full check
      let d01 = 0;
      for (let k = 0; k < w; k++) {
        const x = v[i + k], y = v[i + w + k];
        if (x < lo) lo = x; if (x > hi) hi = x; if (y < lo) lo = y; if (y > hi) hi = y;
        d01 += Math.abs(y - x);
      }
      if (d01 / w > 0.12 * Math.max(hi - lo, 1)) return 0;
      for (let k = 0; k < 3 * w; k++) { const x = v[i + k]; if (blocked[i + k] || x === FF) return 0; if (x < lo) lo = x; if (x > hi) hi = x; }
      const range = hi - lo;
      if (range < (cb === 1 ? 4 : 16)) return 0;           // flat or nearly flat: not a table we can tell apart
      let h = 1;
      for (; h < HMAX; h++) {
        const a = i + h * w;
        if (a + w > n) break;
        let d = 0, tv = 0, bad = false, rlo = lo, rhi = hi;
        for (let k = 0; k < w; k++) {
          const x = v[a + k];
          if (blocked[a + k] || x === FF) { bad = true; break; }
          d += Math.abs(x - v[a + k - w]);
          if (k) tv += Math.abs(x - v[a + k - 1]);
          if (x < rlo) rlo = x; if (x > rhi) rhi = x;
        }
        if (bad) break;
        const rg = Math.max(rhi - rlo, 1);
        if (d / w > 0.12 * rg || tv / (w - 1) > 0.3 * rg) break;
        lo = rlo; hi = rhi;
      }
      // the first row must also be smooth along itself
      let tv0 = 0; for (let k = 1; k < w; k++) tv0 += Math.abs(v[i + k] - v[i + k - 1]);
      if (tv0 / (w - 1) > 0.3 * Math.max(hi - lo, 1)) return 0;
      return h >= HMIN ? h : 0;
    };
    // roughness of w x h cells from cell i (row by row), and whether all rows are identical
    const blockQuality = (i, w, h) => {
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < w * h; k++) { const x = v[i + k]; if (x < lo) lo = x; if (x > hi) hi = x; }
      if (hi === lo) return { rough: 1, same: true };
      // mostly one value, or rows with hardly any distinct values: parameter records, not a table
      const freq = new Map(); let top = 0, distinct = 0;
      for (let k = 0; k < w * h; k++) { const c2 = (freq.get(v[i + k]) || 0) + 1; freq.set(v[i + k], c2); if (c2 > top) top = c2; }
      for (let j = 0; j < h; j++) distinct += new Set(Array.from(v.subarray(i + j * w, i + (j + 1) * w))).size;
      if (top * 2 > w * h || distinct / h < Math.min(3, w / 2)) return { rough: 1, same: true };
      // repeating records inside a row (e.g. 512, a, b, c, 512, d, e, f ...): a value comes back at a fixed
      // step while its neighbours differ. Real tables change gradually and do not do that.
      for (let p = 2; p <= Math.floor(w / 2); p++) {
        let rep = 0, cnt = 0;
        for (let j = 0; j < h; j++) for (let k = 0; k + p < w; k++) {
          const a = v[i + j * w + k];
          if (a === v[i + j * w + k + 1]) continue;
          cnt++; if (a === v[i + j * w + k + p]) rep++;
        }
        if (cnt >= 6 && rep / cnt > 0.5) return { rough: 1, same: true };
      }
      let s = 0, c = 0, rowsDiffer = 0;
      for (let j = 0; j < h; j++) {
        let differ = false;
        for (let k = 0; k < w; k++) {
          const x = v[i + j * w + k];
          if (k + 1 < w) { s += Math.abs(v[i + j * w + k + 1] - x); c++; }
          if (j + 1 < h) { const y = v[i + (j + 1) * w + k]; s += Math.abs(y - x); c++; if (y !== x) differ = true; }
        }
        if (differ) rowsDiffer++;
      }
      return { rough: s / c / (hi - lo), same: rowsDiffer < Math.max(1, 0.75 * (h - 1)) };
    };
    // Raw scans of a whole file skip 4 KB blocks that look like program code (byte entropy > 6.6 bits)
    const codeLike = new Uint8Array(Math.ceil(N / 4096));
    if (!opt.ranges) {
      for (let b = 0; b < codeLike.length; b++) {
        const cnt = new Uint32Array(256); let tot = 0;
        for (let k = b * 4096; k < Math.min(N, (b + 1) * 4096); k++) { cnt[buf[k]]++; tot++; }
        let e = 0; for (const c of cnt) if (c) { const p = c / tot; e -= p * Math.log2(p); }
        if (e > 6.6) codeLike[b] = 1;
      }
    }
    for (const [from, to] of ranges) {
      let i = Math.ceil(from / cb);
      const end = Math.min(n, Math.floor(to / cb));
      while (i + WMIN * HMIN <= end) {
        if (blocked[i]) { i++; continue; }
        if (codeLike[Math.floor(i * cb / 4096)]) { i = Math.ceil((Math.floor(i * cb / 4096) + 1) * 4096 / cb); continue; }
        let best = null;
        for (let w = WMIN; w <= WMAX && i + w * HMIN <= end; w++) {
          const h = rowsAt(i, w);
          if (!h) continue;
          const hh = Math.min(h, Math.floor((end - i) / w));
          if (hh < HMIN || w * hh < 16) continue;
          if (opt.pick === 'smooth') {
            // the width at which the rows fit best under each other: several maps of the same size stored one after
            // the other give a smooth block only at their own width (a wider guess runs across their borders)
            if (w * hh < 24) continue;
            const q = blockQuality(i, w, hh);
            if (q.same) continue;
            if (!best || q.rough < best.r - 0.01 || (q.rough <= best.r + 0.01 && w * hh > best.w * best.h * 1.5)) best = { w, h: hh, r: q.rough };
            continue;
          }
          // prefer the narrowest width that explains a long block
          if (!best || w * hh > best.w * best.h * 1.5) best = { w, h: hh };
        }
        let acc = null;
        if (best) {
          // align: shift the start so that the big jumps fall between rows (lowest roughness)
          let bq = null;
          for (let s = 0; s < best.w; s++) {
            const h = Math.floor((best.w * best.h - s) / best.w) + (s ? 0 : 0);
            if (h < HMIN) break;
            let ok = true; for (let k = i + s; k < i + s + best.w * h; k++) if (blocked[k]) { ok = false; break; }
            if (!ok) continue;
            const q = blockQuality(i + s, best.w, h);
            if (!bq || q.rough < bq.q.rough) bq = { s, h, q };
          }
          if (bq && !bq.q.same && best.w * bq.h >= 24 &&
              ((bq.h >= 4 && bq.q.rough <= 0.15) || (bq.h === 3 && best.w >= 8 && bq.q.rough <= 0.1))) {
            acc = { i: i + bq.s, w: best.w, h: bq.h, rough: bq.q.rough };
          }
        }
        if (acc) {
          const m = { type: '2D', layout: 'block', nx: acc.w, ny: acc.h, X: null, Y: null, Z: acc.i * cb, cb, start: acc.i * cb, end: (acc.i + acc.w * acc.h) * cb, xs: 'u', ys: 'u', q: { rough: acc.rough } };
          maps.push(m);
          for (let k = acc.i; k < acc.i + acc.w * acc.h; k++) blocked[k] = 1;
          i = acc.i + acc.w * acc.h;
        } else i++;
      }
    }
    maps.forEach((m, i) => { m.idx = 'b' + i; m.id = 'b' + m.start.toString(16); m.desc = m.start; m.src = 'block'; });
    const info = maps.length ? { kind: 'Tables found by pattern (no axes)', from: maps[0].start, to: maps[maps.length - 1].start, count: maps.length } : null;
    return { maps, info };
  };

  // Stand-alone axes: [n][n strictly increasing values] (16-bit count and values, or 8-bit count and values),
  // not inside a known map. Bosch MED17/EDC17 and Siemens keep shared axes like this.
  ECU.findAxisObjects = function (buf, opt) {
    opt = opt || {};
    const r = ECU.reader(buf, opt.le), N = buf.length, out = [];
    const taken = (opt.avoid || []).slice().sort((a, b) => a[0] - b[0]);
    const inTaken = (a) => taken.some(([s, l]) => a >= s && a < s + l);
    for (let o = 0; o + 8 <= N; o += 2) {
      const n = r.u16(o);
      if (n < 3 || n > 32 || o + 2 + 2 * n > N) continue;
      if (!axisKind(r, o + 2, n, true)) continue;
      if (inTaken(o)) continue;
      const vals = []; for (let i = 0; i < n; i++) vals.push(r.u16(o + 2 + 2 * i));
      out.push({ at: o + 2, n, cb: 2, kind: axisKind(r, o + 2, n, true), vals, count: o });
    }
    for (let o = 0; o + 5 <= N; o++) {
      const n = buf[o];
      if (n < 3 || n > 32 || o + 1 + n > N) continue;
      let ok = true; for (let i = 1; i < n; i++) if (buf[o + 1 + i] <= buf[o + i]) { ok = false; break; }
      if (!ok || inTaken(o)) continue;
      const vals = Array.from(buf.subarray(o + 1, o + 1 + n));
      if (vals[n - 1] - vals[0] < n) continue;               // 0,1,2,3 counters are not axes
      out.push({ at: o + 1, n, cb: 1, kind: 'u', vals, count: o });
    }
    return out;
  };

  // 4 KB blocks where detected maps cover at least `share` of the bytes, plus their neighbours.
  ECU.denseRanges = function (maps, N, share) {
    const BS = 4096, nb = Math.ceil(N / BS), cov = new Float64Array(nb);
    for (const m of maps) {
      const s = m.start != null ? m.start : m.Z, e = m.end != null ? m.end : m.Z + ECU.span(m);
      for (let b = Math.floor(s / BS); b <= Math.floor((e - 1) / BS); b++) cov[b] += Math.min(e, (b + 1) * BS) - Math.max(s, b * BS);
    }
    const near = new Uint8Array(nb);
    for (let b = 0; b < nb; b++) if (cov[b] >= BS * (share || 0.15)) for (let k = b - 1; k <= b + 1; k++) if (k >= 0 && k < nb) near[k] = 1;
    const out = [];
    for (let b = 0; b < nb; b++) if (near[b]) { if (out.length && out[out.length - 1][1] === b * BS) out[out.length - 1][1] = Math.min(N, (b + 1) * BS); else out.push([b * BS, Math.min(N, (b + 1) * BS)]); }
    return out;
  };

  /* ---------- Ford EEC-IV / EEC-V functions ---------- */
  // A "function" is a list of 16-bit (x, y) pairs with x falling from 0xFFFF to 0 (unsigned)
  // or from 0x7FFF to 0x8000 (signed). Little-endian (Intel 8061/8065).
  ECU.detectEEC = function (buf, opt) {
    opt = opt || {};
    const r = ECU.reader(buf, true), N = buf.length, maps = [];
    let o = 0;
    while (o + 12 <= N) {
      const x0 = r.u16(o);
      let m = null;
      if (x0 === 0xffff || x0 === 0x7fff) {
        const sg = x0 === 0x7fff;
        const gx = sg ? (k) => r.s16(k) : (k) => r.u16(k);
        let prev = gx(o), k = o + 4, n = 1, done = false;
        while (k + 4 <= N && n < 64) {
          const x = gx(k);
          if (x >= prev) break;
          prev = x; n++; k += 4;
          if (x === (sg ? -32768 : 0)) { done = true; break; }
        }
        if (done && n >= 4) {
          m = { type: '1D', layout: 'EEC', nx: n, ny: 1, X: o, xst: 4, xs: sg ? 's' : 'u', Y: null, Z: o + 2, zst: 4, cb: 2, start: o, end: o + 4 * n };
          // y values: signed if that reads smoother
          const ys = [], yu = [];
          for (let i = 0; i < n; i++) { yu.push(r.u16(o + 2 + 4 * i)); ys.push(r.s16(o + 2 + 4 * i)); }
          const rough = (a) => { const lo = Math.min(...a), hi = Math.max(...a); if (hi === lo) return 0; let s = 0; for (let i = 1; i < a.length; i++) s += Math.abs(a[i] - a[i - 1]); return s / (a.length - 1) / (hi - lo); };
          if (rough(ys) < rough(yu) - 1e-9) m.sg = true;
          // Ford functions extend flat at one or both ends (first two or last two y equal);
          // this keeps random data in other ECUs out (in our tests far fewer false hits, nearly all real ones stay)
          if (yu[0] !== yu[1] && yu[n - 1] !== yu[n - 2]) m = null;
          else if (yu.every((v) => v === 0xffff)) m = null;
        }
      }
      if (m) { maps.push(m); o = m.end; } else o += 2;
    }
    maps.forEach((m, i) => { m.idx = i; m.id = 'e' + m.start.toString(16); m.desc = m.start; m.src = 'eec'; });
    const info = maps.length ? { kind: 'Ford EEC functions', from: maps[0].start, to: maps[maps.length - 1].start, count: maps.length, le: true } : null;
    return { maps, info };
  };

  /* ---------- cells: 8 or 16 bit, contiguous or with a stride ---------- */
  ECU.cellBytes = (m) => m.cb || 2;
  ECU.cellStride = (m) => m.zst || m.cb || 2;
  ECU.cellAddr = (m, k) => m.Z + k * ECU.cellStride(m);
  ECU.span = (m) => (m.nx * m.ny - 1) * ECU.cellStride(m) + ECU.cellBytes(m);
  // bytes per axis point: X uses xcb, Y uses ycb (falls back to xcb, so maps without ycb keep working)
  ECU.axisCb = (m, which) => (which === 'y' ? m.ycb || m.xcb || 2 : m.xcb || 2);
  ECU.axisSpan = (m, which) => {
    const n = which === 'x' ? m.nx : m.ny, cb = ECU.axisCb(m, which), st = (which === 'x' ? m.xst : m.yst) || cb;
    return (n - 1) * st + cb;
  };
  // cb = bytes per value (1, 2 or 4); fl = 32-bit IEEE float
  ECU.readAt = function (buf, o, cb, signed, le, fl) {
    if (cb === 1) { const v = buf[o]; return signed && v >= 128 ? v - 256 : v; }
    if (cb === 4) {
      const dv = new DataView(buf.buffer, buf.byteOffset + o, 4);
      return fl ? dv.getFloat32(0, !!le) : signed ? dv.getInt32(0, !!le) : dv.getUint32(0, !!le);
    }
    const v = le ? buf[o] | (buf[o + 1] << 8) : (buf[o] << 8) | buf[o + 1];
    return signed && v >= 0x8000 ? v - 0x10000 : v;
  };
  ECU.writeAt = function (buf, o, cb, v, le, fl) {
    if (cb === 1) { buf[o] = v & 0xff; return; }
    if (cb === 4) {
      const dv = new DataView(buf.buffer, buf.byteOffset + o, 4);
      if (fl) dv.setFloat32(0, v, !!le); else dv.setUint32(0, v >>> 0, !!le);
      return;
    }
    ECU.write16(buf, o, v, le);
  };
  ECU.isStandard = (m) => ECU.cellBytes(m) === 2 && ECU.cellStride(m) === 2;

  /* ---------- reading ---------- */
  ECU.axisValues = function (buf, m, which, le) {
    const fixed = which === 'x' ? m.xv : m.yv;          // axes given as a list (XDF labels, A2L FIX_AXIS)
    if (fixed) return fixed.slice();
    const n = which === 'x' ? m.nx : m.ny, o = which === 'x' ? m.X : m.Y;
    if (o == null || o < 0) return Array.from({ length: n }, (_, i) => i);
    const kind = which === 'x' ? m.xs : m.ys, cb = ECU.axisCb(m, which), st = (which === 'x' ? m.xst : m.yst) || cb;
    const out = [];
    for (let i = 0; i < n; i++) out.push(ECU.readAt(buf, o + st * i, cb, kind === 's', le, m.xfl));
    return out;
  };

  ECU.values = function (buf, m, signed, le) {
    const n = m.nx * m.ny, out = new Array(n), cb = ECU.cellBytes(m), st = ECU.cellStride(m);
    for (let i = 0; i < n; i++) out[i] = ECU.readAt(buf, m.Z + st * i, cb, signed, le, m.fl);
    return out;
  };

  ECU.inFile = (buf, m) => m.Z >= 0 && m.Z + ECU.span(m) <= buf.length &&
    (m.X == null || m.X < 0 || m.X + ECU.axisSpan(m, 'x') <= buf.length) &&
    (m.Y == null || m.Y < 0 || m.Y + ECU.axisSpan(m, 'y') <= buf.length);

  /* ---------- axis hints (guesses, shown with a question mark) ---------- */
  // what an axis probably is, with the scaling that turns raw values into it: { hint, s (divide by), o (offset), u (unit) }.
  // opt.le: little-endian (Bosch TriCore, MED17/EDC17), where engine speed is often stored as rpm x 4 and load as rl %.
  ECU.axisScale = function (vals, opt) {
    opt = opt || {};
    const n = vals.length;
    if (n < 3) return null;
    const lo = Math.min(...vals), hi = Math.max(...vals);
    for (let i = 1; i < n; i++) if (vals[i] < vals[i - 1]) return null;
    if (hi === lo) return null;
    const frac = (f) => vals.filter(f).length / n;
    if (lo >= 2231 && hi <= 4231 && hi - lo >= 200) return { hint: 'temperature in K x 10? (2731 = 0 C)', s: 10, o: -273.1, u: '°C' };
    if (opt.le) {
      // engine speed at 0.25 rpm per bit: raw 2000 ... 32000, the rpm values are round
      if (lo >= 1600 && hi >= 12000 && hi <= 32000 && frac((v) => v % 4 === 0 && (v / 4) % 10 === 0) >= 0.8) return { hint: 'engine speed (rpm × 4)?', s: 4, o: 0, u: 'rpm' };
      // relative load rl at 0.0234375 % per bit (raw ÷ 42.667): 10, 20 ... 170 %
      if (hi >= 850 && hi / 42.6667 <= 300 && frac((v) => { const p = v / 42.6667; return Math.abs(p - Math.round(p / 2.5) * 2.5) < 0.06; }) >= 0.85) return { hint: 'load rl in % (raw ÷ 42.667)?', s: 42.6667, o: 0, u: '% load' };
    }
    // engine speed 1:1; on little-endian files only with very round values (other quantities look alike there)
    if (lo <= 1200 && hi >= 3500 && hi <= 8000 && frac((v) => v % 10 === 0) >= 0.7 && (!opt.le || frac((v) => v % 50 === 0) >= 0.9)) return { hint: 'engine speed (rpm)?', s: 1, o: 0, u: 'rpm' };
    return null;
  };
  ECU.axisHint = function (vals, le) { const r = ECU.axisScale(vals, { le }); return r ? r.hint : ''; };

  /* ---------- strings ---------- */
  ECU.asciiStrings = function (buf, minLen) {
    minLen = minLen || 6;
    const out = [];
    let s = -1;
    for (let i = 0; i <= buf.length; i++) {
      const c = i < buf.length ? buf[i] : 0;
      const pr = c >= 0x20 && c < 0x7f;
      if (pr && s < 0) s = i;
      if (!pr && s >= 0) {
        if (i - s >= minLen) out.push({ at: s, text: String.fromCharCode.apply(null, buf.subarray(s, Math.min(i, s + 80))) });
        s = -1;
      }
    }
    return out;
  };

  // Software-ID-like strings. ECU family and Bosch / VAG part numbers first, then generic IDs
  // (software names and part numbers).
  ECU.softwareIds = function (buf) {
    const strong = [], ids = new Set();
    const STRONG = [/\b(?:EDC1[5-7][A-Z0-9_]*|MED?C?1[57][A-Z0-9_.]*|ME7[A-Z0-9_.]*|SID\d{3})\b/g, /\b1037\d{6}\b/g, /\b[0-9][0-9A-Z]{2}9\d{5}[A-Z]{0,3}\b/g];
    for (const s of ECU.asciiStrings(buf, 6)) {
      for (const re of STRONG) { const m = s.text.match(re); if (m) m.forEach((x) => { if (!strong.includes(x)) strong.push(x); }); }
      const m = s.text.match(/[A-Z0-9]{4,}(?:[_-][A-Z0-9]{2,}){1,3}/g);
      if (m) m.forEach((x) => { if (/[A-Z]/.test(x) && /[0-9]/.test(x) && x.length <= 32 && !/^0X/.test(x) && !/0{5}/.test(x)) ids.add(x); });
      if (ids.size > 40 && strong.length > 6) break;
    }
    return strong.slice(0, 6).concat(Array.from(ids).filter((x) => !strong.includes(x)));
  };

  ECU.containsAscii = function (buf, text) {
    const t = Array.from(text, (c) => c.charCodeAt(0));
    outer: for (let i = 0; i + t.length <= buf.length; i++) {
      if (buf[i] !== t[0]) continue;
      for (let k = 1; k < t.length; k++) if (buf[i + k] !== t[k]) continue outer;
      return true;
    }
    return false;
  };

  /* ---------- copies ---------- */
  function search(buf, pat, from, step) {
    const hits = [], n = pat.length, p0 = pat[0], p1 = pat[1];
    for (let i = from || 0; i + n <= buf.length; i += step || 2) {
      if (buf[i] !== p0 || buf[i + 1] !== p1) continue;
      let k = 2;
      while (k < n && buf[i + k] === pat[k]) k++;
      if (k === n) hits.push(i);
    }
    return hits;
  }
  ECU.search = search;

  function isConstant(b) {
    for (let i = 2; i < b.length; i += 2) if (b[i] !== b[0] || b[i + 1] !== b[1]) return false;
    return true;
  }

  // Does copy c hold the same values as map m in buf? Returns number of differing cells.
  ECU.copyDiff = function (buf, m, c, le) {
    const cb = ECU.cellBytes(m);
    let bad = 0;
    for (let k = c.from; k <= c.to; k++) if (ECU.readAt(buf, c.at + cb * (k - c.from), cb, false, le) !== ECU.readAt(buf, ECU.cellAddr(m, k), cb, false, le)) bad++;
    return bad;
  };

  // Copies listed in a label pack (verified by the person who made the pack).
  ECU.packCopies = function (label) {
    return ((label && label.c) || []).map(([at, from, to]) => ({ at: parseInt(at, 16), from, to, src: 'pack' }));
  };

  // Search other places in `orig` (the unmodified file) holding the same data as map m:
  // the whole map, or a run of complete rows. Returns copies with mirror suggestion + note.
  // regions: [{from, to, name, nomirror}] from a label pack.
  ECU.findCopies = function (orig, m, maps, regions) {
    const res = [];
    const n = m.nx * m.ny, bytes = 2 * n;
    const label = (o) => '#' + o.idx;
    const regionOf = (at, len) => {
      for (const o of maps) {
        if (o === m) continue;
        const ol = 2 * o.nx * o.ny;
        if (at === o.Z && len === ol) return { twin: o };
        if (overlaps(at, len, o.Z, ol)) return { inside: o };
        if (o.X != null && overlaps(at, len, o.X, 2 * o.nx)) return { inside: o };
        if (o.Y != null && overlaps(at, len, o.Y, 2 * o.ny)) return { inside: o };
      }
      return {};
    };
    const regionName = (at) => (regions || []).find((g) => at >= parseInt(g.from, 16) && at <= parseInt(g.to, 16));
    const twins = maps.filter((o) => o !== m && o.nx * o.ny === n && isSame(orig, o.Z, m.Z, bytes));
    const add = (c) => {
      const g = regionName(c.at);
      if (g) { c.region = g.name; if (g.nomirror) c.mirror = false; }
      if (c.mirror && twins.length) { c.mirror = false; c.note += '; map ' + twins.map(label).join(', ') + ' has the same data, so this copy may belong to it'; }
      res.push(c);
    };
    const full = orig.subarray(m.Z, m.Z + bytes);
    if (bytes >= 8 && !isConstant(full)) {
      for (const at of search(orig, full, 0, 2)) {
        if (at === m.Z) continue;
        const reg = regionOf(at, bytes);
        if (reg.twin || reg.inside) continue; // same numbers inside another map: not a copy
        add({ at, from: 0, to: n - 1, src: 'search', mirror: true, note: 'whole map, outside the map directory' });
      }
    }
    if (m.ny > 1 && 2 * m.nx >= 8) {
      const rb = 2 * m.nx;
      const rowHits = [];
      for (let j = 0; j < m.ny; j++) {
        const pat = orig.subarray(m.Z + j * rb, m.Z + (j + 1) * rb);
        if (isConstant(pat)) continue;
        const hits = search(orig, pat, 0, 2).filter((at) =>
          !overlaps(at, rb, m.Z, bytes) && !res.some((c) => overlaps(at, rb, c.at, bytes)));
        if (!hits.length || hits.length > 3) continue;
        hits.forEach((at) => rowHits.push({ j, at, base: at - j * rb }));
      }
      // Rows at the same relative place form a block. Only a run of 2+ consecutive rows outside
      // other maps is suggested for mirroring; scattered rows are probably a different variant.
      const byBase = new Map();
      rowHits.forEach((h) => { if (!byBase.has(h.base)) byBase.set(h.base, []); byBase.get(h.base).push(h); });
      const groups = Array.from(byBase.entries()).map(([base, hs]) => ({ base, hs, rows: Array.from(new Set(hs.map((h) => h.j))).sort((a, b) => a - b) }));
      groups.sort((a, b) => b.rows.length - a.rows.length);
      const taken = [];
      for (const g of groups) {
        const r0 = g.rows[0], r1 = g.rows[g.rows.length - 1];
        const at = g.base + r0 * rb, len = (r1 - r0 + 1) * rb;
        if (taken.some(([s, l]) => overlaps(at, len, s, l))) continue; // identical rows matched twice
        taken.push([at, len]);
        let inMap = null;
        for (const h of g.hs) { const reg = regionOf(h.at, rb); inMap = inMap || reg.twin || reg.inside; }
        if (inMap) continue; // same numbers inside another map: not a copy
        const run = g.rows.length >= 2 && r1 - r0 + 1 === g.rows.length;
        const what = g.rows.length === 1 ? 'row ' + r0 : 'rows ' + g.rows.join(',');
        add({ at, from: r0 * m.nx, to: (r1 + 1) * m.nx - 1, src: 'search', rows: g.rows,
          mirror: run,
          note: run ? 'rows ' + r0 + '-' + r1 + ', outside the map directory'
            : g.rows.length === 1 ? 'single row ' + r0 + ' (may be chance)'
              : what + ' (not consecutive, probably a different variant)' });
      }
    }
    return { copies: res, twins };
  };

  function isSame(buf, a, b, len) {
    for (let k = 0; k < len; k++) if (buf[a + k] !== buf[b + k]) return false;
    return true;
  }

  /* ---------- labels ---------- */
  // Returns {matched: Map(mapId -> {label, how}), mode}
  ECU.applyPack = function (buf, maps, pack, le, forceShape, minScore) {
    minScore = minScore || 0.6;
    const out = new Map();
    const labels = pack.labels || {};
    const byAddr = new Map(maps.map((m) => [m.desc, m]));
    const asciiOk = !forceShape && ((pack.match && pack.match.ascii) || []).some((t) => ECU.containsAscii(buf, t));
    if (asciiOk) {
      for (const [k, L] of Object.entries(labels)) {
        const m = byAddr.get(parseInt(k, 16));
        if (m && (!L.nx || (L.nx === m.nx && (L.ny || 1) === m.ny))) out.set(m.id, { label: L, how: 'address' });
      }
      return { matched: out, mode: 'address' };
    }
    // Shape matching for other software versions: same size, mostly the same axis values,
    // nearest position in the directory. Copies from the pack are not used in this mode.
    // Only maps of the kind the pack was made for (pack.src, e.g. 'delphi'), and only when enough of them match:
    // a handful of hits is chance (a 16 x 16 map with rising axes looks alike in many ECUs), not a related software.
    if (pack.src) maps = maps.filter((m) => m.src === pack.src);
    const used = new Set();
    const entries = Object.entries(labels).sort((a, b) => parseInt(a[0], 16) - parseInt(b[0], 16));
    for (const [, L] of entries) {
      if (!L.x) continue;
      let best = null, bestScore = 0, bestDist = 1e9;
      for (const m of maps) {
        if (used.has(m.id) || m.nx !== L.nx || m.ny !== (L.ny || 1)) continue;
        const ax = ECU.axisValues(buf, m, 'x', le);
        let eq = 0, tot = L.x.length;
        L.x.forEach((v, i) => { if (ax[i] === v || ax[i] === v - 65536 || ax[i] + 65536 === v) eq++; });
        if (L.y) {
          const ay = ECU.axisValues(buf, m, 'y', le);
          tot += L.y.length;
          L.y.forEach((v, i) => { if (ay[i] === v || ay[i] === v - 65536 || ay[i] + 65536 === v) eq++; });
        }
        let score = eq / tot;
        // with stored values in the pack: average with the share of cells within 5 % of the value range
        if (L.z && L.z.length === m.nx * m.ny) {
          const z = ECU.values(buf, m, false, le);
          let lo = Infinity, hi = -Infinity; for (const v of L.z) { if (v < lo) lo = v; if (v > hi) hi = v; }
          const tol = Math.max(1, 0.05 * (hi - lo));
          let same = 0; for (let k = 0; k < z.length; k++) if (Math.abs(z[k] - L.z[k]) <= tol) same++;
          score = (score + same / z.length) / 2;
        }
        const dist = L.i != null && isFinite(m.idx) ? Math.abs(m.idx - L.i) : 0;
        if (score >= minScore && (score > bestScore + 1e-9 || (Math.abs(score - bestScore) < 1e-9 && dist < bestDist))) {
          best = m; bestScore = score; bestDist = dist;
        }
      }
      if (best) {
        used.add(best.id);
        const lab = Object.assign({}, best ? L : {}); delete lab.c;
        out.set(best.id, { label: lab, how: 'shape', score: bestScore });
      }
    }
    const shapeable = entries.filter(([, L]) => L.x).length;
    if (out.size < Math.max(5, Math.ceil(shapeable * 0.1))) return { matched: new Map(), mode: 'shape', tooFew: out.size };
    return { matched: out, mode: 'shape' };
  };

  /* ---------- fault codes (label pack field "dtcs") ---------- */
  // A stored 16-bit code as text, SAE J2012 layout: top 2 bits P/C/B/U, then 4 hex digits. 0 = no code.
  ECU.dtcText = function (w) {
    if (!w) return '';
    return 'PCBU'[(w >>> 14) & 3] + ((w >>> 12) & 3) + (w & 0xfff).toString(16).toUpperCase().padStart(3, '0');
  };
  // Codes of emission controls: oxygen and NOx sensors, EGR, secondary air, catalyst, evaporative system, exhaust
  // temperature and pressure, particulate filter, SCR, intake runner / swirl control, readiness (P1000).
  // Mapsmith shows and restores them, but never switches one off.
  const EMISSION = [[0x0130, 0x0167], [0x0400, 0x04ff], [0x0544, 0x0547], [0x1000, 0x1000], [0x2000, 0x20ff],
    [0x2195, 0x219f], [0x2200, 0x221f], [0x2231, 0x2234], [0x2270, 0x2275], [0x2400, 0x24ff]];
  ECU.dtcEmission = function (w) {
    if (!w || ((w >>> 14) & 3) !== 0) return false;                  // P codes only
    const d = w & 0x3fff;                                             // first digit + 3 hex digits, e.g. 0x0404 = P0404
    return EMISSION.some(([a, b]) => d >= a && d <= b);
  };

  // Fault code lists without a label pack: runs of 16-bit words most of which look like stored codes. A code shows its
  // digits as hex (0x0401 = P0401), so most of them have no hex letter, while ordinary calibration words have one in
  // about three of four cases. Codes repeat (several checks store the same code), lists have empty slots (0), and
  // they never rise like an axis. Returns [{ at, n, score, zero, codes }] (file offsets, entries), best first.
  // SAE codes nearly every engine ECU stores: basic sensors, crank / cam, vehicle speed, supply voltage, the ECU
  // itself, CAN. A real list holds many of them; other data hardly any.
  const COMMON = [[0x0100, 0x0125], [0x0190, 0x0193], [0x0200, 0x0204], [0x0234, 0x0238], [0x0261, 0x0272], [0x0300, 0x0304],
    [0x0325, 0x0328], [0x0335, 0x0336], [0x0340, 0x0341], [0x0380, 0x0380], [0x0400, 0x0410], [0x0480, 0x0481], [0x0500, 0x0501],
    [0x0560, 0x0563], [0x0571, 0x0571], [0x0600, 0x0608], [0x0627, 0x0629], [0x0641, 0x0643], [0x0650, 0x0651], [0x0685, 0x0686],
    [0x0697, 0x0697], [0xc001, 0xc001], [0xc100, 0xc101], [0xc121, 0xc121], [0xc140, 0xc140], [0xc155, 0xc155], [0xc415, 0xc415]];
  ECU.dtcCommon = (w) => COMMON.some(([a, b]) => w >= a && w <= b);
  ECU.findDtcLists = function (buf, le, opts) {
    opts = opts || {};
    const N = buf.length, W = 32, MIN = opts.min || 48;
    const rd = (o) => (le ? buf[o] | (buf[o + 1] << 8) : (buf[o] << 8) | buf[o + 1]);
    const letters = (w) => (((w >> 8) & 15) > 9) + (((w >> 4) & 15) > 9) + ((w & 15) > 9);
    const kind = (w) => (w >>> 14) & 3, digit = (w) => (w >>> 12) & 3;
    const range = (w) => w !== 0 && w !== 0xffff && (kind(w) === 0 || kind(w) === 3 || (kind(w) === 2 && digit(w) <= 2));
    const like = (w) => range(w) && !letters(w);                 // a code shown with decimal digits only
    const good = (w) => w === 0 || like(w);                       // codes like P103A count as the few others allowed
    const out = [], pieces = [];
    for (let o = 0; o + 2 * W <= N;) {
      let fit = 0, codes = 0, rise = 0; const seen = new Set();
      for (let k = 0; k < W; k++) { const w = rd(o + 2 * k); if (good(w)) fit++; if (like(w)) { codes++; seen.add(w); } if (k && w > rd(o + 2 * k - 2)) rise++; }
      if (fit < W * 0.85 || codes < W / 3 || seen.size < 6 || rise > W * 0.8) { o += 16; continue; }
      // grow to both sides while the words keep fitting (up to 3 others in a row are allowed inside)
      let s = o, e = o + 2 * W, bad = 0;
      while (s >= 2) { if (good(rd(s - 2))) { bad = 0; s -= 2; } else if (bad < 3 && s >= 4) { bad++; s -= 2; } else break; }
      bad = 0;
      while (e + 2 <= N) { if (good(rd(e))) { bad = 0; e += 2; } else if (bad < 3 && e + 4 <= N) { bad++; e += 2; } else break; }
      while (s < e && !like(rd(s))) s += 2;                    // trim empty slots and others at the ends
      while (e > s && !like(rd(e - 2))) e -= 2;
      if ((e - s) / 2 >= 24) pieces.push([s, e]);
      o = Math.max(e, o + 2 * W);
    }
    // pieces a few words apart are one list (codes with hex letters, like P103A, split it); then measure each list
    pieces.sort((p, q) => p[0] - q[0]);
    const lists = [];
    for (const p of pieces) { const l = lists[lists.length - 1]; if (l && p[0] - l[1] <= 64) l[1] = Math.max(l[1], p[1]); else lists.push(p.slice()); }
    // a list can border on a table of (flag, code) pairs or other words that pass as codes: split there, and where
    // 64 words in a row hold no close neighbours, then trim the parts
    const near = (a, b) => a && b && Math.abs(a - b) <= 16, close = (o) => near(rd(o), rd(o + 2));
    const parts = [];
    for (const [s0, e0] of lists) {
      const nw = (e0 - s0) / 2, c = new Uint8Array(nw);
      for (let k = 0; k + 1 < nw; k++) c[k] = close(s0 + 2 * k) ? 1 : 0;
      // records of two words (flag, code) repeat every other word; plain other data has no close neighbours at all
      const c2 = new Uint8Array(nw); for (let k = 0; k + 2 < nw; k++) c2[k] = near(rd(s0 + 2 * k), rd(s0 + 2 * k + 4)) ? 1 : 0;
      const dead = new Uint8Array(nw); let run = 0, run2 = 0, runL = 0;
      for (let k = 0; k < nw; k++) {
        run += c[k] - (k >= 20 ? c[k - 20] : 0); run2 += c2[k] - (k >= 20 ? c2[k - 20] : 0); runL += c[k] - (k >= 64 ? c[k - 64] : 0);
        if (k >= 19 && !run && run2 >= 6) for (let j = k - 19; j <= k; j++) if (c2[j]) dead[j] = dead[j + 2] = 1;
        if (k >= 63 && !runL) dead.fill(1, k - 63, k + 1);
      }
      let st = -1;
      for (let k = 0; k <= nw; k++) {
        if (k < nw && !dead[k]) { if (st < 0) st = k; continue; }
        if (st >= 0) { let a2 = s0 + 2 * st, b2 = s0 + 2 * k; while (a2 < b2 && !like(rd(a2))) a2 += 2; while (b2 > a2 && !like(rd(b2 - 2))) b2 -= 2; if (b2 > a2) parts.push([a2, b2]); st = -1; }
      }
    }
    lists.length = 0; lists.push(...parts);
    for (const [s, e] of lists) {
      const n = (e - s) / 2;
      if (n >= MIN) {
        let z = 0, c = 0, rep = 0, small = 0, eqN = 0, steps = 0, common = 0; const vs = new Set(); let prev = null;
        for (let k = 0; k < n; k++) {
          const w = rd(s + 2 * k); if (!w) { z++; continue; }
          if (range(w) && letters(w) <= 1) { c++; if (vs.has(w)) rep++; else if (ECU.dtcCommon(w)) common++; vs.add(w); }
          if (prev != null) { steps++; const d = Math.abs(w - prev); if (d === 0) eqN++; else if (d <= 16) small++; }
          prev = w;
        }
        // measured on Bosch DFES_DTCO tables: neighbours are the same code or a close one (P0401 next to P0402,
        // several checks storing one code) in about half of the steps; other words that pass as codes do so in a few
        const variety = vs.size / Math.max(1, c), adj = steps ? (small + eqN) / steps : 0;
        const score = (c / n) * Math.min(1, adj / 0.4);
        // rank (measured on 162 Bosch files): many different codes, enough of the common ones but not mostly those
        // (a real list holds many maker codes too), not mostly empty
        const rank = Math.min(vs.size, 200) * score * Math.min(1, common / 15) * Math.max(0.1, 1 - Math.max(0, common / vs.size - 0.22) * 4) *
          Math.max(0.3, 1 - Math.max(0, z / n - 0.3) * 2);
        if (vs.size >= 20 && variety >= 0.08 && adj >= 0.15 && common >= 3 && score >= (opts.minScore || 0.3)) out.push({ at: s, n, score: +score.toFixed(3), rank: +rank.toFixed(2), zero: z, codes: vs.size, common });
      }
    }
    return out.sort((p, q) => q.rank - p.rank);
  };

  /* ---------- maps found from the calls of lookup routines (TriCore, PowerPC) ---------- */
  // Shape checks on file offsets, for both byte orders: a stand-alone axis [n][points] and a map that starts with
  // its counts ([n][X] for a curve, [nx][ny][X][Y] for a map), counts and points 8 or 16 bit.
  ECU.shapes = function (buf, le, MAXN) {
    MAXN = MAXN || 64;
    const N = buf.length;
    const rd = (o, w) => (w === 1 ? buf[o] : le ? buf[o] | (buf[o + 1] << 8) : (buf[o] << 8) | buf[o + 1]);
    const even = (o, w) => (w === 2 && (o & 1) ? o + 1 : o);
    // rising axis points: 'u' read unsigned, 's' only when read as signed (temperatures from -40, offsets), else false
    const rdS = (o, w) => { const v = rd(o, w); return w === 1 ? (v > 127 ? v - 256 : v) : v > 32767 ? v - 65536 : v; };
    const rises = (o, n, w, R) => {
      let k = 1; while (k < n && R(o + w * k, w) > R(o + w * (k - 1), w)) k++;
      if (k < Math.max(2, Math.ceil(n / 2))) return false;
      const last = R(o + w * (k - 1), w);
      for (let i = k; i < n; i++) if (R(o + w * i, w) !== last) return false;
      return true;
    };
    // float32 points (Siemens kl_r32_r32): finite, strictly rising for at least half, the rest may repeat
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const risingF = (o, n) => {
      if (o < 0 || o + 4 * n > N || n < 2) return false;
      const f = (i) => dv.getFloat32(o + 4 * i, le);
      let k = 1; while (k < n && Number.isFinite(f(k)) && Number.isFinite(f(k - 1)) && f(k) > f(k - 1) && Math.abs(f(k)) < 1e7) k++;
      if (k < Math.max(2, Math.ceil(n / 2))) return false;
      for (let i = k; i < n; i++) if (f(i) !== f(k - 1)) return false;
      return true;
    };
    const rising = (o, n, w) => {
      if (o < 0 || o + n * w > N) return false;
      if (rises(o, n, w, rd)) { const last = rd(o + w * (n - 1), w); return w === 2 && last === 0xffff ? false : 'u'; }
      // signed: only when it starts below zero and goes above it (else an unsigned reading would have risen too)
      if (rdS(o, w) < 0 && rises(o, n, w, rdS) && rdS(o + w * (n - 1), w) > 0) return 's';
      return false;
    };
    const axisObj = (o) => {
      if (o < 0 || o + 3 > N) return null;
      const n16 = rd(o, 2), n8 = buf[o];
      let sg;
      if (!(o & 1) && n16 >= 2 && n16 <= MAXN && (sg = rising(o + 2, n16, 2))) return { n: n16, at: o + 2, cb: 2, end: o + 2 + 2 * n16, sg };
      // 16-bit count with 8-bit points, or with float32 points
      if (!(o & 1) && n16 >= 2 && n16 <= MAXN && (sg = rising(o + 2, n16, 1))) return { n: n16, at: o + 2, cb: 1, end: o + 2 + n16, sg };
      if (!(o & 1) && n16 >= 2 && n16 <= MAXN && risingF(o + 2, n16)) return { n: n16, at: o + 2, cb: 4, fl: true, end: o + 2 + 4 * n16, sg: 's' };
      if (n8 >= 2 && n8 <= MAXN && (sg = rising(o + 1, n8, 1))) return { n: n8, at: o + 1, cb: 1, end: o + 1 + n8, sg };
      if (n8 >= 2 && n8 <= MAXN && (sg = rising(even(o + 1, 2), n8, 2))) { const at = even(o + 1, 2); return { n: n8, at, cb: 2, end: at + 2 * n8, sg }; }
      return null;
    };
    const inlineAt = (o) => {
      if (o < 0 || o + 6 > N) return null;
      const heads = [];
      if (!(o & 1)) heads.push([rd(o, 2), rd(o + 2, 2), o + 4]);
      heads.push([buf[o], buf[o + 1], o + 2]);
      for (const [nx, ny, s0] of heads) {
        if (nx < 2 || nx > MAXN || ny < 2 || ny > MAXN) continue;
        for (const wx of [2, 1]) for (const wy of [2, 1]) {
          const X = even(s0, wx), sx = rising(X, nx, wx); if (!sx) continue;
          const Y = even(X + wx * nx, wy), sy = rising(Y, ny, wy); if (!sy) continue;
          return { type: '2D', nx, ny, X, xcb: wx, Y, ycb: wy, Zraw: Y + wy * ny, xs: sx, ys: sy };
        }
      }
      const a = axisObj(o);
      if (a) return { type: '1D', nx: a.n, ny: 1, X: a.at, xcb: a.cb, Y: null, ycb: null, Zraw: a.end, xs: a.sg, fl: !!a.fl };
      return null;
    };
    return { rd, even, rising, axisObj, inlineAt };
  };
  // calls: Map target -> [{ pc, a: [arg0, arg1, arg2, arg3] }] with the address arguments as file offsets (-1 unknown;
  // TriCore a4..a7, PowerPC r3..r6). starts: offsets the code points at (where objects begin).
  // A routine is a lookup when it is called at least 3 times and most calls fit one form:
  //   'hdr': arg0 is a map that starts with its counts (Bosch);
  //   'sep': arg0 holds the values, two other arguments the axes [n][points] (Siemens, Bosch group maps).
  // The cell size of the values comes from where the next object starts, else from smoothness.
  // Returns { maps, fns } (file offsets; maps carry fn = target, pcs = calling places).
  ECU.mapsFromCalls = function (buf, calls, starts, opts) {
    opts = opts || {};
    const N = buf.length, sh = ECU.shapes(buf, !!opts.le, opts.maxN || 64), rd = sh.rd, even = sh.even;
    const sorted = Float64Array.from(starts || []).sort(), startSet = new Set(starts || []);
    const nextStart = (z) => { let lo = 0, hi = sorted.length - 1, r = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (sorted[m] >= z) { r = sorted[m]; hi = m - 1; } else lo = m + 1; } return r; };
    const rough = (z, n, w) => {
      if (z < 0 || z + n * w > N) return 9;
      let lo = Infinity, hi = -Infinity, s = 0, ff = 0;
      for (let i = 0; i < n; i++) { const v = rd(z + w * i, w); if (v < lo) lo = v; if (v > hi) hi = v; if (w === 2 && v === 0xffff) ff++; if (i) s += Math.abs(v - rd(z + w * (i - 1), w)); }
      if (ff * 2 > n) return 9;
      return hi === lo ? 0 : s / (n - 1) / (hi - lo);
    };
    // an axis at p: [n][points] starting at p, or a pointer to the points with the count just in front of them
    const axisAt = (p) => {
      if (p < 0) return null;
      const a = sh.axisObj(p); if (a) return a;
      for (const d of [1, 2]) { const b = p >= d ? sh.axisObj(p - d) : null; if (b && b.at === p) return b; }
      return null;
    };
    const maps = new Map(), fns = [];
    calls.forEach((list, t) => {
      if (list.length < 3) return;
      const S = list[0].a.length;
      // 'hdr': the first argument is the map itself, starting with its counts (a later slot with a counted object is
      // an axis, not a map: Siemens passes axes like that)
      // opts.hdrAny (C167): the map may come in any slot (a far pointer in a register pair); else only in the first
      let kh = 0;
      if (opts.hdrAny) { let bn = -1; for (let k = 0; k < S; k++) { const n = list.filter((c) => c.a[k] >= 0 && sh.inlineAt(c.a[k])).length; if (n > bn) { bn = n; kh = k; } } }
      const hdr = list.map((c) => sh.inlineAt(c.a[kh]));
      let nH = hdr.filter(Boolean).length;
      // C167: a counted axis whose 'values' are where the code points at another object is a stand-alone axis (ME7
      // axis search routines get only the axis), not a curve
      if (opts.hdrAny && nH && hdr.filter((h) => h && h.type === '1D' && startSet.has(h.Zraw)).length > nH * 0.5) nH = 0;
      // 'sep': one or two slots hold axes, another one the values
      const axIn = []; for (let k = 0; k < S; k++) axIn.push(list.map((c) => axisAt(c.a[k])));
      const cnt = axIn.map((l) => l.filter(Boolean).length);
      const kx = cnt.indexOf(Math.max(...cnt)), nX = cnt[kx];
      let ky = -1; { let b = -1; cnt.forEach((n, k) => { if (k !== kx && n > b) { b = n; ky = k; } }); if (b < nX * 0.6 || b < 3) ky = -1; }
      // values: the slot (not an axis slot) that most often holds an address, preferring one that is no axis itself
      let kv = -1; { let b = -1; for (let k = 0; k < S; k++) { if (k === kx || k === ky) continue; const n = list.filter((c, i) => c.a[k] >= 0 && !axIn[k][i]).length; if (n > b) { b = n; kv = k; } } if (b < nX * 0.6) kv = -1; }
      const nS = kv >= 0 ? nX : 0;
      const kind = nH >= nS || (opts.hdrAny && nH >= nS * 0.8) ? 'hdr' : 'sep', good = Math.max(nH, nS);
      if (good < 3 || good < list.length * 0.6) return;
      const sep = kind === 'sep' ? axIn[kx] : null, ys = kind === 'sep' && ky >= 0 ? axIn[ky] : null;
      const zOf = (c, i) => (kind === 'hdr' ? (hdr[i] ? hdr[i].Zraw : null) : sep[i] && c.a[kv] >= 0 ? c.a[kv] : null);
      const nOf = (i) => (kind === 'hdr' ? hdr[i].nx * hdr[i].ny : sep[i].n * (ys && ys[i] ? ys[i].n : 1));
      const score = { 1: 0, 2: 0 }; let fit2 = 0, over2 = 0;
      list.forEach((c, i) => {
        const z = zOf(c, i); if (z == null) return;
        const n = nOf(i), nx = nextStart(z + 1);
        if (nx != null) { if (even(z, 2) + 2 * n <= nx) fit2++; else if (z + n <= nx) over2++; }
        for (const w of [1, 2]) score[w] += rough(even(z, w), n, w);
      });
      // float objects (axis points float32): the values are float32 too
      const nF = kind === 'hdr' ? hdr.filter((h) => h && h.fl).length : 0, isF = nF * 2 > nH;
      const cb = isF ? 4 : over2 > 0 && over2 >= (fit2 + over2) * 0.2 ? 1 : fit2 > 0 && !over2 ? 2 : score[2] <= score[1] ? 2 : 1;
      fns.push({ fn: t, calls: list.length, kind, twoD: kind === 'hdr' ? null : !!ys, cb, slots: kind === 'hdr' ? [kh] : [kv, kx, ky] });
      list.forEach((c, i) => {
        let m = null;
        if (kind === 'hdr' && hdr[i]) { const h = hdr[i]; if (!!h.fl !== isF) return; m = { type: h.type, nx: h.nx, ny: h.ny, X: h.X, Y: h.Y, Z: isF ? h.Zraw : even(h.Zraw, cb), cb, xcb: h.xcb, ycb: h.ycb || undefined, start: c.a[kh], sx: h.xs, sy: h.ys }; if (isF) { m.fl = true; m.xfl = true; } }
        if (kind === 'sep' && sep[i] && c.a[kv] >= 0) {
          const y = ys ? ys[i] : null; if (ys && !y) return;
          const z = even(c.a[kv], cb);
          m = { type: y ? '2D' : '1D', nx: sep[i].n, ny: y ? y.n : 1, X: sep[i].at, Y: y ? y.at : null, Z: z, cb, xcb: sep[i].cb, ycb: y ? y.cb : undefined, start: z, sx: sep[i].sg, sy: y ? y.sg : null };
        }
        if (!m || m.Z + m.cb * m.nx * m.ny > N) return;
        const old = maps.get(m.Z);
        if (old) { if (!old.pcs.includes(c.pc)) old.pcs.push(c.pc); return; }
        m.end = m.Z + m.cb * m.nx * m.ny; m.xs = m.sx === 's' ? 's' : 'u'; m.ys = m.sy === 's' ? 's' : 'u'; delete m.sx; delete m.sy; m.fn = t; m.pcs = [c.pc]; m.layout = kind === 'hdr' ? 'code' : 'code-sep';
        maps.set(m.Z, m);
      });
    });
    return { maps: [...maps.values()].sort((p, q) => p.Z - q.Z), fns, starts: sorted };
  };
  // Tables found by pattern often run over several group maps stored one after the other (8 x 8 maps seen as one
  // 31 x 7 block). The code points at the start of each of them: split every block at those starts. Each piece gets
  // the size up to the next start and the column count that makes it smoothest. starts: file offsets.
  ECU.splitBlocks = function (buf, maps, starts, le) {
    const st = Float64Array.from(starts || []).sort();
    if (!st.length) return maps;
    const r = ECU.reader(buf, le), out = [];
    const firstAfter = (z) => { let lo = 0, hi = st.length - 1, res = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (st[m] > z) { res = m; hi = m - 1; } else lo = m + 1; } return res; };
    const smooth = (z, n, cb) => {   // best [w, h] with w * h = n, by roughness along rows and down columns
      let best = null;
      for (let w = 2; w <= Math.min(32, n); w++) {
        if (n % w) continue; const h = n / w; if (h < 1 || h > 64) continue;
        let lo = Infinity, hi = -Infinity, s = 0, c = 0;
        const v = (k) => (cb === 1 ? buf[z + k] : r.u16(z + 2 * k));
        for (let k = 0; k < n; k++) { const x = v(k); if (x < lo) lo = x; if (x > hi) hi = x; }
        if (hi === lo) return [n >= 4 ? Math.min(n, 8) : n, Math.max(1, Math.ceil(n / 8))];
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const x = v(j * w + i); if (i + 1 < w) { s += Math.abs(v(j * w + i + 1) - x); c++; } if (j + 1 < h) { s += Math.abs(v((j + 1) * w + i) - x); c++; } }
        const q = c ? s / c / (hi - lo) : 1;
        if (!best || q < best.q - 0.005) best = { w, h, q };
      }
      return best ? [best.w, best.h] : null;
    };
    for (const m of maps) {
      if (m.src !== 'block') { out.push(m); continue; }
      const cb = m.cb || 2, a = m.Z, e = m.Z + cb * m.nx * m.ny;
      let k = firstAfter(a - 1), cuts = [];
      while (k >= 0 && k < st.length && st[k] < e) { if ((st[k] - a) % cb === 0) cuts.push(st[k]); k++; }
      if (!cuts.length || (cuts.length === 1 && cuts[0] === a)) { out.push(m); continue; }
      if (cuts[0] !== a) cuts.unshift(a);
      // the last piece ends at the next start after the block or at the block end
      const after = firstAfter(e - 1), endAll = after >= 0 && st[after] - e < 64 ? st[after] : e;
      cuts.push(endAll);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const z = cuts[i], n = (cuts[i + 1] - z) / cb;
        if (n < 4 || n > 4096 || !Number.isInteger(n)) continue;
        const d = smooth(z, n, cb); if (!d) continue;
        out.push(Object.assign({}, m, { Z: z, start: z, end: z + n * cb, nx: d[0], ny: d[1], type: d[1] > 1 ? '2D' : '1D', id: 'b' + z.toString(16), split: true }));
      }
    }
    return out;
  };
  // code maps that do not overlap a map already known (or each other); numbered c0, c1 ...
  // Maps from the code next to the maps found otherwise. A map the program passes to a lookup routine is the better
  // evidence: it replaces pattern-search maps (inline, tables) that overlap it, unless one of them is the same map
  // (same start, same size). Maps from a directory, a definition or the user are never replaced. `existing` is
  // changed in place (replaced maps removed); returns the maps added.
  ECU.addCodeMaps = function (existing, maps, le) {
    existing = existing || [];
    const span = (m) => { const s = m.start != null ? m.start : m.Z, e = m.end != null ? m.end : m.Z + (m.cb || 2) * m.nx * m.ny; return [s, e]; };
    const weak = (m) => m.src === 'inline' || m.src === 'block';
    const taken = existing.map((m, i) => { const [s, e] = span(m); return { s, e, i }; }).sort((p, q) => p.s - q.s);
    const over = (s, e) => {   // existing maps overlapping [s, e)
      let lo = 0, hi = taken.length - 1; while (lo <= hi) { const k = (lo + hi) >> 1; if (taken[k].s < s) lo = k + 1; else hi = k - 1; }
      const out = []; for (let k = Math.max(0, lo - 8); k < taken.length && taken[k].s < e; k++) if (taken[k].e > s && !taken[k].gone) out.push(taken[k]);
      return out;
    };
    // among the code maps themselves: 2D before 1D, then the bigger one, then the one called more often; a map that
    // overlaps one already taken is left out (a pointer into the middle of an object is not a map of its own)
    const added = [], acc = [];
    const clash = (s, e) => acc.some(([a, b]) => a < e && b > s);
    const order = maps.slice().sort((p, q) => (q.ny > 1) - (p.ny > 1) || q.nx * q.ny - p.nx * p.ny || (q.pcs ? q.pcs.length : 0) - (p.pcs ? p.pcs.length : 0) || p.Z - q.Z);
    for (const m of order) {
      const [s, e] = span(m); if (clash(s, e)) continue;
      const ov = over(s, e);
      if (ov.some((t) => !weak(existing[t.i]))) continue;
      if (ov.some((t) => { const x = existing[t.i]; return t.s === s && x.nx * x.ny === m.nx * m.ny; })) continue;
      ov.forEach((t) => { t.gone = true; });
      added.push(m); acc.push([s, e]);
    }
    added.sort((p, q) => p.Z - q.Z);
    const gone = new Set(taken.filter((t) => t.gone).map((t) => t.i));
    if (gone.size) { const keep = existing.filter((x, i) => !gone.has(i)); existing.length = 0; existing.push(...keep); }
    added.forEach((m, i) => { m.idx = 'c' + i; m.id = 'c' + m.Z.toString(16); m.desc = m.start; m.src = 'code'; m.le = !!le; });
    return added;
  };

  /* ---------- flash images as text: Intel HEX and Motorola S-record ---------- */
  // Text files with absolute addresses (.hex, .s19, .s37, .mot, .srec and renamed ones like .h389 or .dat).
  // parseImage returns null for anything else, otherwise { fmt, base, buf, segs, dropped, bad, overlap, head, recLen, stype, eol }:
  // buf holds the bytes from address `base` on (gaps filled with 0xFF), segs are the [address, length] runs the file really has.
  const HEXV = (() => { const t = new Int16Array(256).fill(-1); for (let i = 0; i < 10; i++) t[48 + i] = i; for (let i = 0; i < 6; i++) { t[65 + i] = 10 + i; t[97 + i] = 10 + i; } return t; })();
  ECU.parseImage = function (bytes) {
    const H = HEXV;
    let i = 0;
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) i = 3;
    // blank lines and comment lines (";File > ...", "# ...") in front of the records, as ETAS / Bosch tools write them
    for (let guard = 0; guard < 200 && i < bytes.length; guard++) {
      while (i < bytes.length && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10 || bytes[i] === 13)) i++;
      if (bytes[i] !== 0x3B && bytes[i] !== 0x23) break;
      while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++;
    }
    let fmt = null;
    if (bytes[i] === 0x3A && H[bytes[i + 1]] >= 0 && H[bytes[i + 2]] >= 0) fmt = 'ihex';
    else if ((bytes[i] === 0x53 || bytes[i] === 0x73) && bytes[i + 1] >= 0x30 && bytes[i + 1] <= 0x39 && H[bytes[i + 2]] >= 0) fmt = 'srec';
    if (!fmt) return null;
    const recs = [], lenCount = new Map();
    let up = 0, bad = 0, lines = 0, head = '', stype = 0, eol = '\n', badLines = 0;
    while (i < bytes.length) {
      let e = i; while (e < bytes.length && bytes[e] !== 10 && bytes[e] !== 13) e++;
      if (!lines && bytes[e] === 13) eol = '\r\n';
      const s = i; let t = e; while (t > s && (bytes[t - 1] === 32 || bytes[t - 1] === 9)) t--;
      i = e; while (i < bytes.length && (bytes[i] === 10 || bytes[i] === 13)) i++;
      if (t <= s || bytes[s] === 0x3B || bytes[s] === 0x23) continue;   // empty or comment line
      lines++;
      const start = fmt === 'ihex' ? s + 1 : s + 2;
      const wrongStart = fmt === 'ihex' ? bytes[s] !== 0x3A : bytes[s] !== 0x53 && bytes[s] !== 0x73;
      if (wrongStart || (t - start) % 2) { if (++badLines > 20 && badLines > lines / 10) return null; continue; }
      const n = (t - start) >> 1, b = new Uint8Array(n); let sum = 0, ok = true;
      for (let k = 0; k < n; k++) { const h = H[bytes[start + 2 * k]], l = H[bytes[start + 2 * k + 1]]; if (h < 0 || l < 0) { ok = false; break; } b[k] = (h << 4) | l; sum += b[k]; }
      if (!ok) { badLines++; continue; }
      if (fmt === 'ihex') {
        if (n < 5 || b[0] + 5 !== n) { badLines++; continue; }
        if (sum & 0xff) bad++;
        const typ = b[3];
        if (typ === 0) { const d = b.subarray(4, 4 + b[0]); recs.push([up + ((b[1] << 8) | b[2]), d]); lenCount.set(d.length, (lenCount.get(d.length) || 0) + 1); }
        else if (typ === 1) break;
        else if (typ === 2) up = ((b[4] << 8) | b[5]) * 16;
        else if (typ === 4) up = ((b[4] << 8) | b[5]) * 65536;
      } else {
        const typ = bytes[s + 1] - 48;
        if (n < 3 || b[0] + 1 !== n) { badLines++; continue; }
        if ((sum & 0xff) !== 0xff) bad++;
        if (typ === 0) { for (let k = 3; k < n - 1; k++) if (b[k] >= 32 && b[k] < 127) head += String.fromCharCode(b[k]); }
        const al = typ === 1 ? 2 : typ === 2 ? 3 : typ === 3 ? 4 : 0;
        if (!al || n < al + 2) continue;
        let a = 0; for (let k = 1; k <= al; k++) a = a * 256 + b[k];
        const d = b.subarray(1 + al, n - 1); recs.push([a, d]); stype = Math.max(stype, typ); lenCount.set(d.length, (lenCount.get(d.length) || 0) + 1);
      }
    }
    if (!recs.length) return null;
    recs.sort((p, q) => p[0] - q[0]);
    const segs = [];   // runs of contiguous data
    for (const [a, d] of recs) { const L = segs[segs.length - 1]; if (L && a <= L[0] + L[1]) L[1] = Math.max(L[1], a + d.length - L[0]); else segs.push([a, d.length]); }
    // one buffer from the first to the last byte; when runs lie far apart (flash and RAM, two chips), keep the group with most data
    const MAXSPAN = 64 << 20, GAP = 16 << 20;
    const span = (G) => G[G.length - 1][0] + G[G.length - 1][1] - G[0][0], data = (G) => G.reduce((n, g) => n + g[1], 0);
    let groups = [[segs[0]]];
    for (const g of segs.slice(1)) { const G = groups[groups.length - 1], L = G[G.length - 1]; if (g[0] - (L[0] + L[1]) < GAP) G.push(g); else groups.push([g]); }
    if (span(segs) <= MAXSPAN) groups = [segs];
    const keep = groups.slice().sort((p, q) => data(q) - data(p))[0];
    if (span(keep) > MAXSPAN) return { fmt, error: 'the data spans ' + Math.round(span(keep) / 1048576) + ' MB of addresses' };
    const lo = keep[0][0], base = lo - lo % 0x10000, end = keep[keep.length - 1][0] + keep[keep.length - 1][1];
    const buf = new Uint8Array(end - base).fill(0xff), seen = new Uint8Array(end - base);
    let overlap = 0;
    for (const [a, d] of recs) {
      if (a < lo || a + d.length > end) continue;
      const o = a - base; for (let k = 0; k < d.length; k++) { if (seen[o + k]) overlap++; seen[o + k] = 1; } buf.set(d, o);
    }
    // TriCore: segment 0xA / 0xB is the non-cached view of 0x8 / 0x9 (the same flash). A far block there whose cached
    // address falls into the kept range is laid at that place; segs keep its own address with the buffer offset as third value.
    const outSegs = keep.map((g) => g.slice()), dropped = [];
    for (const g of segs.filter((x) => !keep.includes(x))) {
      const seg = g[0] >>> 28, ca = g[0] - 0x20000000;
      if ((seg === 0xA || seg === 0xB) && ca >= base && ca + g[1] <= end) {
        const o0 = ca - base; let free = true; for (let k = 0; k < g[1]; k++) if (seen[o0 + k]) { free = false; break; }
        if (free) { for (const [a, d] of recs) if (a >= g[0] && a + d.length <= g[0] + g[1]) buf.set(d, a - 0x20000000 - base); outSegs.push([g[0], g[1], o0]); continue; }
      }
      dropped.push(g.slice());
    }
    let recLen = 32, best = 0; lenCount.forEach((c, l) => { if (c > best) { best = c; recLen = l; } });
    return { fmt, base, buf, segs: outSegs, dropped,
      bad, overlap, badLines, head, recLen: Math.min(255, Math.max(16, recLen)), stype: stype || 3, eol };
  };
  // the image back as text in its own format (or fmt), covering only the address runs the original file had
  ECU.writeImage = function (img, buf, fmt) {
    fmt = fmt || img.fmt;
    const out = [], hx = (v, n) => v.toString(16).toUpperCase().padStart(n, '0'), eol = img.eol || '\r\n', RL = img.recLen || 32;
    if (fmt === 'ihex') {
      const line = (bs) => { let s = 0, t = ':'; for (const x of bs) { s += x; t += hx(x, 2); } return t + hx((0x100 - (s & 0xff)) & 0xff, 2); };
      let up = -1;
      for (const [a0, n0, b0] of img.segs) {
        let a = a0, n = n0;
        while (n > 0) {
          const hi = Math.floor(a / 65536), loA = a % 65536;
          if (hi !== up) { out.push(line([2, 0, 0, 4, (hi >> 8) & 0xff, hi & 0xff])); up = hi; }
          const k = Math.min(RL, n, 65536 - loA), o = (b0 != null ? b0 : a0 - img.base) + (a - a0), bs = [k, (loA >> 8) & 0xff, loA & 0xff, 0];
          for (let j = 0; j < k; j++) bs.push(buf[o + j]);
          out.push(line(bs)); a += k; n -= k;
        }
      }
      out.push(':00000001FF');
    } else {
      const st = img.fmt === 'srec' ? img.stype || 3 : 3, al = st + 1;
      const line = (typ, bs) => { const all = [bs.length + 1].concat(bs); let s = 0, t = 'S' + typ; for (const x of all) { s += x; t += hx(x, 2); } return t + hx(0xff - (s & 0xff), 2); };
      const addr = (a) => { const r = []; for (let k = al - 1; k >= 0; k--) r.push(Math.floor(a / Math.pow(256, k)) % 256); return r; };
      if (img.head) out.push(line(0, [0, 0].concat(Array.from(img.head.slice(0, 60), (c) => c.charCodeAt(0) & 0xff))));
      for (const [a0, n0, b0] of img.segs) {
        let a = a0, n = n0;
        while (n > 0) { const k = Math.min(RL, n), o = (b0 != null ? b0 : a0 - img.base) + (a - a0), bs = addr(a); for (let j = 0; j < k; j++) bs.push(buf[o + j]); out.push(line(st, bs)); a += k; n -= k; }
      }
      out.push(line(10 - st, addr(0)));
    }
    const text = out.join(eol) + eol, res = new Uint8Array(text.length);
    for (let k = 0; k < text.length; k++) res[k] = text.charCodeAt(k);
    return res;
  };
  // the bytes of an image placed at another base and length (to compare a HEX file B with file A at the same addresses)
  ECU.imageAt = function (img, base, len) {
    const out = new Uint8Array(len).fill(0xff);
    for (const [a0, n, b0] of img.segs) {
      const a = b0 != null ? img.base + b0 : a0;          // aliased blocks sit at their cached place in buf
      const from = Math.max(a, base), to = Math.min(a + n, base + len);
      if (to > from) out.set(img.buf.subarray(from - img.base, to - img.base), from - base);
    }
    return out;
  };
  ECU.imageExt = /\.(hex|ihex|ihx|h\d{2,3}|s19|s28|s37|s3|srec|mot|sx|cks)$/i;

  /* ---------- definitions: TunerPro XDF and ASAP2 (A2L) ---------- */
  // Safe evaluator for simple equations in X (numbers, + - * / ^, parentheses).
  ECU.evalExpr = function (eq, X) {
    const s = String(eq).replace(/\s+/g, '');
    let i = 0;
    const num = () => { const m = s.slice(i).match(/^(\d+\.?\d*(e[+-]?\d+)?|\.\d+)/i); if (!m) throw new Error('bad number'); i += m[0].length; return parseFloat(m[0]); };
    const atom = () => {
      if (s[i] === '(') { i++; const v = add(); if (s[i] !== ')') throw new Error('missing )'); i++; return v; }
      if (s[i] === '-') { i++; return -atom(); }
      if (s[i] === '+') { i++; return atom(); }
      if (/[xX]/.test(s[i])) { i++; return X; }
      return num();
    };
    const pow = () => { let v = atom(); while (s[i] === '^') { i++; v = Math.pow(v, atom()); } return v; };
    const mul = () => { let v = pow(); while (s[i] === '*' || s[i] === '/') { const op = s[i++]; const w = pow(); v = op === '*' ? v * w : v / w; } return v; };
    const add = () => { let v = mul(); while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const w = mul(); v = op === '+' ? v + w : v - w; } return v; };
    const v = add();
    if (i !== s.length) throw new Error('unexpected ' + s.slice(i));
    return v;
  };
  // Linear equation -> { s, o } with display = raw / s + o; null if not linear.
  ECU.linearOf = function (eq) {
    if (!eq || /^\s*X\s*$/i.test(eq)) return { s: 1, o: 0 };
    try {
      const f0 = ECU.evalExpr(eq, 0), f1 = ECU.evalExpr(eq, 1), f2 = ECU.evalExpr(eq, 1000);
      const a = f1 - f0;
      if (!isFinite(a) || a === 0 || Math.abs(f0 + a * 1000 - f2) > 1e-6 * Math.max(1, Math.abs(f2))) return null;
      return { s: 1 / a, o: f0 };
    } catch (e) { return null; }
  };

  // minimal XML reader: returns nodes {tag, attrs, children, text}
  function parseXml(text) {
    const root = { tag: '#root', attrs: {}, children: [], text: '' }, stack = [root];
    const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
    const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    let m;
    while ((m = re.exec(text))) {
      const top = stack[stack.length - 1];
      if (m[1] != null) { top.text += m[1]; continue; }
      if (m[6] != null) { top.text += dec(m[6]); continue; }
      if (!m[3]) continue;
      if (m[2] === '/') { if (stack.length > 1) stack.pop(); continue; }
      const attrs = {};
      (m[4] || '').replace(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (_, k, __, a, b) => { attrs[k.toLowerCase()] = dec(a != null ? a : b); });
      const node = { tag: m[3].toLowerCase(), attrs, children: [], text: '' };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    }
    return root;
  }
  const kids = (n, tag) => n.children.filter((c) => c.tag === tag);
  const kid = (n, tag) => n.children.find((c) => c.tag === tag);
  const txt = (n, tag) => { const k = kid(n, tag); return k ? k.text.trim() : ''; };
  const num0 = (v, d) => { if (v == null || v === '') return d; const x = /^0x/i.test(v) ? parseInt(v, 16) : parseFloat(v); return isFinite(x) ? x : d; };

  // TunerPro XDF -> maps (src 'xdf') with labels. Supports embedded 8/16/32-bit tables, signed,
  // LSB first, column major, axes from data or from label lists, linear equations.
  ECU.parseXdf = function (text) {
    const doc = parseXml(text);
    const fmt = doc.children.find((c) => c.tag === 'xdfformat');
    if (!fmt) throw new Error('not a TunerPro XDF file');
    const head = kid(fmt, 'xdfheader') || { children: [], attrs: {} };
    const bo = kid(head, 'baseoffset');
    let base = bo ? num0(bo.attrs.offset, 0) : 0;
    if (bo && num0(bo.attrs.subtract, 0)) base = -base;
    const defs = kid(head, 'defaults') || { attrs: {} };
    const defLsb = num0(defs.attrs.lsbfirst, 0) === 1;
    const title = txt(head, 'deftitle') || 'XDF';
    const maps = [], skipped = [];
    const axis = (t, id) => kids(t, 'xdfaxis').find((a) => (a.attrs.id || '').toLowerCase() === id);
    const emb = (a) => a && kid(a, 'embeddeddata');
    const mathOf = (a) => { const mt = a && kid(a, 'math'); return mt ? mt.attrs.equation : 'X'; };
    let n = 0;
    for (const t of kids(fmt, 'xdftable').concat(kids(fmt, 'xdfconstant'))) {
      const name = txt(t, 'title') || ('XDF item ' + (++n));
      const isConst = t.tag === 'xdfconstant';
      const az = isConst ? t : axis(t, 'z');
      const ez = emb(az);
      if (!ez || !ez.attrs.mmedaddress) { skipped.push(name); continue; }
      const flags = num0(ez.attrs.mmedtypeflags, 0);
      const bits = num0(ez.attrs.mmedelementsizebits, 8);
      if (![8, 16, 32].includes(bits) || ((flags & 0x10000) && bits !== 32)) { skipped.push(name + ' (unusual value size)'); continue; }
      let rows = num0(ez.attrs.mmedrowcount, 1) || 1, cols = num0(ez.attrs.mmedcolcount, 1) || 1;
      const ax = isConst ? null : axis(t, 'x'), ay = isConst ? null : axis(t, 'y');
      if (ax && num0(txt(ax, 'indexcount'), 0)) cols = num0(txt(ax, 'indexcount'), cols);
      if (ay && num0(txt(ay, 'indexcount'), 0)) rows = num0(txt(ay, 'indexcount'), rows);
      const lin = ECU.linearOf(mathOf(az));
      const m = { src: 'xdf', type: rows > 1 ? '2D' : '1D', nx: cols, ny: rows, Z: num0(ez.attrs.mmedaddress, 0) + base, cb: bits / 8, fl: !!(flags & 0x10000),
        le: (flags & 0x02) ? true : defLsb, xs: 'u', ys: 'u', X: null, Y: null,
        lab: { n: name, u: txt(az, 'units'), s: lin ? lin.s : 1, o: lin ? lin.o : 0, sg: flags & 0x01 ? 1 : 0, d: txt(t, 'description') + (lin ? '' : ' (non-linear equation shown as raw: ' + mathOf(az) + ')') } };
      if (flags & 0x04) m.colMajor = true;
      for (const [a, which] of [[ax, 'x'], [ay, 'y']]) {
        if (!a) continue;
        const e = emb(a), cnt = which === 'x' ? cols : rows;
        const l = ECU.linearOf(mathOf(a));
        if (e && e.attrs.mmedaddress) {
          const f = num0(e.attrs.mmedtypeflags, 0), b = num0(e.attrs.mmedelementsizebits, 16);
          if ([8, 16, 32].includes(b)) {
            m[which === 'x' ? 'X' : 'Y'] = num0(e.attrs.mmedaddress, 0) + base;
            m[which === 'x' ? 'xs' : 'ys'] = f & 0x01 ? 's' : 'u';
            m.xcb = b / 8; if (f & 0x10000) m.xfl = true;
            if (l) { m.lab[which + 's'] = l.s; m.lab[which + 'o'] = l.o; }
          }
        } else {
          const labels = kids(a, 'label').map((x) => parseFloat(x.attrs.value)).filter((x) => isFinite(x));
          if (labels.length >= cnt) m[which + 'v'] = labels.slice(0, cnt);
        }
        const u = txt(a, 'units'); if (u) m.lab[which + 'u'] = u;
      }
      if (m.colMajor) { // stored column by column: show transposed so Z stays row-major
        [m.nx, m.ny] = [m.ny, m.nx]; [m.X, m.Y] = [m.Y, m.X]; [m.xs, m.ys] = [m.ys, m.xs]; [m.xv, m.yv] = [m.yv, m.xv];
        const L = m.lab; [L.xu, L.yu] = [L.yu, L.xu]; [L.xs, L.ys] = [L.ys, L.xs]; [L.xo, L.yo] = [L.yo, L.xo];
        m.transposed = true;
      }
      maps.push(m);
    }
    maps.forEach((m, i) => { m.idx = 'x' + i; m.id = 'x' + m.Z.toString(16) + '_' + i; m.desc = m.Z; });
    return { maps, title, skipped };
  };

  // Export maps as TunerPro XDF (so the detection can be used in TunerPro as well)
  ECU.exportXdf = function (maps, labelOf, opt) {
    opt = opt || {};
    const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const h = (n) => '0x' + n.toString(16).toUpperCase();
    const eq = (s, o) => 'X' + ((s && s !== 1) ? '/' + s : '') + (o ? (o > 0 ? '+' : '') + o : '');
    let out = '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Written by Mapsmith -->\n<XDFFORMAT version="1.60">\n<XDFHEADER>\n<flags>0x1</flags>\n<deftitle>' + esc(opt.title || 'Mapsmith export') + '</deftitle>\n<BASEOFFSET offset="0" subtract="0" />\n<DEFAULTS datasizeinbits="16" sigdigits="2" outputtype="1" signed="0" lsbfirst="' + (opt.le ? 1 : 0) + '" float="0" />\n<REGION type="0xFFFFFFFF" startaddress="0x0" size="' + h(opt.size || 0) + '" regionflags="0x0" name="Binary File" desc="" />\n</XDFHEADER>\n';
    let uid = 1;
    for (const m of maps) {
      if (m.zst && m.zst !== (m.cb || 2)) continue;   // interleaved data (EEC functions) has no XDF table form
      const L = labelOf(m), cb = m.cb || 2, le = m.le != null ? m.le : !!opt.le;
      const fl = (sg, l) => h((sg ? 1 : 0) | (l ? 2 : 0) | (m.transposed ? 4 : 0) | (m.fl ? 0x10000 : 0));
      const rows = m.transposed ? m.nx : m.ny, cols = m.transposed ? m.ny : m.nx;   // as stored in memory
      out += '<XDFTABLE uniqueid="' + h(uid++) + '" flags="0x0">\n<title>' + esc(L.n || ('Map at ' + h(m.Z))) + '</title>\n<description>' + esc(L.d || '') + '</description>\n';
      const axisXml = (id, addr, cnt, kind, xcb, unit, s, o, vals) => {
        let a = '<XDFAXIS id="' + id + '" uniqueid="0x0">\n';
        if (addr != null) a += '<EMBEDDEDDATA mmedtypeflags="' + h((kind === 's' ? 1 : 0) | (le ? 2 : 0) | (m.xfl ? 0x10000 : 0)) + '" mmedaddress="' + h(addr) + '" mmedelementsizebits="' + (8 * (xcb || 2)) + '" mmedrowcount="1" mmedcolcount="' + cnt + '" mmedmajorstridebits="0" mmedminorstridebits="0" />\n';
        a += '<units>' + esc(unit || '') + '</units>\n<indexcount>' + cnt + '</indexcount>\n<datatype>0</datatype>\n<unittype>0</unittype>\n<DALINK index="0" />\n';
        if (addr == null) for (let i = 0; i < cnt; i++) a += '<LABEL index="' + i + '" value="' + (vals ? vals[i] : i) + '" />\n';
        a += '<MATH equation="' + eq(s, o) + '">\n<VAR id="X" />\n</MATH>\n</XDFAXIS>\n';
        return a;
      };
      // XDF x = columns in memory, y = rows in memory
      const memX = m.transposed ? { a: m.Y, k: m.ys, u: L.yu, s: L.ys, o: L.yo, v: m.yv } : { a: m.X, k: m.xs, u: L.xu, s: L.xs, o: L.xo, v: m.xv };
      const memY = m.transposed ? { a: m.X, k: m.xs, u: L.xu, s: L.xs, o: L.xo, v: m.xv } : { a: m.Y, k: m.ys, u: L.yu, s: L.ys, o: L.yo, v: m.yv };
      out += axisXml('x', memX.a, cols, memX.k, m.xcb, memX.u, memX.s, memX.o, memX.v);
      out += axisXml('y', rows > 1 ? memY.a : null, rows, memY.k, m.xcb, memY.u, memY.s, memY.o, memY.v);
      out += '<XDFAXIS id="z">\n<EMBEDDEDDATA mmedtypeflags="' + fl(L.sg, le) + '" mmedaddress="' + h(m.Z) + '" mmedelementsizebits="' + (8 * cb) + '" mmedrowcount="' + rows + '" mmedcolcount="' + cols + '" mmedmajorstridebits="0" mmedminorstridebits="0" />\n<units>' + esc(L.u || '') + '</units>\n<decimalpl>' + ECU.decimals(L.s) + '</decimalpl>\n<min>0</min>\n<max>65535</max>\n<outputtype>1</outputtype>\n<MATH equation="' + eq(L.s, L.o) + '">\n<VAR id="X" />\n</MATH>\n</XDFAXIS>\n</XDFTABLE>\n';
    }
    return out + '</XDFFORMAT>\n';
  };

  // ASAP2 / A2L -> maps (src 'a2l'). Supports CHARACTERISTIC VALUE/CURVE/MAP with STD_AXIS (inline),
  // COM_AXIS (AXIS_PTS), FIX_AXIS, RECORD_LAYOUT, COMPU_METHOD (IDENTICAL, LINEAR, RAT_FUNC) and BYTE_ORDER.
  // A2L read once into blocks (the slow part); parseA2l places it on a file, also several times (a2lTransfer).
  ECU.a2lModel = function (text) {
    // tokens: strings, /begin, /end, words; comments removed
    const toks = [];
    const re = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"((?:[^"\\]|\\.)*)"|(\S+)/g;
    let m;
    while ((m = re.exec(text))) { if (m[1] != null) toks.push({ s: m[1] }); else if (m[2] != null) toks.push(m[2]); }
    // build blocks: {type, args:[...], kids:[...]}
    let p = 0;
    const block = (type) => {
      const b = { type, args: [], kids: [] };
      while (p < toks.length) {
        const t = toks[p++];
        if (t === '/begin') { b.kids.push(block(toks[p++])); continue; }
        if (t === '/end') { p++; return b; }
        b.args.push(typeof t === 'object' ? t.s : t);
      }
      return b;
    };
    const top = block('#root');
    const all = {};
    const walk = (b) => { for (const k of b.kids) { (all[k.type] = all[k.type] || []).push(k); walk(k); } };
    walk(top);
    const byName = (type) => { const o = {}; for (const b of all[type] || []) o[b.args[0]] = b; return o; };
    const modc = (all.MOD_COMMON || [])[0];
    let le = false;
    if (modc) { const i = modc.args.indexOf('BYTE_ORDER'); if (i >= 0) le = /LSB_FIRST|MSB_LAST|LITTLE/i.test(modc.args[i + 1]); }   // ASAP2: MSB_LAST = LSB_FIRST = little-endian (TriCore)
    return { a2l: true, all, layouts: byName('RECORD_LAYOUT'), compu: byName('COMPU_METHOD'), axpts: byName('AXIS_PTS'), le };
  };
  // opt: base (file offset = address - base), alias, le, model (from a2lModel), shift(rawAddress) -> extra offset
  // for that characteristic or null to leave it out (used to move a definition onto a related software version).
  ECU.parseA2l = function (text, buf, opt) {
    opt = opt || {};
    const M = opt.model || ECU.a2lModel(text);
    const all = M.all, layouts = M.layouts, compu = M.compu, axpts = M.axpts;
    let le = M.le;
    if (opt.le != null) le = opt.le;
    const SIZE = { UBYTE: 1, SBYTE: 1, UWORD: 2, SWORD: 2, ULONG: 4, SLONG: 4, A_UINT64: 8, A_INT64: 8, FLOAT32_IEEE: 4, FLOAT64_IEEE: 8 };
    const conv = (name) => {
      const c = compu[name]; if (!c) return { s: 1, o: 0, u: '' };
      const kind = c.args[2], unit = c.args[4] || '';
      const ci = c.args.indexOf('COEFFS'), cl = c.args.indexOf('COEFFS_LINEAR');
      if (kind === 'LINEAR' && cl >= 0) { const a = +c.args[cl + 1], b = +c.args[cl + 2]; return { s: 1 / a, o: b, u: unit }; }
      if (kind === 'RAT_FUNC' && ci >= 0) {
        const [a, b, cc, d, e, f] = c.args.slice(ci + 1, ci + 7).map(Number);
        if (a === 0 && d === 0 && e === 0 && b !== 0) return { s: b / f, o: -cc / b, u: unit };   // raw = (b*phys + c) / f
      }
      return { s: 1, o: 0, u: unit, nonlin: kind !== 'IDENTICAL' };
    };
    // record layout -> ordered list of {item, dt}
    const layoutOf = (name) => {
      const L = layouts[name]; if (!L) return null;
      const items = [];
      const a = L.args;
      for (let i = 1; i < a.length; i++) {
        if (/^(NO_AXIS_PTS_[XY]|AXIS_PTS_[XY]|FNC_VALUES)$/.test(a[i])) {
          const item = { item: a[i], pos: +a[i + 1], dt: a[i + 2] };
          if (a[i] === 'FNC_VALUES') item.mode = a[i + 3];
          items.push(item);
        }
      }
      return items.sort((x, y) => x.pos - y.pos);
    };
    const maps = [], skipped = [];
    const readN = (addr, dt) => { const sz = SIZE[dt] || 2; return ECU.readAt(buf, addr, Math.min(sz, 4), false, le); };
    // base address: file offset = address - base. Try common bases, keep the one that fits most items in the file.
    const chars = opt.chars || all.CHARACTERISTIC || [];
    const addrs = opt.base != null && !opt.alias ? [] : (all.CHARACTERISTIC || []).map((c) => parseInt(c.args[3])).filter((x) => isFinite(x));
    const N = buf ? buf.length : Infinity;
    let base = opt.base;
    if (base != null && opt.alias) {
      const inF = (b) => addrs.filter((a) => a - b >= 0 && a - b < N).length;
      const alt = [base, (base + 0x20000000) >>> 0, (base - 0x20000000) >>> 0];
      base = alt.reduce((p, q) => (inF(q) > inF(p) ? q : p), base);
    }
    if (base == null) {
      const cands = [0, 0x80000000, 0xa0000000, 0x800000, 0x400000, 0x10000];
      if (addrs.length) { const mn = Math.min(...addrs); cands.push(mn - (mn % 0x10000)); cands.push(mn & 0xfff00000); }
      let best = 0, bestN = -1;
      for (const b of cands) { const k = addrs.filter((a) => a - b >= 0 && a - b < N).length; if (k > bestN) { best = b; bestN = k; } }
      base = best;
    }
    for (const c of chars) {
      const [name, longId, type, addrS, layout, , cm] = c.args;
      if (!/^(VALUE|CURVE|MAP)$/.test(type)) continue;
      if (opt.only && !opt.only.has(name)) continue;
      const raw = parseInt(addrS), d = opt.shift ? opt.shift(raw, name) : 0;
      if (d == null) continue;
      const addr = raw - base + d;
      if (!(addr >= 0 && addr < N)) { skipped.push(name + ' (address outside the file)'); continue; }
      const lay = layoutOf(layout); if (!lay) { skipped.push(name + ' (no record layout)'); continue; }
      const cv = conv(cm);
      const axd = c.kids.filter((k) => k.type === 'AXIS_DESCR');
      const fnc = lay.find((x) => x.item === 'FNC_VALUES');
      if (!fnc) { skipped.push(name); continue; }
      const sz = SIZE[fnc.dt] || 2;
      if (sz > 4) { skipped.push(name + ' (' + fnc.dt + ' not supported yet)'); continue; }
      const isFloat = /FLOAT/.test(fnc.dt);
      // walk the layout to get offsets and counts
      let off = addr, nx = 1, ny = 1, X = null, Y = null, xcb = 2, ycb = 2, xsg = 'u', ysg = 'u', Z = null, xv = null, yv = null, xfl = false;
      const axis = [axd[0], axd[1]];
      const fix = (ad) => {
        if (!ad) return null;
        const i = ad.args.indexOf('FIX_AXIS_PAR'), j = ad.args.indexOf('FIX_AXIS_PAR_DIST');
        const kd = ad.kids.find((k) => k.type === 'FIX_AXIS_PAR_LIST');
        if (kd) return kd.args.map(Number);
        if (i >= 0) { const [o, sh, n] = ad.args.slice(i + 1, i + 4).map(Number); return Array.from({ length: n }, (_, k) => o + k * Math.pow(2, sh)); }
        if (j >= 0) { const [o, d, n] = ad.args.slice(j + 1, j + 4).map(Number); return Array.from({ length: n }, (_, k) => o + k * d); }
        return null;
      };
      const maxPts = (ad) => (ad ? parseInt(ad.args[3]) : 1);
      nx = type === 'VALUE' ? 1 : maxPts(axis[0]);
      ny = type === 'MAP' ? maxPts(axis[1]) : 1;
      for (const it of lay) {
        const isz = SIZE[it.dt] || 2;
        if (isz > 1 && off % 2) off++;                       // word alignment
        if (it.item === 'NO_AXIS_PTS_X') { nx = readN(off, it.dt); off += isz; }
        else if (it.item === 'NO_AXIS_PTS_Y') { ny = readN(off, it.dt); off += isz; }
        else if (it.item === 'AXIS_PTS_X') { X = off; xcb = isz; xsg = /^S/.test(it.dt) ? 's' : 'u'; if (/FLOAT/.test(it.dt)) xfl = true; off += isz * nx; }
        else if (it.item === 'AXIS_PTS_Y') { Y = off; ycb = isz; ysg = /^S/.test(it.dt) ? 's' : 'u'; off += isz * ny; }
        else if (it.item === 'FNC_VALUES') { Z = off; off += sz * nx * ny; }
      }
      // axes stored elsewhere (COM_AXIS) or fixed axes
      let com = 0; const comMax = [];
      const comAxis = (ad, which) => {
        if (!ad) return;
        const ref = ad.kids.find((k) => k.type === 'AXIS_PTS_REF') || null;
        const refName = ref ? ref.args[0] : (ad.args.indexOf('AXIS_PTS_REF') >= 0 ? ad.args[ad.args.indexOf('AXIS_PTS_REF') + 1] : null);
        if (refName && axpts[refName]) {
          const ap = axpts[refName], aaddr = parseInt(ap.args[2]) - base + (opt.axisShift ? opt.axisShift(refName, d) : d), al = layoutOf(ap.args[4]) || [];
          let o2 = aaddr, n2 = parseInt(ap.args[7]) || 1, at = null, asz = 2, asg = 'u';
          for (const it of al) {
            const isz = SIZE[it.dt] || 2; if (isz > 1 && o2 % 2) o2++;
            if (/^NO_AXIS_PTS/.test(it.item)) { n2 = readN(o2, it.dt); o2 += isz; }
            else if (/^AXIS_PTS/.test(it.item)) { at = o2; asz = isz; asg = /^S/.test(it.dt) ? 's' : 'u'; o2 += isz * n2; }
          }
          if (at != null) {
            com++; comMax.push(parseInt(ap.args[7]) || 0);
            if (which === 'x') { X = at; nx = n2; xcb = asz; xsg = asg; } else { Y = at; ny = n2; ycb = asz; ysg = asg; }
            const ac = conv(ap.args[6]); return ac;
          }
        }
        const f = fix(ad); if (f) { if (which === 'x') { xv = f; nx = f.length; } else { yv = f; ny = f.length; } }
        return conv(ad.args[2]);
      };
      const cx = axis[0] && (X == null) ? comAxis(axis[0], 'x') : (axis[0] ? conv(axis[0].args[2]) : null);
      const cy = axis[1] && (Y == null) ? comAxis(axis[1], 'y') : (axis[1] ? conv(axis[1].args[2]) : null);
      if (Z == null || !(nx >= 1 && ny >= 1 && nx * ny <= 65536)) { skipped.push(name); continue; }
      // what can be checked on the file: counts stored with the data, axes stored with the data or elsewhere
      const chk = { inl: lay.some((x) => /^NO_AXIS_PTS/.test(x.item)), axin: lay.some((x) => /^AXIS_PTS_/.test(x.item)), com, maxX: maxPts(axis[0]), maxY: type === 'MAP' ? maxPts(axis[1]) : 1, comMax, start: addr, end: off };
      const mm = { src: 'a2l', type: type === 'MAP' ? '2D' : '1D', nx, ny, X, Y, Z, cb: sz, fl: isFloat, xcb, ycb, xfl, xs: xsg, ys: ysg, xv, yv, le, raw, d, chk, kind: type,
        lab: { n: name, d: longId + (cv.nonlin ? ' (non-linear conversion shown as raw)' : ''), u: cv.u, s: cv.s, o: cv.o, sg: /^S/.test(fnc.dt) ? 1 : 0 } };
      if (cx) { mm.lab.xs = cx.s; mm.lab.xo = cx.o; mm.lab.xu = cx.u; }
      if (cy) { mm.lab.ys = cy.s; mm.lab.yo = cy.o; mm.lab.yu = cy.u; }
      // COLUMN_DIR: values stored column by column -> show transposed (Z stays row-major)
      if (type === 'MAP' && /COLUMN_DIR/.test(fnc.mode || '')) {
        mm.transposed = true;
        [mm.nx, mm.ny] = [mm.ny, mm.nx]; [mm.X, mm.Y] = [mm.Y, mm.X]; [mm.xcb, mm.ycb] = [mm.ycb, mm.xcb]; [mm.xs, mm.ys] = [mm.ys, mm.xs]; [mm.xv, mm.yv] = [mm.yv, mm.xv];
        [chk.maxX, chk.maxY] = [chk.maxY, chk.maxX];
        const L = mm.lab; [L.xs, L.ys] = [L.ys, L.xs]; [L.xo, L.yo] = [L.yo, L.xo]; [L.xu, L.yu] = [L.yu, L.xu];
      }
      maps.push(mm);
    }
    maps.forEach((x, i) => { x.idx = 'a' + i; x.id = 'a' + x.Z.toString(16) + '_' + i; x.desc = x.Z; });
    return { maps, skipped, base, le };
  };

  /* ---------- a definition of a related software version, moved onto this file ---------- */
  // Does a characteristic placed on this file look right? 0 = no, 1 = nothing to check (fixed axes, single
  // values), 2 = its axes are in order, 3 = also its stored point counts fit (hard to match by chance).
  ECU.a2lCheck = function (buf, m) {
    const N = buf.length, c = m.chk || {};
    if (!(m.Z >= 0) || m.Z + m.cb * m.nx * m.ny > N) return 0;
    let level = 1;
    if (c.inl && m.kind !== 'VALUE') {
      const okX = m.nx >= 2 && m.nx <= Math.max(c.maxX, 2), okY = m.kind !== 'MAP' || (m.ny >= 2 && m.ny <= Math.max(c.maxY, 2));
      if (!okX || !okY) return 0;
    }
    let axes = 0, pts = 0;
    for (const w of ['x', 'y']) {
      const at = w === 'x' ? m.X : m.Y, n = w === 'x' ? m.nx : m.ny, fixed = w === 'x' ? m.xv : m.yv, cb = w === 'x' ? m.xcb : m.ycb;
      if (at == null || fixed || n < 2) continue;
      if (at < 0 || at + cb * n > N) return 0;
      const v = ECU.axisValues(buf, m, w, m.le);
      if (v.every((x) => x === v[0])) continue;                         // empty axis (all points equal): nothing to check
      let k = 1; while (k < n && v[k] > v[k - 1]) k++;
      if (k < Math.max(2, Math.ceil(n / 2))) return 0;                  // rising, at least the first half
      for (let i = k; i < n; i++) if (v[i] !== v[k - 1]) return 0;     // the rest may repeat the last point
      if ((w === 'x' ? m.xcb : m.ycb) === 2 && v[k - 1] === (m.xs === 's' ? 32767 : 65535)) return 0;   // erased flash
      axes++; pts += k;
    }
    if (axes) level = 2;
    if (axes && (c.inl || c.comMax.length) && pts >= 4) level = 3;
    return level;
  };
  // Moves an A2L of a related software version onto this file. Related versions keep most of their calibration
  // in the same order, shifted by a few bytes here and there. Shifts that line up the definition with the maps
  // found in this file get votes. Then, in address order, one shift per stretch is chosen (a path search over
  // the candidate shifts): first for the shared axes (AXIS_PTS, they move on their own), then for the curves and
  // maps, each checked by its stored point counts and axes. Small local shifts the votes missed are searched
  // around the shift of their stretch. Characteristics with nothing to check (fixed axes, single values) are
  // kept only where the checked neighbours on both sides were moved by the same amount.
  // opt: base, model, detected (maps found in buf: [{Z, start}]), peaks (default 24), near (local search, 128).
  // Returns { maps, base, le, fit0, peaks: [{d, votes}], stats }.
  ECU.a2lTransfer = function (text, buf, opt) {
    opt = opt || {};
    const M = opt.model || ECU.a2lModel(text), N = buf.length, le = M.le;
    const base = ECU.parseA2l(null, buf, { model: M, base: opt.base, alias: opt.alias, only: new Set() }).base;
    const addrOf = (b, i) => parseInt(b.args[i]);
    const chars = (M.all.CHARACTERISTIC || []).filter((c) => /^(VALUE|CURVE|MAP)$/.test(c.args[2]) && isFinite(addrOf(c, 3))).sort((p, q) => addrOf(p, 3) - addrOf(q, 3));
    const axes = Object.values(M.axpts || {}).filter((a) => isFinite(addrOf(a, 2))).sort((p, q) => addrOf(p, 2) - addrOf(q, 2));
    const SIZE = { UBYTE: 1, SBYTE: 1, UWORD: 2, SWORD: 2, ULONG: 4, SLONG: 4, FLOAT32_IEEE: 4 };
    // a shared axis at a shift: 3 = stored count fits and points rise, 2 = points rise, 1 = nothing to check (all equal), 0 = no
    const axisLevel = (a, d) => {
      const L = M.layouts[a.args[4]]; if (!L) return 0;
      const items = []; for (let i = 1; i < L.args.length; i++) if (/^(NO_AXIS_PTS_[XY]|AXIS_PTS_[XY])$/.test(L.args[i])) items.push({ item: L.args[i], pos: +L.args[i + 1], dt: L.args[i + 2] });
      items.sort((p, q) => p.pos - q.pos);
      const max = parseInt(a.args[7]) || 0;
      let o = addrOf(a, 2) - base + d, n = max, counted = false, at = null, sz = 2, sg = false;
      for (const it of items) {
        const isz = SIZE[it.dt] || 2; if (isz > 1 && o % 2) o++;
        if (o < 0 || o + isz > N) return 0;
        if (/^NO_AXIS/.test(it.item)) { n = ECU.readAt(buf, o, Math.min(isz, 4), false, le); counted = true; o += isz; } else { at = o; sz = isz; sg = /^S/.test(it.dt); o += isz * n; }
      }
      if (at == null || !(n >= 1 && n <= Math.max(max, 1)) || at + sz * n > N) return 0;
      if (sz > 2 || /FLOAT/.test(a.args[4])) return counted ? 2 : 1;
      const v = []; for (let k = 0; k < n; k++) v.push(ECU.readAt(buf, at + sz * k, sz, sg, le));
      if (n < 2 || v.every((x) => x === v[0])) return 1;
      let k = 1; while (k < n && v[k] > v[k - 1]) k++;
      if (k < Math.max(2, Math.ceil(n / 2))) return 0;
      for (let i = k; i < n; i++) if (v[i] !== v[k - 1]) return 0;
      if (v[k - 1] === (sz === 2 ? (sg ? 32767 : 65535) : sg ? 127 : 255)) return 0;
      return counted && k >= 3 ? 3 : 2;
    };
    // votes: every found map against every curve, map and shared axis of the definition
    const det = opt.detected || ECU.detectInline(buf, { le }).maps;
    const anchors = new Set(); det.forEach((m) => { if (m.start != null) anchors.add(m.start); anchors.add(m.Z); });
    const A = Int32Array.from(anchors), W = opt.window || 0x200000, hist = new Int32Array(2 * W + 1);
    const vote = (o) => { for (let k = 0; k < A.length; k++) { const d = A[k] - o; if (d >= -W && d <= W) hist[d + W]++; } };
    for (const c of chars) if (c.args[2] !== 'VALUE') vote(addrOf(c, 3) - base);
    for (const a of axes) vote(addrOf(a, 2) - base);
    const top = [];
    for (let i = 0; i < hist.length; i++) if (hist[i] >= 4) top.push([i - W, hist[i]]);
    top.sort((p, q) => q[1] - p[1]);
    const peaks = top.slice(0, opt.peaks || 24).map(([d, votes]) => ({ d, votes }));
    if (!peaks.some((p) => p.d === 0)) peaks.push({ d: 0, votes: 0 });
    const SW = opt.switchCost || 3, COST = [1, 0.6, 0.3, 0, -0.3], near = opt.near == null ? 128 : opt.near;
    // one shift per stretch (Viterbi): a fit costs nothing, a misfit 1, a change of shift SW; on a tie the shift
    // with more votes wins. Then small local shifts for what does not fit; a shift that fits 3+ is added.
    const pathOf = (items, levelAt) => {
      const D = peaks.map((p) => p.d), P = peaks.slice(), n = items.length;
      const lv = items.map((it) => D.map((d) => levelAt(it, d)));
      const run = () => {
        const K = D.length, from = new Int16Array(n * K), vmax = Math.max(1, ...P.map((p) => p.votes)), prior = P.map((p) => 0.05 * (1 - p.votes / vmax));
        let prev = D.map((d, k) => (n ? COST[lv[0][k]] : 0) + prior[k]);
        for (let i = 1; i < n; i++) {
          let best = 0; for (let k = 1; k < K; k++) if (prev[k] < prev[best]) best = k;
          const cur = new Array(K);
          for (let k = 0; k < K; k++) {
            const stay = prev[k], sw = prev[best] + SW;
            if (stay <= sw) { cur[k] = stay; from[i * K + k] = k; } else { cur[k] = sw; from[i * K + k] = best; }
            cur[k] += COST[lv[i][k]] + prior[k];
          }
          prev = cur;
        }
        const p = new Int16Array(n);
        if (n) { let k = 0; for (let j = 1; j < K; j++) if (prev[j] < prev[k]) k = j; for (let i = n - 1; i >= 0; i--) { p[i] = k; k = from[i * K + k]; } }
        return p;
      };
      let path = run();
      const found = new Map();
      for (let i = 0; i < n && near; i++) {
        if (lv[i][path[i]] >= 2) continue;
        const d0 = D[path[i]];
        for (let s = 2; s <= near; s += 2) {
          let hit = null;
          for (const d of [d0 + s, d0 - s]) if (!D.includes(d) && levelAt(items[i], d) >= 3) { hit = d; break; }
          if (hit != null) { found.set(hit, (found.get(hit) || 0) + 1); break; }
        }
      }
      const extra = [...found].filter(([, k]) => k >= 3).sort((p, q) => q[1] - p[1]).slice(0, 16).map(([d]) => d);
      if (extra.length) {
        for (const d of extra) { D.push(d); P.push({ d, votes: 0, local: found.get(d) }); }
        for (let i = 0; i < n; i++) for (const d of extra) lv[i].push(levelAt(items[i], d));
        path = run();
      }
      // evidence: the level depends on the shift (a characteristic that fits everywhere tells nothing about its place)
      const ev = lv.map((r) => Math.max(...r) !== Math.min(...r));
      return { d: Array.from(path, (k) => D[k]), lv: Array.from(path, (k, i) => lv[i][k]), ev, extra };
    };
    // 1. shared axes
    const ax = pathOf(axes, axisLevel), axD = new Map();
    axes.forEach((a, i) => { if (ax.lv[i] >= 2) axD.set(a.args[0], ax.d[i]); });
    // 2. curves and maps, their shared axes where step 1 put them
    const place = (c, d) => { const r = ECU.parseA2l(null, buf, { model: M, base, chars: [c], shift: () => d, axisShift: (nm, dd) => (axD.has(nm) ? axD.get(nm) : dd) }); return r.maps[0] || null; };
    const foundZ = new Set(det.map((m) => m.Z));
    const level = (c, d) => { const m = place(c, d); if (!m) return 0; const L = ECU.a2lCheck(buf, m); return L >= 2 && foundZ.has(m.Z) ? 4 : L; };
    // how well the definition fits as it is
    let chk0 = 0, ok0 = 0;
    for (let i = 0; i < chars.length; i += Math.max(1, Math.floor(chars.length / 400))) {
      if (chars[i].args[2] === 'VALUE') continue;
      const m = ECU.parseA2l(null, buf, { model: M, base, chars: [chars[i]] }).maps[0], L = m ? ECU.a2lCheck(buf, m) : 0;
      if (L !== 1) { chk0++; if (L >= 2) ok0++; }
    }
    const fit0 = chk0 ? ok0 / chk0 : 0;
    const seq = chars.filter((c) => c.args[2] !== 'VALUE'), n = seq.length, cp = pathOf(seq, level);
    // characteristics that fit at every shift (values only, axes stored elsewhere): the shift of the nearest one
    // (by address) whose own check decided its place
    const evIdx = []; for (let i = 0; i < n; i++) if (cp.ev[i] && cp.lv[i] >= 2) evIdx.push(i);
    const rawOf = (i) => addrOf(seq[i], 3);
    for (let i = 0, j = 0; i < n; i++) {
      if (cp.ev[i] || !evIdx.length) continue;
      while (j + 1 < evIdx.length && evIdx[j + 1] <= i) j++;
      const L = evIdx[j], R = evIdx[j + 1] != null ? evIdx[j + 1] : evIdx[j], r = rawOf(i);
      const k = evIdx[j] > i ? L : (Math.abs(rawOf(R) - r) < Math.abs(r - rawOf(L)) ? R : L);
      cp.d[i] = cp.d[k]; cp.tie = cp.tie || new Set(); cp.tie.add(i);
    }
    // place along the path: checked ones directly, unchecked ones where the checked neighbours on both sides agree
    const used = new Uint8Array(N), out = [];
    const span = (m) => [Math.max(0, m.chk.start), Math.min(N, Math.max(m.chk.end, m.Z + m.cb * m.nx * m.ny))];
    const free = (m) => { const [a, b] = span(m); for (let i = a; i < b; i++) if (used[i]) return false; return true; };
    const take = (m) => { const [a, b] = span(m); used.fill(1, a, b); out.push(m); };
    for (let i = 0; i < n; i++) {
      const L = cp.lv[i]; if (L < 2) continue;
      const m = place(seq[i], cp.d[i]); m.conf = L === 4 ? 'found map' : cp.tie && cp.tie.has(i) ? 'neighbours' : L >= 3 ? 'counts and axes' : 'axes';
      if (free(m)) take(m);
    }
    let last = -1; const nextS = new Int32Array(n).fill(-1);
    for (let i = n - 1, k = -1; i >= 0; i--) { nextS[i] = k; if (cp.lv[i] >= 2) k = i; }
    for (let i = 0; i < n; i++) {
      if (cp.lv[i] >= 2) { last = i; continue; }
      if (cp.lv[i] !== 1 || last < 0 || nextS[i] < 0 || cp.d[last] !== cp.d[i] || cp.d[nextS[i]] !== cp.d[i]) continue;
      const m = place(seq[i], cp.d[i]); m.conf = 'neighbours'; if (free(m)) take(m);
    }
    // single values: between two checked characteristics that were moved by the same amount
    const sorted = out.filter((m) => m.conf !== 'neighbours').sort((p, q) => p.raw - q.raw), rawS = sorted.map((m) => m.raw);
    for (const c of chars) {
      if (c.args[2] !== 'VALUE') continue;
      const r = addrOf(c, 3);
      let lo = 0, hi = rawS.length - 1, i = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (rawS[mid] <= r) { i = mid; lo = mid + 1; } else hi = mid - 1; }
      const a = sorted[i], b = sorted[i + 1], CLOSE = opt.valueGap || 64;
      if (!a || !b || a.d !== b.d || r - (a.chk.start - a.d + base) > CLOSE + a.cb * a.nx * a.ny + 16 || (b.raw - r) > CLOSE) continue;
      const m = place(c, a.d); if (!m || !ECU.a2lCheck(buf, m) || !free(m)) continue;
      m.conf = 'neighbours'; take(m);
    }
    out.sort((p, q) => p.Z - q.Z);
    out.forEach((x, i) => { x.idx = 'a' + i; x.id = 'a' + x.Z.toString(16) + '_' + i; x.desc = x.Z; });
    const cnt = (k) => out.filter((m) => m.conf === k).length;
    const st = { placed: out.length, found: cnt('found map'), counts: cnt('counts and axes'), axes: cnt('axes'), neighbours: cnt('neighbours'), total: chars.length,
      moved: out.filter((m) => m.d !== 0).length, axesMoved: [...axD.values()].filter((d) => d !== 0).length, axesTotal: axes.length };
    return { maps: out, base, le, fit0, peaks: peaks.concat(cp.extra.map((d) => ({ d, votes: 0, local: true }))), stats: st };
  };

  // Share of the curves and maps (those with something to check) that fit this file as they are.
  ECU.a2lFit = function (buf, maps) {
    let chk = 0, ok = 0;
    for (const m of maps) { if (m.kind === 'VALUE' || !m.chk) continue; const L = ECU.a2lCheck(buf, m); if (L !== 1) { chk++; if (L >= 2) ok++; } }
    return chk ? ok / chk : 0;
  };
  // An A2L on this file: as it is when it fits, otherwise moved (a2lTransfer) when that places more.
  // opt: base, alias, detected (found maps), minFit (0.6). Returns { maps, skipped, fit, moved: transfer result or null }.
  ECU.a2lOnto = function (text, buf, opt) {
    opt = opt || {};
    const model = ECU.a2lModel(text);
    const r = ECU.parseA2l(null, buf, { model, base: opt.base, alias: opt.alias });
    // as it is: the share of the curves and maps with something to check whose counts and axes fit
    let chk = 0, ok = 0;
    for (const m of r.maps) { if (m.kind === 'VALUE') continue; const L = ECU.a2lCheck(buf, m); if (L !== 1) { chk++; if (L >= 2) ok++; } }
    const fit = chk ? ok / chk : 0, asIs = { maps: r.maps, skipped: r.skipped, fit, moved: null, base: r.base, le: r.le };
    if (fit >= (opt.minFit || 0.6) && chk >= 10) return asIs;
    const t = ECU.a2lTransfer(null, buf, { model, base: r.base, detected: opt.detected });
    // moved: only when enough curves and maps were placed by their own check (not just by neighbours); a definition
    // of another ECU family places a few by chance at most
    const curves = (model.all.CHARACTERISTIC || []).filter((c) => /^(CURVE|MAP)$/.test(c.args[2])).length;
    const sm = t.maps.filter((m) => m.kind !== 'VALUE' && m.conf !== 'neighbours').sort((p, q) => p.raw - q.raw), strong = sm.length;
    // related versions: long stretches moved by the same amount; chance hits of another family: scattered shifts
    let inRuns = 0; for (let i = 0, j = 0; i <= sm.length; i++) if (i === sm.length || (i > j && sm[i].d !== sm[j].d)) { if (i - j >= 5) inRuns += i - j; j = i; }
    const movedOk = strong >= Math.max(Math.min(30, Math.ceil(curves / 2)), 0.08 * curves) && inRuns >= 0.9 * strong;
    if (fit >= 0.3 && chk >= 10 && (!movedOk || ok >= strong)) return asIs;
    if (!movedOk) return { maps: [], skipped: r.skipped, fit, moved: null, reject: true, tried: { placed: strong, curves }, base: r.base, le: r.le };
    for (const m of t.maps) {
      m.lab.d = (m.lab.d ? m.lab.d + ' · ' : '') + 'Moved from a related software version (' + (m.d > 0 ? '+' : '') + m.d + ' bytes, placed by: ' +
        (m.conf === 'found map' ? 'a map found in this file' : m.conf === 'counts and axes' ? 'its stored point counts and axes' : m.conf === 'axes' ? 'its axes' : 'its neighbours') + '). Check before you rely on the name.';
      m.lab.moved = m.conf;
    }
    return { maps: t.maps, skipped: [], fit, moved: t, base: t.base, le: t.le };
  };

  /* ---------- logs ---------- */
  // Known FORScan PIDs (Ford Delphi diesel). Each raw channel can give several views.
  // key = PID hash from the .fsl profile; f converts the raw integer.
  ECU.FORSCAN_KNOWN = {
    '0xc7f399f0': [{ name: 'RPM', unit: 'rpm', f: (v) => v / 4 }],
    '0x3a641602': [{ name: 'VSS', unit: 'km/h', f: (v) => v / 128 }],
    '0x3d9b6807': [{ name: 'APP1 pedal', unit: '%', f: (v) => Math.max(0, Math.min(100, (4170 - v) / (4170 - 760) * 100)) }],
    '0x2c724b73': [{ name: 'MFDES fuel (map units)', unit: 'raw', f: (v) => v * 4 }, { name: 'MFDES fuel', unit: 'mg', f: (v) => v / 16 }],
    '0x306f1dbe': [{ name: 'MAP boost', unit: 'kPa abs', f: (v) => (v + 495.5) / 20.434 }],
    '0x9a031070': [{ name: 'VGTDC turbo duty', unit: '%', f: (v) => v / 655.35 }],
    '0xe93f95f8': [{ name: 'MAF air mass', unit: 'g/s', f: (v) => v / 100 }],
    '0x7507509': [{ name: 'IAT intake air', unit: 'C', f: (v) => v - 40 }, { name: 'IAT intake air (K x 10)', unit: 'K x 10', f: (v) => (v - 40) * 10 + 2731 }],
    '0x8d38be76': [{ name: 'ECT coolant', unit: 'C', f: (v) => v - 40 }],
    '0xfd78dfb5': [{ name: 'FRT fuel temperature', unit: 'C', f: (v) => v - 40 }],
    '0x81dad315': [{ name: 'FRP rail pressure', unit: 'bar', f: (v) => v / 10 }],
    // OBD PID 0x0B (MAP, 1 byte): computed by the ECU with its own sensor calibration, so right with another sensor too,
    // but it starts again at 0 above 255 kPa (ECU.unwrapByte puts that back)
    '0x69ff7da': [{ name: 'MAP boost (OBD)', unit: 'kPa abs', f: (v) => v, wrap: 1 }],
  };

  // A 1-byte channel (0-255) that went over 255 starts again at 0. FORScan fills the samples between two readings with a
  // straight line, so a wrap shows as a straight dip from above 200 down to the wrapped reading and back up. The low
  // point is the real reading + 256; the dip is drawn again as a line through it. Returns the number of dips fixed.
  ECU.unwrapByte = function (v) {
    const n = v.length; let fixed = 0;
    for (let k = 1; k + 1 < n; k++) {
      if (!(v[k] < 96 && v[k] <= v[k - 1] && v[k] <= v[k + 1])) continue;
      let s = k, e = k;
      while (s > 0 && v[s - 1] > v[s]) s--;
      while (e + 1 < n && v[e + 1] > v[e]) e++;
      if (!(v[s] > 200 && v[e] > 200 && e - s <= 80 && v[s] - v[k] > 120 && v[e] - v[k] > 120)) continue;
      const low = v[k] + 256;
      for (let j = s + 1; j < k; j++) v[j] = v[s] + (low - v[s]) * (j - s) / (k - s);
      for (let j = k + 1; j < e; j++) v[j] = low + (v[e] - low) * (j - k) / (e - k);
      v[k] = low; fixed++; k = e;
    }
    return fixed;
  };

  // FORScan live log (.fsl version 3): header at 0x30, records from 0x4A as [channels x i32][u32 ms],
  // 0xCDCDDCDC = no value yet, PID profile at the end with [u32 hash][u8 1][u8 unit] per channel.
  ECU.parseFsl = function (buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const poff = dv.getUint32(0x30 + 2 + 4 + 4, true), n = dv.getUint32(0x30 + 2 + 4 + 4 + 4 + 4, true);
    const ch = dv.getUint32(0x46, true), rec = 4 * ch + 4;
    if (!(ch > 0 && ch < 64 && 0x4a + n * rec <= buf.length)) throw new Error('not a FORScan .fsl log (version 3)');
    const t = new Float64Array(n), raw = Array.from({ length: ch }, () => new Float64Array(n));
    for (let k = 0; k < n; k++) {
      const o = 0x4a + k * rec;
      for (let c = 0; c < ch; c++) { const v = dv.getInt32(o + 4 * c, true); raw[c][k] = v === -842146596 ? NaN : v; }
      t[k] = dv.getUint32(o + 4 * ch, true);
    }
    const t0 = t[0]; for (let k = 0; k < n; k++) t[k] = (t[k] - t0) / 1000;
    // carry the last value forward (channels are updated at different rates)
    for (const a of raw) { let last = NaN; for (let k = 0; k < n; k++) { if (isNaN(a[k])) a[k] = last; else last = a[k]; } }
    const chans = [];
    for (let c = 0; c < ch; c++) {
      let hash = null;
      const po = poff + 54 + 12 * c;
      if (po + 6 <= buf.length) hash = '0x' + dv.getUint32(po, true).toString(16);
      const known = hash && ECU.FORSCAN_KNOWN[hash];
      if (known) for (const k of known) {
        const vals = raw[c].map(k.f), fixed = k.wrap ? ECU.unwrapByte(vals) : 0;
        chans.push({ key: hash + ':' + k.name, name: k.name, unit: k.unit, vals, note: fixed ? fixed + ' readings above 255 kPa put back (the 1-byte value had started again at 0)' : undefined });
      }
      else chans.push({ key: hash || 'ch' + c, name: 'Channel ' + (c + 1) + (hash ? ' (' + hash + ')' : ''), unit: 'raw', vals: raw[c] });
    }
    // derived: air per stroke (4 cylinders, 2 intake strokes per revolution) when RPM and MAF exist
    const rpm = chans.find((c) => c.name === 'RPM'), maf = chans.find((c) => c.name === 'MAF air mass');
    if (rpm && maf) {
      const a = new Float64Array(n);
      for (let k = 0; k < n; k++) a[k] = rpm.vals[k] > 300 ? maf.vals[k] * 30000 / rpm.vals[k] : NaN;
      chans.push({ key: 'air', name: 'Air per stroke (derived)', unit: 'mg', vals: a });
      chans.push({ key: 'air6', name: 'Air per stroke / 6 (Delphi #118 axis)', unit: 'mg/6', vals: a.map((x) => x / 6) });
    }
    return { t, chans, n };
  };

  // CSV logs (FORScan, VCDS, others): finds the header row and the first numeric row by itself.
  ECU.parseCsv = function (text) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
    const delim = [';', '\t', ','].map((d) => [d, (lines.slice(0, 20).join('\n').match(new RegExp(d === '\t' ? '\t' : '\\' + d, 'g')) || []).length]).sort((a, b) => b[1] - a[1])[0][0];
    const split = (l) => l.split(delim).map((s) => s.trim().replace(/^"|"$/g, ''));
    const num = (s) => { if (s === '' || s == null) return NaN; const x = Number(String(s).replace(',', delim === ',' ? '' : '.')); return x; };
    let first = -1;
    for (let i = 0; i < Math.min(lines.length, 60); i++) {
      const f = split(lines[i]);
      if (f.length >= 2 && f.filter((s) => isFinite(num(s))).length >= Math.max(2, f.length * 0.6)) { first = i; break; }
    }
    if (first < 1) throw new Error('no header and data rows found');
    // header block: rows above the data with the same number of fields. Names = the row with the
    // longest texts, units = the row right above the data when that is a different row.
    const width = split(lines[first]).length;
    const cand = [];
    for (let i = 0; i < first; i++) { const f = split(lines[i]); if (f.length === width) cand.push(i); }
    if (!cand.length) cand.push(first - 1);
    const avgLen = (i) => { const f = split(lines[i]); return f.reduce((a, s) => a + s.length, 0) / f.length; };
    const nameIdx = cand.reduce((a, b) => (avgLen(b) > avgLen(a) ? b : a));
    const head = split(lines[nameIdx]);
    const unitRow = nameIdx !== first - 1 && cand.includes(first - 1) ? split(lines[first - 1]) : [];
    const rows = lines.slice(first).map(split);
    const nc = head.length, n = rows.length;
    const cols = Array.from({ length: nc }, (_, c) => Float64Array.from(rows, (r) => num(r[c])));
    let tc = head.findIndex((h) => /^(time|zeit|t)\b|time|zeit|stamp/i.test(h));
    const t = tc >= 0 ? cols[tc].slice() : Float64Array.from({ length: n }, (_, k) => k);
    if (tc >= 0 && t.length && t[t.length - 1] > 100000) for (let k = 0; k < n; k++) t[k] /= 1000;   // ms -> s
    const t0 = t[0] || 0; for (let k = 0; k < n; k++) t[k] -= t0;
    const chans = [];
    for (let c = 0; c < nc; c++) {
      if (c === tc) continue;
      // more time columns (VCDS writes one per group): not channels
      if (tc >= 0 && (/^(time|zeit)|stamp/i.test(head[c] || '') || /stamp/i.test(unitRow[c] || ''))) continue;
      if (cols[c].every((x) => isNaN(x))) continue;
      const a = cols[c]; let last = NaN; for (let k = 0; k < n; k++) { if (isNaN(a[k])) a[k] = last; else last = a[k]; }
      // a boost channel from the 1-byte OBD MAP PID starts again at 0 above 255 kPa
      let fixed = 0;
      if (/\bMAP\b|boost|lade|manifold/i.test(head[c] || '')) { let mx = -Infinity, mn = Infinity; for (const x of a) if (!isNaN(x)) { if (x > mx) mx = x; if (x < mn) mn = x; } if (mn >= 0 && mx <= 255) fixed = ECU.unwrapByte(a); }
      chans.push({ key: 'c' + c + ':' + head[c], name: head[c] || 'Column ' + (c + 1), unit: (unitRow[c] && !isFinite(num(unitRow[c]))) ? unitRow[c] : '', vals: a, note: fixed ? fixed + ' readings above 255 put back (1-byte value started again at 0)' : undefined });
    }
    return { t, chans, n };
  };

  // Which maps does a logged value follow, and which set of limiters explains it? An ECU takes the lowest of several
  // limiters, so a map is a limiter when the logged value is never above it; the lowest of all such maps should then
  // match the logged value. Maps with one value in every cell are fixed caps and need no log channels for their axes.
  //   o = { maps, z(m) -> raw values, axis(m, 'x'|'y') -> axis values, chan(m, 'x'|'y') -> log channel values or null,
  //         ch: logged values, idx: sample indices }
  // Returns { list: [{ m, share, n, above, cap }] best first, checked, set: { share, ratio, n, active: [{ m, share }] } }.
  ECU.findLimiters = function (o) {
    const { ch } = o, step = Math.max(1, Math.floor(o.idx.length / 3000)), idx = o.idx.filter((k, t) => t % step === 0);
    const inc = (a) => a.every((v, i) => i === 0 || v > a[i - 1]);
    const list = []; let checked = 0;
    for (const m of o.maps) {
      if (m.nx < 2 && m.ny < 2) continue;
      const z = o.z(m); let at = null, cap = null;
      if (z.length >= 4 && z[0] > 0 && z.every((v) => v === z[0])) { cap = z[0]; at = () => cap; }
      else {
        if (m.nx < 2) continue;
        const cx = o.chan(m, 'x'), cy = m.ny > 1 ? o.chan(m, 'y') : null;
        if (!cx || (m.ny > 1 && !cy)) continue;
        const ax = o.axis(m, 'x'), ay = m.ny > 1 ? o.axis(m, 'y') : [0];
        if (!inc(ax) || (m.ny > 1 && !inc(ay))) continue;
        at = (k) => (!isFinite(cx[k]) || (cy && !isFinite(cy[k])) ? NaN : ECU.interpAt(z, m.nx, m.ny, ECU.axisPos(ax, cx[k]), cy ? ECU.axisPos(ay, cy[k]) : 0));
      }
      checked++;
      let n = 0, hit = 0, above = 0;
      for (const k of idx) { const v = at(k), y = ch[k]; if (!isFinite(v)) continue; n++; if (Math.abs(v - y) <= 0.03 * Math.abs(y)) hit++; else if (y > v) above++; }
      if (n && (hit || cap != null)) list.push({ m, share: hit / n, n, above: above / n, cap, at });
    }
    list.sort((p, q) => q.share - p.share);
    // the limiter set: maps the logged value stays under (at most 3 % of samples above) that it touches at all; a map it
    // follows often may be passed now and then (axes from derived or slow channels, e.g. air mass from MAF)
    const lims = list.filter((x) => (x.above <= 0.03 && (x.share >= 0.02 || x.cap != null)) || (x.share >= 0.2 && x.above <= 0.3)).slice(0, 20);
    const act = new Map(), ratios = []; let n = 0, hit = 0;
    for (const k of idx) {
      const y = ch[k]; let lo = Infinity, who = null;
      for (const l of lims) { const v = l.at(k); if (isFinite(v) && v < lo) { lo = v; who = l; } }
      if (!(lo > 0) || lo === Infinity) continue;
      n++; ratios.push(y / lo);
      if (Math.abs(lo - y) <= 0.03 * Math.abs(y)) { hit++; act.set(who, (act.get(who) || 0) + 1); }
    }
    ratios.sort((p, q) => p - q);
    const set = { n, share: n ? hit / n : 0, ratio: n ? ratios[Math.floor(n / 2)] : NaN, size: lims.length,
      active: [...act].sort((p, q) => q[1] - p[1]).map(([l, c]) => ({ m: l.m, share: c / n, cap: l.cap })) };
    for (const x of list) delete x.at;
    return { list: list.filter((x) => x.share > 0), checked, set };
  };

  // What a name of an axis or a RAM input is about, for checking a label's axis against the input the code passes.
  // Returns 'temperature' | 'pressure' | 'rpm' | 'gear' | 'pedal' | 'air' | 'fuel' | 'speed' | null.
  ECU.axisTopic = function (t) {
    t = String(t || '').toLowerCase().split(/\s+for\s+/)[0];          // "fuel quantity for rail pressure" is about fuel
    if (!t || /unclear|unknown|input 0x|computed|\braw\)?$/.test(t) && !/temperat|pressure|rpm|gear|pedal|air|fuel|speed|kpa|bar\b/.test(t)) return null;
    if (/temperat|°c|\bk x 10\b|\bkelvin\b|\bect\b|\biat\b/.test(t)) return 'temperature';
    if (/pressure|\bkpa\b|\bmap\b|boost|\bbar\b|\bhpa\b|mbar/.test(t)) return 'pressure';
    if (/\brpm\b|engine speed|drehzahl/.test(t)) return 'rpm';
    if (/\bgear\b|gang/.test(t)) return 'gear';
    if (/pedal|accelerator|\bapp\b/.test(t)) return 'pedal';
    if (/air mass|\bmaf\b|air per stroke|luftmasse/.test(t)) return 'air';
    if (/fuel|quantity|menge|injection/.test(t)) return 'fuel';
    if (/vehicle speed|km\/h|\bvss\b/.test(t)) return 'speed';
    return null;
  };
  // A label's axis against the input the code passes: a message when they are about different things, else null.
  ECU.axisMismatch = function (axisName, inputName) {
    const a = ECU.axisTopic(axisName), b = ECU.axisTopic(inputName);
    return a && b && a !== b ? 'the label calls this axis ' + a + ', but the code passes ' + b : null;
  };
  // The same along the chain the input is copied from: chain = [{ a, name, depth }] (depth 0 = the input itself). The
  // chain holds plain copies, so every named variable on it should be about the same thing; the first one that is not
  // gives the message (a variable named like the label but filled from something else is caught too).
  ECU.axisCheck = function (axisName, chain) {
    const k = ECU.axisTopic(axisName); if (!k) return null;
    for (const c of chain) {
      const b = c.name ? ECU.axisTopic(c.name) : null;
      if (b && b !== k) return 'the label calls this axis ' + k + ', but the code ' + (c.depth ? 'fills the input (RAM ' + ECU.hex(chain[0].a) + ') from ' : 'passes ') + c.name + ' (RAM ' + ECU.hex(c.a) + ')';
    }
    return null;
  };

  // PowerPC program code in a big-endian file: many function returns (blr) and stack frames (stwu r1). A HEX / S-record
  // image with a wide address range may hold data in a small part only and still carry the whole program.
  ECU.hasPpcCode = function (buf) {
    let blr = 0, stwu = 0;
    for (let o = 0; o + 4 <= buf.length; o += 4) {
      if (buf[o] === 0x4e && buf[o + 1] === 0x80 && buf[o + 2] === 0x00 && buf[o + 3] === 0x20) blr++;
      else if (buf[o] === 0x94 && buf[o + 1] === 0x21) stwu++;
      if (blr >= 50 && stwu >= 50) return true;
    }
    return false;
  };

  // fractional position of x on an increasing axis (clamped)
  ECU.axisPos = function (ax, x) {
    const n = ax.length;
    if (!(x > ax[0])) return 0;
    if (x >= ax[n - 1]) return n - 1;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ax[mid] <= x) lo = mid; else hi = mid; }
    const d = ax[hi] - ax[lo];
    return lo + (d > 0 ? (x - ax[lo]) / d : 0);
  };
  // bilinear interpolation of map values z (row-major, nx columns) at fractional position (px, py)
  ECU.interpAt = function (z, nx, ny, px, py) {
    const i0 = Math.floor(px), j0 = Math.floor(py), i1 = Math.min(nx - 1, i0 + 1), j1 = Math.min(ny - 1, j0 + 1);
    const fx = px - i0, fy = py - j0;
    const a = z[j0 * nx + i0], b = z[j0 * nx + i1], c = z[j1 * nx + i0], d = z[j1 * nx + i1];
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  };

  /* ---------- scaling ---------- */
  ECU.scaled = (raw, s, o) => raw / (s || 1) + (o || 0);
  // Ford Delphi looks every map up with signed 16-bit loads (lha / cmpw): a raw value above 32767 would be read
  // as negative there, whatever the map shows today. Returns the highest raw value to write, or null (no limit).
  ECU.writeMax = (m, cb) => (m && m.src === 'delphi' && (cb || 2) === 2 && !m.fl ? 32767 : null);
  ECU.toRaw = (val, s, o, signed, cb, fl) => {
    if (fl) return (val - (o || 0)) * (s || 1);          // float: no rounding, no clamping
    const r = Math.round((val - (o || 0)) * (s || 1));
    const bits = cb === 1 ? 8 : cb === 4 ? 32 : 16;
    const lo = signed ? -Math.pow(2, bits - 1) : 0, hi = signed ? Math.pow(2, bits - 1) - 1 : Math.pow(2, bits) - 1;
    return Math.max(lo, Math.min(hi, r));
  };
  ECU.decimals = (s) => (!s || s === 1 ? 0 : s >= 1000 ? 3 : s >= 10 ? 1 : 2);

  /* ---------- checksums with a known algorithm (listed in a label pack) ---------- */
  // type "sum32be": 32-bit sum of the big-endian words from `from` to `to` (the word at `to` included),
  // stored as a big-endian word at `at`; `copies` hold the same value. Found in the boot code of the
  // one Delphi software (boot code check routine) and checked against a stock file and a readout the ECU accepted.
  const rd32 = (b, a) => ((b[a] << 24) | (b[a + 1] << 16) | (b[a + 2] << 8) | b[a + 3]) >>> 0;
  const wr32 = (b, a, v) => { b[a] = v >>> 24; b[a + 1] = (v >>> 16) & 255; b[a + 2] = (v >>> 8) & 255; b[a + 3] = v & 255; };
  ECU.sum32be = function (buf, from, to) {
    let s = 0;
    for (let a = from; a <= to; a += 4) s = (s + rd32(buf, a)) >>> 0;
    return s;
  };
  ECU.checksumState = function (buf, list) {
    const out = [];
    for (const c of list || []) {
      if (c.type !== 'sum32be') continue;
      const from = ECU.parseHex(c.from), to = ECU.parseHex(c.to), at = ECU.parseHex(c.at);
      const copies = (c.copies || []).map(ECU.parseHex);
      // the summed range and the main field are word-aligned (the ECU reads 32-bit words); copies need not be
      const inFile = (a) => isFinite(a) && a >= 0 && a + 4 <= buf.length;
      const fits = [from, to, at].every((a) => inFile(a) && a % 4 === 0) && copies.every(inFile) && from <= to;
      if (!fits) { out.push({ name: c.name || String(c.at), at, error: 'outside the file' }); continue; }
      const calc = ECU.sum32be(buf, from, to), stored = rd32(buf, at);
      const cps = copies.map((a) => ({ at: a, stored: rd32(buf, a) }));
      out.push({ name: c.name || ECU.hex(at), from, to, at, calc, stored, copies: cps, ok: stored === calc && cps.every((x) => x.stored === calc), checkOnly: !!c.checkOnly });
    }
    return out;
  };
  // writes the correct values into buf (the blocks are handled in list order) and returns what was done.
  // Entries marked checkOnly are never written (a wrong boot block sum leaves an ECU dead, not in its loader).
  ECU.fixChecksums = function (buf, list) {
    const res = ECU.checksumState(buf, list);
    for (const r of res) {
      if (r.error || r.ok || r.checkOnly) continue;
      wr32(buf, r.at, r.calc);
      for (const x of r.copies) wr32(buf, x.at, r.calc);
      r.fixed = true;
    }
    return res;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = ECU;
  else root.ECU = ECU;
})(typeof window !== 'undefined' ? window : globalThis);
