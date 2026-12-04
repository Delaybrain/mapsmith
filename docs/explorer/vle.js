/* PowerPC VLE (variable length encoding) code reading for Mapsmith: Bosch MG1 (NXP MPC5777 / e200) and other
   ECUs that run VLE code. Big-endian; an instruction is 32 bits when the top four bits of its first halfword are
   odd (1, 3, 5, 7), else 16 bits. Addresses are built with e_lis + e_or2i / e_add2i / e_add16i / e_addi, or relative
   to the small data bases r13 and r2. Calls are e_bl / se_bl; the first arguments go in r3..r10.
   GPL-3.0-or-later, part of Mapsmith. */
(function (root) {
  'use strict';
  const VLE = {};
  const h16 = (b, o) => (b[o] << 8) | b[o + 1];
  const w32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const sx = (v, bits) => (v << (32 - bits)) >> (32 - bits);
  const hex = (v) => '0x' + (v >>> 0).toString(16).toUpperCase();
  VLE.len = (h) => (((h >>> 12) & 1) ? 4 : 2);
  // 16-bit register fields: 0-7 = r0-r7, 8-15 = r24-r31
  const R4 = (x) => (x < 8 ? x : x + 16);
  const CR = ['ge', 'le', 'ne', 'ns', 'lt', 'gt', 'eq', 'so'];
  // One instruction at file offset o, memory address pc: { len, mn, ops, kind, target, op } where op describes what
  // it does to registers for the walk: { set: r, v } constant, { hi: r, v } upper half, { or / add: r, a, v },
  // { ld: r, a, d } load from a + d, { st }, { mr: d, s }.
  VLE.decode = function (b, o, pc) {
    const h = h16(b, o), n = VLE.len(h);
    let mn = '.short', ops = hex(h), kind = '', target = null, op = null;
    if (n === 2) {
      const t4 = h >>> 12;
      if (h === 0x0004) { mn = 'se_blr'; ops = ''; kind = 'ret'; }
      else if (h === 0x0005) { mn = 'se_blrl'; ops = ''; kind = 'call'; }
      else if (h === 0x0006) { mn = 'se_bctr'; ops = ''; kind = 'jump'; }
      else if (h === 0x0007) { mn = 'se_bctrl'; ops = ''; kind = 'call'; }
      else if (h === 0x0000) { mn = 'se_illegal'; ops = ''; }
      else if ((h & 0xff00) === 0x0100) { const d = R4(h & 15), s = R4((h >> 4) & 15); mn = 'se_mr'; ops = 'r' + d + ', r' + s; op = { mr: d, s }; }
      else if ((h & 0xff00) === 0x0200) { const d = (h & 15) + 8, s = R4((h >> 4) & 15); mn = 'se_mtar'; ops = 'r' + d + ', r' + s; op = { mr: d, s }; }
      else if ((h & 0xff00) === 0x0300) { const d = R4(h & 15), s = ((h >> 4) & 15) + 8; mn = 'se_mfar'; ops = 'r' + d + ', r' + s; op = { mr: d, s }; }
      else if ((h & 0xf800) === 0x4800) { const r = R4(h & 15), v = (h >> 4) & 0x7f; mn = 'se_li'; ops = 'r' + r + ', ' + v; op = { set: r, v }; }
      else if ((h & 0xfc00) === 0x2000) { const r = R4(h & 15), v = ((h >> 4) & 31) + 1; mn = 'se_addi'; ops = 'r' + r + ', ' + v; op = { add: r, a: r, v }; }
      else if ((h & 0xfe00) === 0x2400) { const r = R4(h & 15), v = ((h >> 4) & 31) + 1; mn = 'se_subi'; ops = 'r' + r + ', ' + v; op = { add: r, a: r, v: -v }; }
      else if ((h & 0xfc00) === 0xe800) { const d = sx(h & 0xff, 8) * 2; target = (pc + d) >>> 0; mn = h & 0x100 ? 'se_bl' : 'se_b'; ops = hex(target); kind = h & 0x100 ? 'call' : 'jump'; }
      else if ((h & 0xf800) === 0xe000) { const d = sx(h & 0xff, 8) * 2; target = (pc + d) >>> 0; mn = 'se_b' + (h & 0x400 ? '' : 'n') + CR[(h >> 8) & 3 | 4 * 0]; ops = hex(target); kind = 'cjump'; }
      else if (t4 === 0xc || t4 === 0xa || t4 === 0x8) {   // se_lwz / se_lhz / se_lbz rZ, sd4(rX)
        const sc = t4 === 0xc ? 4 : t4 === 0xa ? 2 : 1, d = ((h >> 8) & 15) * sc, rz = R4((h >> 4) & 15), rx = R4(h & 15);
        mn = t4 === 0xc ? 'se_lwz' : t4 === 0xa ? 'se_lhz' : 'se_lbz'; ops = 'r' + rz + ', ' + d + '(r' + rx + ')'; op = { ld: rz, a: rx, d, w: sc };
      } else if (t4 === 0xd || t4 === 0xb || t4 === 0x9) {
        const sc = t4 === 0xd ? 4 : t4 === 0xb ? 2 : 1, d = ((h >> 8) & 15) * sc, rz = R4((h >> 4) & 15), rx = R4(h & 15);
        mn = t4 === 0xd ? 'se_stw' : t4 === 0xb ? 'se_sth' : 'se_stb'; ops = 'r' + rz + ', ' + d + '(r' + rx + ')'; op = { st: rz, a: rx, d, w: sc };
      } else { mn = 'se_' + hex(h >>> 8); op = { clob: R4(h & 15) }; }
      return { len: 2, mn, ops, kind, target, op };
    }
    const w = w32(b, o), opc = w >>> 26, rd = (w >>> 21) & 31, ra = (w >>> 16) & 31, d16 = sx(w & 0xffff, 16);
    if (opc === 0x1e) {   // e_b / e_bl (bit 6 = 0) or e_bc (bit 6 = 1)
      if (!(w & 0x02000000)) { target = (pc + sx(w & 0x01fffffe, 25)) >>> 0; mn = w & 1 ? 'e_bl' : 'e_b'; ops = hex(target); kind = w & 1 ? 'call' : 'jump'; }
      else { target = (pc + sx(w & 0xfffe, 16)) >>> 0; mn = 'e_bc' + (w & 1 ? 'l' : ''); ops = 'cr' + ((w >>> 18) & 7) + ', ' + hex(target); kind = w & 1 ? 'call' : 'cjump'; }
    } else if (opc === 0x1c) {   // e_li (LI20) or I16A / I16L forms
      if (!(w & 0x8000)) { const v = sx((((w >>> 11) & 0x1f) << 15) | (((w >>> 16) & 0xf) << 11) | (w & 0x7ff), 20); mn = 'e_li'; ops = 'r' + rd + ', ' + v; op = { set: rd, v }; }
      else {
        const xo = (w >>> 11) & 0x1f, ui = (((w >>> 16) & 0x1f) << 11) | (w & 0x7ff), si = sx((rd << 11) | (w & 0x7ff), 16), rA = (w >>> 16) & 31;
        if (xo === 0x1c) { mn = 'e_lis'; ops = 'r' + rd + ', ' + hex(ui); op = { set: rd, v: (ui << 16) >>> 0 }; }
        else if (xo === 0x18) { mn = 'e_or2i'; ops = 'r' + rd + ', ' + hex(ui); op = { or: rd, a: rd, v: ui }; }
        else if (xo === 0x1a) { mn = 'e_or2is'; ops = 'r' + rd + ', ' + hex(ui); op = { or: rd, a: rd, v: (ui << 16) >>> 0 }; }
        else if (xo === 0x11) { mn = 'e_add2i.'; ops = 'r' + rA + ', ' + si; op = { add: rA, a: rA, v: si }; }
        else if (xo === 0x12) { mn = 'e_add2is'; ops = 'r' + rA + ', ' + si; op = { add: rA, a: rA, v: si * 65536 }; }
        else if (xo === 0x13 || xo === 0x15 || xo === 0x16 || xo === 0x17) { mn = 'e_cmp16i'; ops = 'r' + rA + ', ' + si; }
        else { mn = 'e_i16.' + xo; op = { clob: xo >= 0x18 ? rd : rA }; }
      }
    } else if (opc === 0x07) { mn = 'e_add16i'; ops = 'r' + rd + ', r' + ra + ', ' + d16; op = { add: rd, a: ra, v: d16 }; }
    else if (opc === 0x06) {   // SCI8 (e_addi, e_ori ...) and D8 loads / stores
      const xo = (w >>> 12) & 15, F = (w >>> 10) & 1, scl = (w >>> 8) & 3, ui8 = w & 0xff;
      const sci = F ? (((~0) << (8 * scl + 8)) | (ui8 << (8 * scl)) | ((1 << (8 * scl)) - 1)) | 0 : (ui8 << (8 * scl)) >>> 0;
      if (xo === 8) { mn = 'e_addi'; ops = 'r' + rd + ', r' + ra + ', ' + (sci | 0); op = { add: rd, a: ra, v: sci | 0 }; }
      else if (xo === 13) { mn = 'e_ori'; ops = 'r' + ra + ', r' + rd + ', ' + hex(sci); op = { or: ra, a: rd, v: sci >>> 0 }; }
      else { mn = 'e_sci8.' + xo; op = { clob: xo >= 12 ? ra : rd }; }
    } else if (opc === 0x14 || opc === 0x16 || opc === 0x0c || opc === 0x0e) {   // e_lwz e_lhz e_lbz e_lha
      mn = { 0x14: 'e_lwz', 0x16: 'e_lhz', 0x0c: 'e_lbz', 0x0e: 'e_lha' }[opc]; ops = 'r' + rd + ', ' + d16 + '(r' + ra + ')'; op = { ld: rd, a: ra, d: d16, w: opc === 0x14 ? 4 : opc === 0x0c ? 1 : 2 };
    } else if (opc === 0x15 || opc === 0x17 || opc === 0x0d) {   // e_stw e_sth e_stb
      mn = { 0x15: 'e_stw', 0x17: 'e_sth', 0x0d: 'e_stb' }[opc]; ops = 'r' + rd + ', ' + d16 + '(r' + ra + ')'; op = { st: rd, a: ra, d: d16, w: opc === 0x15 ? 4 : opc === 0x0d ? 1 : 2 };
    } else if (opc === 0x1f) { mn = 'x.' + ((w >>> 1) & 0x3ff); ops = 'r' + rd + ', r' + ra + ', r' + ((w >>> 11) & 31); op = { clob: rd, clobA: ra }; }
    else { mn = 'e.' + opc; op = { clob: rd }; }
    return { len: 4, mn, ops, kind, target, op };
  };
  // Is this VLE code? Many se_blr (0x0004) and e_bl calls that land on an even address inside the file.
  VLE.isCode = function (buf, base) {
    base = base || 0;
    let blr = 0, bl = 0, good = 0;
    for (let o = 0; o + 4 <= buf.length; o += 2) {
      const h = h16(buf, o);
      if (h === 0x0004) blr++;
      else if ((h >>> 10) === 0x1e && !(h & 0x200) && (buf[o + 3] & 1)) { bl++; const t = o + sx(w32(buf, o) & 0x01fffffe, 25); if (t >= 0 && t < buf.length && !(t & 1)) good++; }
    }
    return { code: blr >= 500 && good >= 2000 && good > bl * 0.5, blr, bl, good };
  };
  // Memory address of file offset 0 for a read without addresses (.bin). e_lis builds absolute addresses. The program
  // never stores into its flash: 64 KB pages that get stores are RAM or registers and are left out. The window of the
  // file's size that covers the most of the other references gives the rough base; among the windows that cover as
  // many, the one where the axes passed to lookup routines (with their point counts as numbers) rise is the exact one.
  VLE.guessBase = function (buf) {
    const N = buf.length, span = Math.ceil(N / 65536), w = VLE.walk(buf, { base: 0, sda: {} });
    const rd = new Map(), st = new Map();
    for (const r of w.refs) { if (r.ea < 0x10000) continue; const k = r.ea >>> 16, m = r.st ? st : rd; m.set(k, (m.get(k) || 0) + 1); }
    const flash = new Map(); rd.forEach((n, k) => { if ((st.get(k) || 0) <= n * 0.02) flash.set(k, n); });
    const keys = [...flash.keys()].sort((x, y) => x - y), cover = new Map();
    for (const k of keys) for (let b = Math.max(0, k - span + 1); b <= k; b++) {
      if (cover.has(b)) continue; let n = 0; for (const [kk, v] of flash) if (kk >= b && kk < b + span) n += v; cover.set(b, n);
    }
    let top = 0; cover.forEach((n) => { if (n > top) top = n; });
    const cands = [...cover].filter(([, n]) => n >= top * 0.99).map(([b]) => b * 65536);
    if (!cands.length) return 0;
    if (cands.length === 1) return cands[0];
    // exact: call arguments (count, address) whose axis rises at address - base
    const sh = ECUref().shapes(buf, false, 64), pairs = [];
    for (const c of w.calls) {
      const ns = c.r.filter((v) => v != null && v >= 2 && v <= 64), as = c.r.filter((v) => v != null && flash.has(v >>> 16));
      for (const n of ns) for (const a of as) pairs.push([n, a]);
      if (pairs.length > 20000) break;
    }
    let best = cands[0], bn = -1;
    for (const b of cands) { let n = 0; for (const [k, a] of pairs) { const o = a - b; if (o >= 0 && o < N && (sh.rising(o, k, 2) || sh.rising(o, k, 1))) n++; } if (n > bn) { bn = n; best = b; } }
    return best;
  };
  // Small data bases: r13 and r2 set by e_lis + e_or2i / e_add16i in the start-up code (the most frequent values).
  VLE.sdaBases = function (buf, base) {
    const seen = { 2: new Map(), 13: new Map() };
    for (let o = 0; o + 8 <= buf.length; o += 2) {
      const a = VLE.decode(buf, o, o + base); if (a.len !== 4 || !a.op || a.op.set == null || !(a.op.set === 2 || a.op.set === 13) || a.mn !== 'e_lis') continue;
      const b2 = VLE.decode(buf, o + 4, o + 4 + base);
      if (b2.op && (b2.op.or === a.op.set || b2.op.add === a.op.set) && b2.op.a === a.op.set) { const v = (b2.op.or != null ? (a.op.v | b2.op.v) : a.op.v + b2.op.v) >>> 0; const m = seen[a.op.set]; m.set(v, (m.get(v) || 0) + 1); }
    }
    const best = (m) => { let r = null, n = 0; for (const [v, k] of m) if (k > n) { n = k; r = v; } return r; };
    return { r2: best(seen[2]), r13: best(seen[13]) };
  };
  // Walk the code with what is known about r0..r31 (constants, addresses). Reset at returns, unconditional jumps
  // and call targets. For every call: target and r3..r8. Every load / store with a known address: a reference.
  VLE.walk = function (buf, opts) {
    opts = opts || {};
    const base = opts.base || 0, N = buf.length, sda = opts.sda || VLE.sdaBases(buf, base);
    const rg = new Array(32).fill(null), calls = [], refs = [], entries = new Set();
    for (let o = 0; o + 4 <= N; o += 2) { const h = h16(buf, o); if ((h >>> 10) === 0x1e && !(h & 0x200) && (buf[o + 3] & 1)) entries.add(o + sx(w32(buf, o) & 0x01fffffe, 25)); }
    const reset = () => { rg.fill(null); if (sda.r13 != null) rg[13] = sda.r13; if (sda.r2 != null) rg[2] = sda.r2; rg[1] = null; };
    reset();
    for (let o = opts.from || 0, to = Math.min(opts.to || N, N); o + 2 <= to;) {
      if (entries.has(o)) reset();
      const h = h16(buf, o);
      if (h === 0xffff) { o += 2; continue; }
      const i = VLE.decode(buf, o, o + base), p = i.op;
      if (i.kind === 'call') {
        if (i.target != null) calls.push({ pc: o + base, t: i.target, r: [rg[3], rg[4], rg[5], rg[6], rg[7], rg[8], rg[9], rg[10]] });
        for (let k = 3; k <= 12; k++) rg[k] = null; rg[0] = null;
      } else if (i.kind === 'ret' || i.kind === 'jump') reset();
      else if (p) {
        const val = (r) => (r === 0 && p.ld != null ? 0 : rg[r]);
        if (p.set != null) rg[p.set] = p.v >>> 0;
        else if (p.or != null) rg[p.or] = rg[p.a] != null ? (rg[p.a] | p.v) >>> 0 : null;
        else if (p.add != null) rg[p.add] = rg[p.a] != null ? (rg[p.a] + p.v) >>> 0 : null;
        else if (p.mr != null) rg[p.mr] = rg[p.s];
        else if (p.ld != null) { const a = val(p.a); if (a != null) refs.push({ pc: o + base, ea: (a + p.d) >>> 0, w: p.w, ld: true }); rg[p.ld] = null; }
        else if (p.st != null) { const a = val(p.a); if (a != null) refs.push({ pc: o + base, ea: (a + p.d) >>> 0, w: p.w, st: true }); }
        else if (p.clob != null) { rg[p.clob] = null; if (p.clobA != null) rg[p.clobA] = null; }
        if (p.add != null || p.or != null || p.set != null) { const r = p.add != null ? p.add : p.or != null ? p.or : p.set; if (rg[r] != null && r !== 1) refs.push({ pc: o + base, ea: rg[r], built: true }); }
      }
      o += i.len;
    }
    return { calls, refs, sda };
  };
  // Listing of [from, to) for the code view: { addr, len, word, mn, ops, target, kind, ea }.
  VLE.listing = function (buf, from, to, base, opts) {
    const out = [], w = VLE.walk(buf, Object.assign({}, opts, { base, from, to }));
    const ea = new Map(); w.refs.forEach((r) => ea.set(r.pc, r.ea));
    for (let o = from; o + 2 <= Math.min(to, buf.length);) {
      const i = VLE.decode(buf, o, o + base);
      out.push({ addr: o + base, len: i.len, word: i.len === 4 ? w32(buf, o) : h16(buf, o), mn: i.mn, ops: i.ops, target: i.target, kind: i.kind, ea: ea.has(o + base) ? ea.get(o + base) : null, call: i.kind === 'call' });
      o += i.len;
    }
    return out;
  };
  const ECUref = () => root.ECU || (typeof require !== 'undefined' ? require('./core.js') : null);
  // Maps from the code: lookup routines get the map (or its axes and values) in r3..r8.
  VLE.mapsFromCode = function (buf, opts) {
    opts = opts || {};
    const base = opts.base || 0, N = buf.length, w = VLE.walk(buf, { base });
    const off = (v) => { if (v == null) return -1; const o = v - base; return o >= 0 && o < N ? o : -1; };
    const by = new Map(), starts = new Set();
    for (const r of w.refs) { const o = off(r.ea); if (o >= 0) starts.add(o); }
    for (const c of w.calls) {
      const a = c.r.map(off); if (!a.some((x) => x >= 0)) continue;
      const t = c.t - base;   // the routine may lie outside this file (MG1: library at 0x088xxxxx): only its address counts
      if (!by.has(t)) by.set(t, []); by.get(t).push({ pc: c.pc, a });
      for (const x of a) if (x >= 0) starts.add(x);
    }
    const sites = new Map(); by.forEach((l, t) => { if (l.length >= 3) sites.set(t, l); });
    const r = ECUref().mapsFromCalls(buf, sites, starts, { le: false });
    // counts passed as numbers (MG1): added where the other form found nothing at that place
    const cm = VLE.countedMaps(buf, w.calls, base, starts), have = new Set(r.maps.map((m) => m.Z));
    for (const m of cm.maps) if (!have.has(m.Z)) r.maps.push(m);
    r.maps.sort((p, q) => p.Z - q.Z); r.fns = r.fns.concat(cm.fns);
    r.sda = w.sda;
    return r;
  };
  // Maps whose point counts are passed as numbers (MG1: se_li r3, 12; r4 = axis points; r5 = values): per lookup
  // routine, the slots that mostly hold a small constant are counts, the ones that hold file addresses are axes or
  // values. The assignment under which the axes rise in the most calls wins (1D: count + axis + values;
  // 2D: two counts + two axes + values). calls: [{ pc, t, r: [r3..r10] }] with raw register values.
  VLE.countedMaps = function (buf, calls, base, starts) {
    const ECU = ECUref(), N = buf.length, sh = ECU.shapes(buf, false, 64), out = new Map(), fns = [];
    const st = Float64Array.from(starts || []).sort();
    const nextStart = (z) => { let lo = 0, hi = st.length - 1, r = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (st[m] > z) { r = st[m]; hi = m - 1; } else lo = m + 1; } return r; };
    const off = (v) => { if (v == null) return -1; const o = v - base; return o >= 0 && o < N ? o : -1; };
    const isN = (v) => v != null && v >= 2 && v <= 64;
    const axis = (o, n) => { for (const w of [2, 1]) { const a = w === 2 && (o & 1) ? null : sh.rising(o, n, w); if (a) return { w, sg: a }; } return null; };
    const by = new Map(); for (const c of calls) { if (c.t == null) continue; if (!by.has(c.t)) by.set(c.t, []); by.get(c.t).push(c); }
    by.forEach((list, t) => {
      if (list.length < 3) return;
      const S = list[0].r.length, share = (f) => list.filter(f).length / list.length;
      const C = [], A = [];
      for (let k = 0; k < S; k++) { if (share((c) => isN(c.r[k])) >= 0.3) C.push(k); else if (share((c) => off(c.r[k]) >= 0) >= 0.3) A.push(k); }
      if (!C.length || A.length < 2) return;
      // on a tie the axes come in lower registers than the values (rising values must not pass for an axis)
      // on a tie: values in the higher register; for 2D the X axis (the one the values run along) in the higher
      // register of the two axes, as the compiler passes y before x (MG1: r7 = Y, r8 = X)
      const pick = (forms) => { let b = null; for (const f of forms) { const ok = list.filter((c) => f.ax.every(([kc, ka]) => axis(off(c.r[ka]), c.r[kc]))).length;
        const tie = b && ok === b.ok && (f.kv > b.kv || (f.kv === b.kv && f.ax.length === 2 && f.ax[0][1] > f.ax[1][1] && !(b.ax[0][1] > b.ax[1][1])));
        if (!b || ok > b.ok || tie) b = Object.assign({ ok }, f); } return b; };
      const f1 = [], f2 = [];
      for (const kc of C) for (const kx of A) for (const kv of A) if (kv !== kx) f1.push({ ax: [[kc, kx]], kv });
      if (C.length >= 2 && A.length >= 3) for (const c1 of C) for (const c2 of C) if (c1 !== c2) for (const kx of A) for (const ky of A) if (ky !== kx) for (const kv of A) if (kv !== kx && kv !== ky) f2.push({ ax: [[c1, kx], [c2, ky]], kv });
      const b1 = pick(f1), b2 = f2.length ? pick(f2) : null;
      // a routine that gets two counts and three addresses is a 2D lookup when both axes rise in most calls
      const best = b2 && b2.ok >= 3 && b2.ok >= 0.8 * b1.ok ? b2 : b1;
      if (!best || best.ok < 3 || best.ok < list.length * 0.25) return;
      fns.push({ fn: t - base, calls: list.length, kind: best.ax.length === 2 ? 'cnt2' : 'cnt1', slots: [best.kv].concat(best.ax.map((p) => p[1])) });
      for (const c of list) {
        const ax = best.ax.map(([kc, ka]) => { const o = off(c.r[ka]), a = axis(o, c.r[kc]); return a ? { at: o, n: c.r[kc], w: a.w, sg: a.sg } : null; });
        if (ax.some((a) => !a)) continue;
        const z = off(c.r[best.kv]), n = ax.reduce((p, a) => p * a.n, 1); if (z < 0) continue;
        const nx = nextStart(z), cb = nx != null && z + 2 * n > nx && z + n <= nx ? 1 : (z & 1) ? 1 : 2;
        if (z + cb * n > N || out.has(z)) continue;
        const [x, y] = ax;
        out.set(z, { type: y ? '2D' : '1D', nx: x.n, ny: y ? y.n : 1, X: x.at, Y: y ? y.at : null, Z: z, cb, xcb: x.w, ycb: y ? y.w : undefined, xs: x.sg === 's' ? 's' : 'u', ys: y && y.sg === 's' ? 's' : 'u',
          start: z, end: z + cb * n, fn: t - base, pcs: [c.pc], layout: 'code-count' });
      }
    });
    return { maps: [...out.values()].sort((p, q) => p.Z - q.Z), fns };
  };
  VLE.codeMaps = function (buf, existing, opts) {
    opts = opts || {};
    const ic = VLE.isCode(buf, 0); if (!ic.code) return null;
    const base = opts.base != null ? opts.base : VLE.guessBase(buf);   // a .bin read has no addresses
    const r = VLE.mapsFromCode(buf, { base });
    const added = ECUref().addCodeMaps(existing, r.maps, false);
    return { maps: added, base, fns: r.fns, starts: r.starts, sda: r.sda, info: added.length ? { kind: 'Maps from the code (VLE lookup calls)', from: added[0].Z, to: added[added.length - 1].Z, count: added.length, le: false } : null };
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = VLE;
  else root.VLE = VLE;
})(typeof window !== 'undefined' ? window : globalThis);
