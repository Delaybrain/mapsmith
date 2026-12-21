#!/usr/bin/env node
// Mapsmith as an MCP server: gives Claude (Claude Desktop, Claude Code or any MCP client) the
// explorer's tools: open ECU files, list and read maps, compare files, put drive logs on maps, find active
// limiters, edit a working copy and save it under a new name. Uses the same core.js as the browser page.
// Files are read from the local disk and never sent anywhere by this program; the client decides what it
// sends to its model.
//
// Run: node server.js        (speaks MCP over stdin/stdout; no packages needed, Node 18 or later)
// Copyright (c) 2026 Delaybrain. SPDX-License-Identifier: GPL-3.0-or-later (see LICENSE in the repository root)

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ECU = require('../core.js');
const PPC = require('../ppc.js');
const TC = require('../tricore.js');
const C167 = require('../c167.js');
const VLE = require('../vle.js');

const VERSION = '1.5.0';
const log = (...a) => process.stderr.write('[mapsmith] ' + a.join(' ') + '\n');   // stdout is reserved for the protocol

// ------------------------------------------------------------------ label packs (labels/*.js)
function loadPacks() {
  const dir = path.join(__dirname, '..', 'labels'), packs = [];
  if (!fs.existsSync(dir)) return packs;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    try {
      const sandbox = { window: { ECU_LABEL_PACKS: [] } };
      vm.runInNewContext(fs.readFileSync(path.join(dir, f), 'utf8'), sandbox, { filename: f, timeout: 2000 });
      packs.push(...sandbox.window.ECU_LABEL_PACKS);
    } catch (e) { log('label pack', f, 'skipped:', e.message); }
  }
  return packs;
}
const PACKS = loadPacks();

// ------------------------------------------------------------------ state
const S = { A: null, B: null, le: false, maps: [], info: [], ids: [], lab: new Map(), packUsed: null, undo: [], logs: [], li: -1 };

// ------------------------------------------------------------------ detection, same order as the browser's automatic mode
function scan(buf, detection, imgBase) {
  let maps = [], info = [], le = false, tc = null, starts = null;
  const det = detection || 'auto';
  if (det === 'auto' || det === 'delphi') {
    for (const l of det === 'auto' ? [false, true] : [S.le]) {
      const r = ECU.detectDelphi(buf, { le: l });
      if (r.maps.length) { maps = r.maps; info.push(r.info); le = l; break; }
    }
  }
  if ((det === 'auto' && !maps.length) || det === 'inline' || det === 'eec') {
    const cand = [];
    if (det !== 'eec') { cand.push([ECU.detectInline(buf, { le: false }), false, det === 'auto' ? 50 : 1]); cand.push([ECU.detectInline(buf, { le: true }), true, det === 'auto' ? 50 : 1]); }
    if (det !== 'inline') cand.push([ECU.detectEEC(buf), true, det === 'auto' ? 30 : 1]);
    const ok = cand.filter((c) => c[0].maps.length >= c[2]).sort((p, q) => q[0].maps.length - p[0].maps.length);
    if (ok.length) { maps = ok[0][0].maps; le = ok[0][1]; info.push(Object.assign(ok[0][0].info, { le })); }
  }
  // TriCore (Bosch MED17 / EDC17, Siemens): maps found from the calls of the lookup routines in the program code
  if ((det === 'auto' || det === 'inline') && (le || !maps.length)) {
    const c = TC.codeMaps(buf, maps, { base: imgBase });
    if (c) { tc = { base: c.base, globals: c.globals, fns: c.fns }; le = true; starts = c.starts; if (c.maps.length) { maps = maps.concat(c.maps); info.push(c.info); } }
  }
  // C167 (Bosch ME7): maps passed to the lookup routines
  if (!tc && le && (det === 'auto' || det === 'inline') && C167.isCode(buf).code) {
    const c = C167.codeMaps(buf, maps, { base: imgBase != null ? imgBase : 0x800000 });
    if (c) { starts = c.starts; if (c.maps.length) { maps = maps.concat(c.maps); info.push(c.info); } }
  }
  // PowerPC VLE (Bosch MG1): maps passed to the lookup routines, point counts also as numbers
  let vle = null;
  if (!tc && !le && (det === 'auto' || det === 'inline') && !maps.some((m) => m.src === 'delphi')) {
    const c = VLE.codeMaps(buf, maps, { base: imgBase != null ? imgBase : undefined });
    if (c) { vle = { base: c.base, sda: c.sda }; starts = c.starts; if (c.maps.length) { maps = maps.concat(c.maps); info.push(c.info); } }
  }
  // Bosch PowerPC: maps passed to the lookup routines (not for Delphi files, their directory says it all)
  let ppcBase = null;
  if (!tc && !vle && !le && (det === 'auto' || det === 'inline') && !maps.some((m) => m.src === 'delphi')) {
    const c = PPC.codeMaps(buf, maps, { base: imgBase });
    if (c) { ppcBase = c.base; starts = c.starts; if (c.maps.length) { maps = maps.concat(c.maps); info.push(c.info); } }
  }
  // axes that just count up by one over many points are not axes
  maps = maps.filter((m) => !(m.src === 'inline' && ['x', 'y'].some((w) => { if (w === 'y' && m.ny < 2) return false; const a = ECU.axisValues(buf, m, w, le); return a.length >= 12 && a.every((v, i) => !i || v - a[i - 1] === 1); })));
  // tables without axes: when few maps were found, and always in little-endian files (Bosch TriCore keeps axes elsewhere)
  const main = maps.filter((m) => m.src === 'inline' || m.src === 'delphi' || m.src === 'code');
  if (main.length < 50 || le || starts) {
    const span = (m) => { const s = m.start != null ? m.start : m.Z, e = m.end != null ? m.end : m.Z + ECU.span(m); return [s, e - s]; };
    const r = main.length >= 50 ? ECU.detectBlocks(buf, { le, cb: 2, ranges: ECU.denseRanges(main, buf.length, 0.15), avoid: maps.map(span) }) : ECU.detectBlocks(buf, { le, cb: 1, avoid: maps.map(span) });
    if (r.info) info.push(r.info);
    maps = maps.concat(r.maps);
    // with program code: 8-bit tables too, and tables split where the code says a new object starts
    if (starts) {
      if (main.length >= 50) maps = maps.concat(ECU.detectBlocks(buf, { le, cb: 1, ranges: ECU.denseRanges(main, buf.length, 0.15), avoid: maps.map(span) }).maps);
      maps = ECU.splitBlocks(buf, maps, starts, le);
    }
  }
  return { maps, info, le, tc, ppcBase, vle };
}
// which part of the file holds data; a calibration-only read has no program code
function dataSpan(buf) {
  const B = 4096; let used = 0, lo = -1, hi = -1;
  for (let o = 0; o < buf.length; o += B) {
    const a = buf[o]; let empty = a === 0xff || a === 0;
    if (empty) for (let i = o + 1; i < Math.min(buf.length, o + B); i++) if (buf[i] !== a) { empty = false; break; }
    if (!empty) { used++; if (lo < 0) lo = o; hi = Math.min(buf.length, o + B); }
  }
  return { lo, hi, frac: used * B / Math.max(1, buf.length) };
}
function applyLabels() {
  S.lab = new Map(); S.packUsed = null;
  const auto = S.maps.filter((m) => m.src === 'delphi' || m.src === 'inline');
  const minScore = auto.some((m) => m.src === 'delphi') ? 0.6 : 0.8;
  let best = null;
  for (const p of PACKS) {
    const r = ECU.applyPack(S.A.orig, auto, p, S.le, false, minScore);
    if (!best || (r.mode === 'address' && best.mode !== 'address') || (r.mode === best.mode && r.matched.size > best.matched.size)) best = Object.assign(r, { pack: p });
  }
  if (best && best.matched.size) { for (const [id, v] of best.matched) S.lab.set(id, v); S.packUsed = best; }
}

// ------------------------------------------------------------------ map helpers (ports of the page's helpers)
const label = (m) => { const p = S.lab.get(m.id); return Object.assign({}, m.sg ? { sg: 1 } : {}, p ? p.label : {}, m.lab || {}); };
const signed = (m) => !!label(m).sg;
const name = (m) => label(m).n || '';
const title = (m) => '#' + m.idx + ' ' + (name(m) || (m.src === 'block' ? 'possible table (no axes)' : 'unnamed map'));
const scale = (m) => { const L = label(m), s = +L.s || 1; return { s, o: +L.o || 0, dec: m.fl ? 3 : ECU.decimals(s), unit: L.u || (s === 1 && !m.fl ? 'raw' : '') }; };
const vals = (buf, m) => ECU.values(buf, m, signed(m), S.le);
const scaled = (buf, m) => { const d = scale(m); return vals(buf, m).map((v) => ECU.scaled(v, d.s, d.o)); };
function axis(m, which, buf) {
  const L = label(m), raw = ECU.axisValues(buf || S.A.work, m, which, S.le);
  const div = +(which === 'x' ? L.xs : L.ys) || 1, off = +(which === 'x' ? L.xo : L.yo) || 0;
  return { raw, vals: raw.map((v) => v / div + off), unit: (which === 'x' ? L.xu : L.yu) || '', dec: div === 1 && Number.isInteger(off) ? 0 : (Math.abs(div) >= 100 ? 2 : 1) };
}
const fmt = (v, dec) => (!isFinite(v) ? '' : dec ? (+v).toFixed(dec) : String(Math.round(v)));
const pct = (a, b) => (b ? (a - b) / Math.abs(b) * 100 : NaN);
const changed = (m) => { const a = S.A.work, o = S.A.orig, n = ECU.span(m); for (let i = 0; i < n; i++) if (a[m.Z + i] !== o[m.Z + i]) return true; return false; };
const differsB = (m) => { if (!S.B || m.Z + ECU.span(m) > S.B.orig.length) return false; const a = S.A.work, b = S.B.orig, n = ECU.span(m); for (let i = 0; i < n; i++) if (a[m.Z + i] !== b[m.Z + i]) return true; return false; };
function findMap(ref) {
  if (!S.A) throw new Error('Open an ECU file first (open_ecu_file).');
  const s = String(ref == null ? '' : ref).trim();
  let m = null;
  if (/^#?[a-z]?\d+$/i.test(s)) m = S.maps.find((x) => String(x.idx).toLowerCase() === s.replace('#', '').toLowerCase());   // 118, #118, #c12 (from the code), #b3 (tables)
  else if (/^0x[0-9a-f]+$/i.test(s)) { const a = parseInt(s, 16); m = S.maps.find((x) => x.Z === a || x.desc === a); }
  if (!m && s) { const q = s.toLowerCase(), hits = S.maps.filter((x) => name(x).toLowerCase().includes(q)); if (hits.length === 1) m = hits[0]; else if (hits.length > 1) throw new Error('"' + s + '" matches ' + hits.length + ' maps: ' + hits.slice(0, 12).map(title).join('; ') + '. Use the number.'); }
  if (!m) throw new Error('No map "' + s + '". Use a number like 118, an address like 0x64DE0 or a unique part of the name.');
  return m;
}
function grid(m, values, d) {
  const ax = axis(m, 'x'), ay = m.ny > 1 ? axis(m, 'y') : null, rows = [];
  rows.push((ay ? (ay.unit || 'Y') + ' \\ ' : '') + (ax.unit || 'X') + '\t' + ax.vals.map((v) => fmt(v, ax.dec)).join('\t'));
  for (let r = 0; r < m.ny; r++) rows.push((ay ? fmt(ay.vals[r], ay.dec) : '') + '\t' + values.slice(r * m.nx, (r + 1) * m.nx).map((v) => fmt(v, d)).join('\t'));
  return rows.join('\n');
}

// ------------------------------------------------------------------ logs
const curLog = () => S.logs[S.li] || null;
function chan(L, ref) {
  if (!ref) return null;
  const q = String(ref).toLowerCase();
  return L.chans.find((c) => c.key === ref) || L.chans.find((c) => c.name.toLowerCase() === q) || L.chans.find((c) => c.name.toLowerCase().includes(q)) || null;
}
function guessChannel(L, which, m) {
  const Lb = label(m), ax = axis(m, which);
  const unit = (which === 'x' ? Lb.xu : Lb.yu) || '', hint = unit ? '' : ECU.axisHint(ax.raw);
  const find = (re) => L.chans.find((c) => re.test(c.name)) || null;
  if (/rpm/i.test(unit) || /engine speed/.test(hint)) return find(/^rpm$|engine speed|drehzahl|motordrehzahl|\brpm\b/i);
  if (/fuel quantity/i.test(unit)) return find(/map units|fuel|menge/i);
  if (/MAP|boost/i.test(unit)) return find(/^MAP boost \(OBD\)/) || find(/^MAP boost|boost|ladedruck|manifold/i);
  if (/air mass/i.test(unit)) return find(/Air per stroke \/ 6/);
  if (/K x 10/i.test(unit) || /K x 10/.test(hint)) return find(/K x 10/);
  return null;
}
const increasing = (a) => a.every((v, i) => i === 0 || v > a[i - 1]);
function window_(L, a) {
  const find = (t) => { let lo = 0, hi = L.n - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (L.t[mid] < t) lo = mid + 1; else hi = mid; } return lo; };
  const i0 = a.time_from != null ? find(+a.time_from) : 0, i1 = a.time_to != null ? Math.max(i0, find(+a.time_to)) : L.n - 1;
  return [i0, i1];
}
function filterFn(L, a) {
  const fc = a.filter_channel ? chan(L, a.filter_channel) : null;
  if (a.filter_channel && !fc) throw new Error('No log channel "' + a.filter_channel + '".');
  const v = +(a.filter_value != null ? a.filter_value : 0), le = a.filter_op === '<=';
  return { fc, pass: (k) => !fc || (le ? fc.vals[k] <= v : fc.vals[k] >= v), text: fc ? fc.name + ' ' + (le ? '<=' : '>=') + ' ' + v : 'no filter' };
}

// ------------------------------------------------------------------ editing (working copy of A, pack copies follow)
function writeCells(m, changes, what) {
  const rec = [], cb = ECU.cellBytes(m), buf = S.A.work, fl = !!m.fl;
  const cps = ECU.packCopies(label(m)).filter((c) => ECU.copyDiff(S.A.orig, m, c, S.le) === 0);
  const put = (o, v) => { rec.push({ o, cb, fl, before: ECU.readAt(buf, o, cb, false, S.le, fl) }); ECU.writeAt(buf, o, cb, v, S.le, fl); };
  const wmax = ECU.writeMax(m, cb); let capped = 0;
  for (const ch of changes) {
    let raw = ch.raw; const k = ch.k;
    if (wmax != null && raw > wmax) { raw = wmax; capped++; }
    const v = fl ? raw : cb === 4 ? raw >>> 0 : raw & (cb === 1 ? 0xff : 0xffff);
    put(ECU.cellAddr(m, k), v);
    for (const c of cps) if (k >= c.from && k <= c.to) put(c.at + cb * (k - c.from), v);
  }
  const real = rec.filter((x) => x.before !== ECU.readAt(buf, x.o, x.cb, false, S.le, x.fl));
  if (!real.length) return { changedWords: 0, copies: cps.length, capped };
  S.undo.push({ what, rec });
  return { changedWords: real.length, copies: cps.length, capped };
}

// ------------------------------------------------------------------ tools
const TOOLS = [];
const tool = (name, description, props, required, run) => TOOLS.push({ name, description, inputSchema: { type: 'object', properties: props, required: required || [], additionalProperties: false }, run });
const str = (d) => ({ type: 'string', description: d }), num = (d) => ({ type: 'number', description: d }), bool = (d) => ({ type: 'boolean', description: d });

tool('open_ecu_file', 'Open an ECU flash file from disk as file A (the file you analyse and edit) or as file B (for comparison, e.g. stock or a bought map). Finds the maps automatically (Delphi map directory, Bosch-style inline axes, Ford EEC functions, tables without axes) and names them when a label pack knows the software. Returns a summary.',
  { path: str('Full path of the .bin / .ori file, or an Intel HEX / Motorola S-record file (.hex, .s19 ...)'), slot: { type: 'string', enum: ['A', 'B'], description: 'A (default) or B' }, detection: { type: 'string', enum: ['auto', 'delphi', 'inline', 'eec'], description: 'Map detection, default auto' },
    definition: str('Optional: full path of an ASAP2 .a2l or TunerPro .xdf for file A. Its maps (with names, axes and scaling) replace the automatic detection.') }, ['path'],
  (a) => {
    const p = path.resolve(String(a.path)), raw = new Uint8Array(fs.readFileSync(p));
    // HEX / S-record: one flat image from the lowest address on; offsets in all tools are then counted from img.base
    const img = ECU.parseImage(raw);
    if (img && img.error) throw new Error(path.basename(p) + ': ' + img.error + '.');
    let buf = img ? img.buf : raw;
    const imgNote = img ? ' Read as ' + (img.fmt === 'ihex' ? 'Intel HEX' : 'S-record') + ': file offset 0 = address ' + ECU.hex(img.base) + ' (use base ' + ECU.hex(img.base) + ' in disassemble / who_reads).' +
      (img.bad ? ' WARNING: ' + img.bad + ' lines with a wrong checksum.' : '') + (img.dropped.length ? ' Left out far-away blocks at ' + img.dropped.map((g) => ECU.hex(g[0])).join(', ') + '.' : '') : '';
    if (a.slot === 'B') {
      if (!S.A) throw new Error('Open file A first.');
      if (img && S.A.img) buf = ECU.imageAt(img, S.A.img.base, S.A.orig.length);
      S.B = { name: path.basename(p), path: p, orig: buf, img };
      const diff = S.maps.filter(differsB).length;
      return 'File B: ' + S.B.name + ' (' + buf.length + ' bytes' + (buf.length !== S.A.orig.length ? ', NOT the same size as A' : '') + '). ' + diff + ' of ' + S.maps.length + ' maps differ from A. Use compare_files for the details.' + imgNote;
    }
    S.A = { name: path.basename(p), path: p, orig: buf, work: buf.slice(), img };
    S.undo = []; S.ids = ECU.softwareIds(buf);
    let r;
    if (a.definition) {
      const dp = path.resolve(String(a.definition)), text = fs.readFileSync(dp, 'latin1');
      const isXdf = /\.xdf$/i.test(dp) || /<XDFFORMAT/i.test(text.slice(0, 2000));
      const d = isXdf ? ECU.parseXdf(text) : ECU.a2lOnto(text, buf, Object.assign({ detected: scan(buf, 'auto', img ? img.base : undefined).maps.filter((m) => /^(inline|delphi|code)$/.test(m.src)) }, img ? { base: img.base, alias: true } : {}));
      if (d.reject) throw new Error(path.basename(dp) + ' does not fit ' + S.A.name + ': as it is ' + Math.round(d.fit * 100) + ' % of its curves and maps fit, moved only ' + d.tried.placed + ' of ' + d.tried.curves + ' could be placed by their own axes. Probably another ECU family. Not loaded.');
      const inFile = d.maps.filter((m) => m.Z + ECU.span(m) <= buf.length);
      if (!inFile.length) throw new Error('No map of ' + path.basename(dp) + ' lies inside ' + S.A.name + (d.skipped && d.skipped.length ? ' (' + d.skipped.length + ' skipped)' : '') + '.');
      inFile.forEach((m, i) => { m.idx = i + 1; });
      r = { maps: inFile, info: [{ kind: (isXdf ? 'XDF ' : 'A2L ') + path.basename(dp) + (d.moved ? ' (another software version: moved onto this file, ' + Math.round(d.fit * 100) + ' % fit as it was; ' + d.moved.stats.found + ' placed on maps found here, ' + d.moved.stats.counts + ' by stored counts and axes, ' + (d.moved.stats.axes + d.moved.stats.neighbours) + ' by axes or neighbours; names are guesses, about 1 in 10 can be wrong)' : ''), count: inFile.length }], le: inFile.filter((m) => m.le).length * 2 > inFile.length };
    } else r = scan(buf, a.detection, img ? img.base : undefined);
    S.maps = r.maps; S.info = r.info; S.le = r.le; S.tc = r.tc || null; S.tcRefs = null; S.ppcBase = r.ppcBase || 0; S.vle = r.vle || null;
    // C167 (Bosch ME7): disassemble reads it; a read without addresses runs from 0x800000
    S.c167 = !S.tc && S.le && C167.isCode(buf).code ? { dpps: C167.dpps(buf), base: img ? img.base : 0x800000 } : null;
    if (a.definition) { S.lab = new Map(); S.packUsed = null; } else applyLabels();
    { const sp = dataSpan(buf); S.calOnly = sp.lo >= 0 && sp.frac < 0.4 && !S.tc && !S.c167 && !(!S.le && ECU.hasPpcCode(buf)) ? sp : null; }
    S.values = null; S.refs = null; S.sda = null;
    const named = S.maps.filter((m) => name(m)).length, cs = checksumText();
    return ['File A: ' + S.A.name + ' (' + buf.length + ' bytes, ' + (S.le ? 'little' : 'big') + '-endian)',
      'Software: ' + (S.ids.slice(0, 4).join(', ') || 'no ID found'),
      'Maps: ' + S.maps.length + ' (' + (S.info.map((i) => i.kind + ' ' + i.count).join(', ') || 'none') + ')',
      'Names: ' + (a.definition ? named + ' named from the definition file' : S.packUsed ? named + ' named from "' + S.packUsed.pack.name + '" (' + (S.packUsed.mode === 'address' ? 'exact software match' : 'matched by map shape, check them') + ')' : 'none (no label pack for this software)'),
      'Checksums: ' + cs].concat(imgNote ? [imgNote.trim()] : [], S.tc ? ['Code: TriCore, memory address of file offset 0 = ' + ECU.hex(S.tc.base) + ' (disassemble and who_reads use it by default); ' + S.tc.fns.length + ' lookup routines found, ' + S.maps.filter((m) => m.src === 'code').length + ' maps found only from their calls.'] : [], !S.tc && S.maps.some((m) => m.src === 'code') ? ['Code: PowerPC' + (S.vle ? ' VLE' : '') + ', memory address of file offset 0 = ' + ECU.hex(S.vle ? S.vle.base : S.ppcBase) + ' (used by disassemble and who_reads); ' + S.maps.filter((m) => m.src === 'code').length + ' maps found only from the calls of lookup routines.'] : [], S.calOnly ? ['Contents: data only in ' + ECU.hex(S.calOnly.lo) + '-' + ECU.hex(S.calOnly.hi - 1) + ' (a read of the calibration area). No program code: disassemble, who_reads and list_values cannot work on it.'] : [],
      S.packUsed && S.packUsed.mode === 'address' && (S.packUsed.pack.templates || []).length ? ['Templates: ' + S.packUsed.pack.templates.length + ' experimental templates for this software (list_templates).'] : []).join('\n');
  });

tool('list_maps', 'List the maps of file A with number, name, size, address and unit. Filter by text, named maps, maps that differ from B or maps you edited.',
  { query: str('Text in the name, a #number or an address'), named_only: bool('Only maps with a name'), differs_from_b: bool('Only maps that differ from file B'), edited: bool('Only maps changed in the working copy'), limit: num('Default 80'), offset: num('Default 0') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const q = (a.query || '').toLowerCase();
    let ms = S.maps.filter((m) => (!a.named_only || name(m)) && (!a.differs_from_b || differsB(m)) && (!a.edited || changed(m)) &&
      (!q || (title(m) + ' ' + ECU.hex(m.Z) + ' ' + ECU.hex(m.desc || 0)).toLowerCase().includes(q)));
    const total = ms.length, off = +a.offset || 0, lim = Math.min(400, +a.limit || 80);
    ms = ms.slice(off, off + lim);
    return total + ' maps' + (total > ms.length ? ' (showing ' + (off + 1) + '–' + (off + ms.length) + ')' : '') + '\n' +
      ms.map((m) => title(m) + ' | ' + m.nx + (m.ny > 1 ? 'x' + m.ny : '') + ' | ' + ECU.hex(m.Z) + ' | ' + (scale(m).unit || '') + (changed(m) ? ' | edited' : '') + (differsB(m) ? ' | differs from B' : '') + (S.lab.get(m.id) && S.lab.get(m.id).how === 'shape' ? ' | name by shape' : '')).join('\n');
  });

tool('read_map', 'Read one map of file A: name, unit, scaling, axes and all values as a table (rows = Y axis, columns = X axis). With file B open, also B and the difference in percent. Notes from the label pack and known copies are included.',
  { map: str('Map number (118), address (0x64DE0) or unique part of the name'), raw: bool('Raw stored numbers instead of scaled values'), show: { type: 'string', enum: ['A', 'B', 'diff', 'all'], description: 'Default all' } }, ['map'],
  (a) => {
    const m = findMap(a.map), L = label(m), d = a.raw ? { s: 1, o: 0, dec: 0, unit: 'raw' } : scale(m);
    const A = vals(S.A.work, m).map((v) => ECU.scaled(v, d.s, d.o)), O = vals(S.A.orig, m);
    const out = [title(m), m.nx + (m.ny > 1 ? ' x ' + m.ny : '') + ' values at ' + ECU.hex(m.Z) + ', ' + (d.unit || 'raw') + (a.raw ? '' : (d.s !== 1 || d.o ? ' (raw / ' + d.s + (d.o ? ' + ' + d.o : '') + ')' : '')) + ', ' + ECU.cellBytes(m) * 8 + '-bit' + (signed(m) ? ' signed' : '') + ', source ' + m.src];
    if (L.d) out.push('Note: ' + L.d);
    if (!S.le && !S.calOnly) lookupLines(m).forEach((l) => out.push(l));
    const cps = ECU.packCopies(L); if (cps.length) out.push('Known copies (written together with this map by edit_map): ' + cps.map((c) => ECU.hex(c.at) + ' cells ' + c.from + '–' + c.to + (ECU.copyDiff(S.A.orig, m, c, S.le) ? ' (differs in this file, not written)' : '')).join('; '));
    const edited = vals(S.A.work, m).filter((v, k) => v !== O[k]).length; if (edited) out.push(edited + ' cells edited in the working copy.');
    const show = a.show || 'all';
    if (show === 'A' || show === 'all') out.push('\nA:\n' + grid(m, A, d.dec));
    if (S.B && m.Z + ECU.span(m) <= S.B.orig.length) {
      const B = vals(S.B.orig, m).map((v) => ECU.scaled(v, d.s, d.o)), nd = B.filter((v, k) => v !== A[k]).length;
      out.push('\nFile B (' + S.B.name + '): ' + nd + ' of ' + B.length + ' cells differ.');
      if (nd && (show === 'B' || show === 'all')) out.push('B:\n' + grid(m, B, d.dec));
      if (nd && (show === 'diff' || show === 'all')) out.push('A vs B in %:\n' + grid(m, A.map((v, k) => pct(v, B[k])), 1));
      const bx = ECU.axisValues(S.B.orig, m, 'x', S.le), by = m.ny > 1 ? ECU.axisValues(S.B.orig, m, 'y', S.le) : [];
      if (JSON.stringify(bx) !== JSON.stringify(axis(m, 'x').raw)) out.push('X axis in B: ' + bx.join(', '));
      if (m.ny > 1 && JSON.stringify(by) !== JSON.stringify(axis(m, 'y').raw)) out.push('Y axis in B: ' + by.join(', '));
    }
    return out.join('\n');
  });

tool('compare_files', 'Everything that differs between file A and file B (or, with against="original", between your working copy and the file as opened): maps with changed cells, range and mean change in percent, changed axes, and changed bytes outside the detected maps (unknown tables, copies, checksums, program code).',
  { against: { type: 'string', enum: ['B', 'original'], description: 'Default B if open, else original' }, limit: num('Maps to list, default 60') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const useB = S.B && a.against !== 'original', R = useB ? S.B.orig : S.A.orig, W = S.A.work, len = Math.min(R.length, W.length);
    const cover = new Uint8Array(len), mark = (s, n) => { if (s == null) return; for (let i = Math.max(0, s); i < Math.min(len, s + n); i++) cover[i] = 1; };
    const rows = [];
    for (const m of S.maps) {
      mark(m.Z, ECU.span(m)); if (m.X != null && !m.xv) mark(m.X, ECU.axisSpan(m, 'x')); if (m.Y != null && !m.yv) mark(m.Y, ECU.axisSpan(m, 'y'));
      if (m.Z + ECU.span(m) > len) continue;
      const x = vals(W, m), y = vals(R, m); let n = 0, up = 0, mx = -Infinity, mn = Infinity, sum = 0, cnt = 0;
      for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) { n++; if (x[k] > y[k]) up++; if (y[k]) { const p = pct(x[k], y[k]); sum += p; cnt++; mx = Math.max(mx, p); mn = Math.min(mn, p); } }
      const axd = (m.X != null && !m.xv && JSON.stringify(ECU.axisValues(W, m, 'x', S.le)) !== JSON.stringify(ECU.axisValues(R, m, 'x', S.le))) || (m.ny > 1 && m.Y != null && !m.yv && JSON.stringify(ECU.axisValues(W, m, 'y', S.le)) !== JSON.stringify(ECU.axisValues(R, m, 'y', S.le)));
      if (n || axd) rows.push({ m, n, up, dn: n - up, mx, mn, mean: cnt ? sum / cnt : NaN, axd });
    }
    let total = 0, inside = 0; const runs = [];
    for (let i = 0; i < len; i++) { if (W[i] === R[i]) continue; total++; if (cover[i]) { inside++; continue; } const l = runs[runs.length - 1]; if (l && i - l.to <= 8) { l.to = i; l.n++; } else runs.push({ from: i, to: i, n: 1 }); }
    const areas = [];
    const pk = S.packUsed && S.packUsed.mode === 'address' ? S.packUsed.pack : null;
    if (pk) { (pk.regions || []).forEach((r) => areas.push({ from: ECU.parseHex(r.from), to: ECU.parseHex(r.to), name: r.name })); if (pk.dtcs) areas.push({ from: ECU.parseHex(pk.dtcs.at), to: ECU.parseHex(pk.dtcs.at) + (pk.dtcs.cb || 2) * pk.dtcs.n - 1, name: 'fault code list' }); (pk.checksums || []).filter((c) => c.type).forEach((c) => { areas.push({ from: ECU.parseHex(c.at), to: ECU.parseHex(c.at) + 3, name: 'checksum of the ' + c.name }); (c.copies || []).forEach((x) => areas.push({ from: ECU.parseHex(x), to: ECU.parseHex(x) + 3, name: 'copy of the ' + c.name + ' checksum' })); areas.push({ from: ECU.parseHex(c.from), to: ECU.parseHex(c.to) + 3, name: c.name }); }); }
    const areaOf = (r) => { const h = areas.filter((x) => r.from <= x.to && r.to >= x.from).sort((p, q) => (p.to - p.from) - (q.to - q.from)); return h.length ? h[0].name : ''; };
    rows.sort((p, q) => q.n - p.n);
    const p1 = (v) => (!isFinite(v) ? '-' : (v > 0 ? '+' : '') + v.toFixed(1) + '%');
    const out = ['A (' + S.A.name + ') vs ' + (useB ? 'B (' + S.B.name + ')' : 'the original of A') + ': ' + rows.length + ' of ' + S.maps.length + ' maps differ, ' + total + ' bytes changed, ' + (total ? Math.round(inside / total * 100) : 100) + '% inside detected maps.'];
    out.push('map | changed cells | range | mean | up/down | axes');
    rows.slice(0, Math.min(300, +a.limit || 60)).forEach((r) => out.push(title(r.m) + ' (' + ECU.hex(r.m.Z) + ') | ' + r.n + '/' + (r.m.nx * r.m.ny) + ' | ' + (isFinite(r.mn) ? p1(r.mn) + '..' + p1(r.mx) : 'new values') + ' | ' + p1(r.mean) + ' | ' + r.up + '/' + r.dn + ' | ' + (r.axd ? 'changed' : '')));
    if (rows.length > (+a.limit || 60)) out.push('... ' + (rows.length - (+a.limit || 60)) + ' more maps');
    if (runs.length) { out.push('\nChanged bytes outside the detected maps (' + runs.length + ' areas):'); runs.slice(0, 60).forEach((r) => out.push(ECU.hex(r.from) + (r.to > r.from ? '-' + ECU.hex(r.to) : '') + ' | ' + r.n + ' bytes | ' + areaOf(r))); }
    return out.join('\n');
  });

tool('open_log', 'Open a drive log (FORScan .fsl or CSV from FORScan, VCDS and others). Lists the channels with their ranges. Several logs can be open; the last opened one is used.',
  { path: str('Full path of the log file') }, ['path'],
  (a) => {
    const p = path.resolve(String(a.path)), buf = fs.readFileSync(p);
    const L = /\.fsl$/i.test(p) ? ECU.parseFsl(new Uint8Array(buf)) : ECU.parseCsv(buf.toString('utf8'));
    L.name = path.basename(p); S.logs.push(L); S.li = S.logs.length - 1;
    const rng = (c) => { let lo = Infinity, hi = -Infinity; for (const v of c.vals) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } return lo === Infinity ? 'no values' : fmt(lo, Math.abs(hi) < 100 ? 1 : 0) + '..' + fmt(hi, Math.abs(hi) < 100 ? 1 : 0); };
    return 'Log ' + L.name + ': ' + L.n + ' samples, ' + L.t[L.n - 1].toFixed(1) + ' s.\nChannels:\n' + L.chans.map((c) => '- ' + c.name + (c.unit ? ' [' + c.unit + ']' : '') + ': ' + rng(c) + (c.note ? ' (' + c.note + ')' : '')).join('\n');
  });

tool('log_series', 'Read logged channels over time, thinned to at most `rows` rows (min/max kept per step so peaks stay visible). Use time_from/time_to to zoom into a pull or tip-in.',
  { channels: { type: 'array', items: { type: 'string' }, description: 'Channel names (parts are enough)' }, time_from: num('Seconds'), time_to: num('Seconds'), rows: num('Default 120, max 600') }, ['channels'],
  (a) => {
    const L = curLog(); if (!L) throw new Error('Open a log first (open_log).');
    const cs = a.channels.map((c) => { const x = chan(L, c); if (!x) throw new Error('No log channel "' + c + '".'); return x; });
    const [i0, i1] = window_(L, a), n = i1 - i0 + 1, rows = Math.min(600, +a.rows || 120), step = Math.max(1, Math.ceil(n / rows));
    const out = ['t [s]\t' + cs.map((c) => c.name + (c.unit ? ' [' + c.unit + ']' : '')).join('\t')];
    for (let k = i0; k <= i1; k += step) {
      const e = Math.min(i1, k + step - 1);
      out.push(L.t[k].toFixed(1) + '\t' + cs.map((c) => { let lo = Infinity, hi = -Infinity; for (let q = k; q <= e; q++) { const v = c.vals[q]; if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } } return lo === Infinity ? '' : lo === hi || step === 1 ? fmt(hi, Math.abs(hi) < 100 ? 1 : 0) : fmt(lo, Math.abs(hi) < 100 ? 1 : 0) + '..' + fmt(hi, Math.abs(hi) < 100 ? 1 : 0); }).join('\t'));
    }
    return (step > 1 ? 'Every ' + step + ' samples (min..max within each step).\n' : '') + out.join('\n');
  });

tool('log_on_map', 'Put the open log on a map: where the engine ran (samples per cell), the map value at each logged operating point, and how the map value relates to a compared channel. Channels for the axes are guessed from the map axes unless given.',
  { map: str('Map number, address or name'), x_channel: str('Log channel for the X axis'), y_channel: str('Log channel for the Y axis'), filter_channel: str('Only samples where this channel ...'), filter_op: { type: 'string', enum: ['>=', '<='] }, filter_value: num('... is >= or <= this value'), time_from: num('Seconds'), time_to: num('Seconds'), compare_channel: str('Optional: a logged value to compare with the map value at each sample') }, ['map'],
  (a) => {
    const L = curLog(); if (!L) throw new Error('Open a log first (open_log).');
    const m = findMap(a.map), cx = a.x_channel ? chan(L, a.x_channel) : guessChannel(L, 'x', m), cy = m.ny > 1 ? (a.y_channel ? chan(L, a.y_channel) : guessChannel(L, 'y', m)) : null;
    if (!cx || (m.ny > 1 && !cy)) throw new Error('Which log channel belongs to the ' + (cx ? 'Y' : 'X') + ' axis of ' + title(m) + '? Pass ' + (cx ? 'y_channel' : 'x_channel') + '. Channels: ' + L.chans.map((c) => c.name).join(', '));
    const ax = axis(m, 'x'), ay = m.ny > 1 ? axis(m, 'y') : null;
    if (!increasing(ax.vals) || (ay && !increasing(ay.vals))) throw new Error('This map has no increasing axis; samples cannot be placed on it.');
    const f = filterFn(L, a), [i0, i1] = window_(L, a), d = scale(m), Z = scaled(S.A.work, m), hits = new Uint32Array(m.nx * m.ny);
    const cmp = a.compare_channel ? chan(L, a.compare_channel) : null;
    let used = 0, mvMin = Infinity, mvMax = -Infinity, near = 0, cmpN = 0;
    for (let k = i0; k <= i1; k++) {
      if (!f.pass(k) || !isFinite(cx.vals[k]) || (cy && !isFinite(cy.vals[k]))) continue;
      used++;
      const px = ECU.axisPos(ax.vals, cx.vals[k]), py = cy ? ECU.axisPos(ay.vals, cy.vals[k]) : 0;
      hits[Math.round(py) * m.nx + Math.round(px)]++;
      const mv = ECU.interpAt(Z, m.nx, m.ny, px, py); mvMin = Math.min(mvMin, mv); mvMax = Math.max(mvMax, mv);
      if (cmp && isFinite(cmp.vals[k]) && cmp.vals[k]) { cmpN++; if (Math.abs(mv - cmp.vals[k]) <= 0.03 * Math.abs(cmp.vals[k])) near++; }
    }
    const top = []; for (let k = 0; k < hits.length; k++) if (hits[k]) top.push(k); top.sort((p, q) => hits[q] - hits[p]);
    const out = [title(m) + ' with log ' + L.name + ': X = ' + cx.name + (cy ? ', Y = ' + cy.name : '') + ', ' + f.text + ', ' + used + ' of ' + (i1 - i0 + 1) + ' samples used.'];
    if (used) out.push('Map value at the logged points: ' + fmt(mvMin, d.dec || 1) + '..' + fmt(mvMax, d.dec || 1) + ' ' + d.unit + '.');
    if (cmp) out.push('Compared with ' + cmp.name + ': ' + (cmpN ? Math.round(near / cmpN * 100) : 0) + '% of ' + cmpN + ' samples within 3% (raw map values vs logged values, so units must agree; use raw=true in read_map to see raw numbers).');
    out.push('Samples per cell:\n' + grid(m, Array.from(hits), 0));
    out.push('Most used cells: ' + top.slice(0, 15).map((k) => fmt(ax.vals[k % m.nx], ax.dec) + (ay ? '/' + fmt(ay.vals[Math.floor(k / m.nx)], ay.dec) : '') + ' = ' + hits[k] + ' (value ' + fmt(Z[k], d.dec) + ')').join('; '));
    return out.join('\n');
  });

tool('find_limiters', 'Which maps does a logged value follow? Compares a logged channel (e.g. injected quantity, torque request, boost target) with every map whose axes can be fed from the log (and maps with one value in every cell, fixed caps), and ranks the maps by the share of samples where the logged value equals the map value within 3%. Then takes the maps the logged value stays under as the set of limiters and checks the lowest of them per sample: how often it matches, the median logged / lowest, and which limiter is the lowest how often.',
  { channel: str('Logged channel to explain'), filter_channel: str('Only samples where this channel ...'), filter_op: { type: 'string', enum: ['>=', '<='] }, filter_value: num('... is >= or <= this value'), time_from: num('Seconds'), time_to: num('Seconds') }, ['channel'],
  (a) => {
    const L = curLog(); if (!L) throw new Error('Open a log first (open_log).');
    if (!S.A) throw new Error('Open an ECU file first.');
    const ch = chan(L, a.channel); if (!ch) throw new Error('No log channel "' + a.channel + '".');
    const f = filterFn(L, a), [i0, i1] = window_(L, a), idx = [];
    for (let k = i0; k <= i1; k++) if (f.pass(k) && isFinite(ch.vals[k]) && Math.abs(ch.vals[k]) > 1e-9) idx.push(k);
    const r = ECU.findLimiters({ maps: S.maps, z: (m) => vals(S.A.work, m), axis: (m, w) => axis(m, w).vals, chan: (m, w) => { const c = guessChannel(L, w, m); return c ? c.vals : null; }, ch: ch.vals, idx });
    const pct = (x) => Math.round(x * 100) + '%', set = r.set;
    const row = (x) => pct(x.share) + ' ' + title(x.m) + ' (' + x.m.nx + 'x' + x.m.ny + ', ' + ECU.hex(x.m.Z) + ')' + (x.cap != null ? ' - fixed cap, every cell ' + x.cap : '') + (x.above > 0.03 ? ', logged value above it in ' + pct(x.above) + (x.share >= 0.2 && x.above <= 0.3 ? '' : ' (not a limit for it)') : '');
    return ch.name + ', ' + f.text + ', ' + idx.length + ' samples. ' + r.checked + ' of ' + S.maps.length + ' maps could be checked (axes matched to log channels, or one value in every cell; raw map values are compared).\n' +
      (r.list.length ? r.list.slice(0, 15).map(row).join('\n') : 'No map matched.') +
      (set.size ? '\n\nLowest of ' + set.size + ' limiters (maps the logged value stays under): matches in ' + pct(set.share) + ' of ' + set.n + ' samples, median logged / lowest = ' + set.ratio.toFixed(3) +
        (set.ratio > 1.05 ? ' (above 1: something else lets more through, or a channel is scaled differently)' : set.ratio < 0.95 ? ' (below 1: another limiter not checked here acts, e.g. one whose axes are not in the log)' : '') +
        '.\nWhich one is the lowest when it matches: ' + set.active.slice(0, 8).map((x) => title(x.m) + ' ' + pct(x.share)).join(', ') + '.' : '');
  });

tool('edit_map', 'Change cells of a map in the working copy of file A (never the file on disk). Known copies of the map from the label pack are written too. Use save_ecu_file to write the result to a NEW file. Values are in the map\'s display unit unless raw=true.',
  { map: str('Map number, address or name'), op: { type: 'string', enum: ['set', 'add', 'percent', 'values'], description: 'set = every selected cell gets value; add = value is added; percent = changed by value %; values = a full table of new values' }, value: num('For set, add, percent'), values: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'For op=values: rows of numbers, placed from row0/col0' }, row0: num('First row (Y index, 0-based), default 0'), row1: num('Last row, default last'), col0: num('First column (X index, 0-based), default 0'), col1: num('Last column, default last'), raw: bool('Values are raw stored numbers') }, ['map', 'op'],
  (a) => {
    const m = findMap(a.map), d = a.raw ? { s: 1, o: 0 } : scale(m), sg = signed(m), cb = ECU.cellBytes(m), cur = vals(S.A.work, m);
    const r0 = Math.max(0, +a.row0 || 0), c0 = Math.max(0, +a.col0 || 0), r1 = Math.min(m.ny - 1, a.row1 != null ? +a.row1 : m.ny - 1), c1 = Math.min(m.nx - 1, a.col1 != null ? +a.col1 : m.nx - 1);
    const changes = [];
    if (a.op === 'values') {
      if (!Array.isArray(a.values) || !a.values.length) throw new Error('op=values needs values (rows of numbers).');
      a.values.forEach((row, i) => row.forEach((v, j) => { const r = r0 + i, c = c0 + j; if (r < m.ny && c < m.nx && isFinite(v)) changes.push({ k: r * m.nx + c, raw: ECU.toRaw(v, d.s, d.o, sg, cb, m.fl) }); }));
    } else {
      if (!isFinite(+a.value)) throw new Error('op=' + a.op + ' needs value.');
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const k = r * m.nx + c, now = ECU.scaled(cur[k], d.s, d.o);
        const v = a.op === 'set' ? +a.value : a.op === 'add' ? now + +a.value : now * (1 + +a.value / 100);
        changes.push({ k, raw: ECU.toRaw(v, d.s, d.o, sg, cb, m.fl) });
      }
    }
    const before = cur.slice(), res = writeCells(m, changes, a.op + ' on ' + title(m)), after = vals(S.A.work, m);
    const big = after.filter((v, k) => before[k] && Math.abs(v - vals(S.A.orig, m)[k]) / Math.abs(vals(S.A.orig, m)[k]) > 0.3).length;
    const capNote = res.capped ? String.fromCharCode(10) + res.capped + ' value(s) were capped at raw 32767: this ECU reads its maps as signed 16-bit, so higher values would turn negative.' : '';
    return (res.changedWords ? 'Changed ' + res.changedWords + ' words (' + changes.length + ' cells selected' + (res.copies ? ', ' + res.copies + ' known cop' + (res.copies > 1 ? 'ies' : 'y') + ' written too' : '') + ') in the working copy.' + (big ? ' Warning: ' + big + ' cells are now more than 30% away from the original.' : '') + '\nNow:\n' + grid(m, after.map((v) => ECU.scaled(v, scale(m).s, scale(m).o)), scale(m).dec) : 'No value changed.') + capNote;
  });

tool('undo_edit', 'Undo the last edit_map in the working copy.', {}, [],
  () => { const u = S.undo.pop(); if (!u) return 'Nothing to undo.'; for (let i = u.rec.length - 1; i >= 0; i--) ECU.writeAt(S.A.work, u.rec[i].o, u.rec[i].cb, u.rec[i].before, S.le, u.rec[i].fl); return 'Undone: ' + u.what + '. ' + S.undo.length + ' edits left.'; });

function checksumText(buf) {
  const pk = S.packUsed && S.packUsed.mode === 'address' ? S.packUsed.pack : null, cl = pk ? (pk.checksums || []).filter((c) => c.type) : [];
  if (!cl.length) return 'not known for this software (the flash tool has to correct them)';
  return ECU.checksumState(buf || S.A.orig, cl).map((r) => r.name + (r.error ? ' ?' : r.ok ? ' fits' : ' does not fit') + (r.checkOnly ? ' (only checked)' : '')).join(', ');
}
tool('save_ecu_file', 'Write the working copy of file A to a NEW file. Refuses to overwrite any existing file, so the original always stays. Checksums are left as they are unless fix_checksums=true (experimental, only for software whose checksum algorithm the label pack knows; the boot block is never written).',
  { path: str('Full path of the new file (must not exist yet)'), fix_checksums: bool('Experimental checksum correction, default false') }, ['path'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const p = path.resolve(String(a.path));
    if (fs.existsSync(p)) throw new Error('The file ' + p + ' already exists. Choose a new name; existing files are never overwritten.');
    let out = S.A.work, note = '';
    if (a.fix_checksums) {
      const pk = S.packUsed && S.packUsed.mode === 'address' ? S.packUsed.pack : null, cl = pk ? (pk.checksums || []).filter((c) => c.type) : [];
      if (!cl.length) throw new Error('No known checksum algorithm for this software. Save without fix_checksums; the flash tool corrects them.');
      if (!ECU.checksumState(S.A.orig, cl).filter((r) => r.checkOnly).every((r) => r.ok)) throw new Error('The boot block sum of this file does not fit, so the layout may differ. Checksum correction refused.');
      out = S.A.work.slice(); const fx = ECU.fixChecksums(out, cl).filter((r) => r.fixed).map((r) => r.name);
      note = ' Checksums corrected: ' + (fx.join(', ') || 'none needed') + '.';
    }
    let nb = 0; for (let i = 0; i < out.length; i++) if (out[i] !== S.A.orig[i]) nb++;
    // a HEX / S-record file A is written in its own format with its own address blocks; .bin gives the flat image
    if (S.A.img && !/\.(bin|ori|org)$/i.test(p)) {
      const f = /\.(s\d\d?|s3|srec|mot|sx|cks)$/i.test(p) ? 'srec' : /\.(hex|ihex|ihx|h\d{2,3})$/i.test(p) ? 'ihex' : S.A.img.fmt;
      out = ECU.writeImage(S.A.img, out, f); note += ' Written as ' + (f === 'ihex' ? 'Intel HEX' : 'S-record') + '.';
    }
    fs.writeFileSync(p, out, { flag: 'wx' });
    return 'Saved ' + p + ' (' + nb + ' bytes differ from ' + S.A.name + ').' + note + ' Checksums now: ' + checksumText(out) + '. Keep the original file as the way back.';
  });

// ------------------------------------------------------------------ code, logs and checks
function mapAtAddr(a) {
  for (const m of S.maps) {
    if (a >= m.Z && a < m.Z + ECU.span(m)) { const k = Math.floor((a - m.Z) / ECU.cellStride(m)); return title(m) + ' cell ' + k + ' (row ' + Math.floor(k / m.nx) + ', col ' + (k % m.nx) + ')'; }
    if (m.X != null && a >= m.X && a < m.X + ECU.axisSpan(m, 'x')) return title(m) + ' X axis';
    if (m.Y != null && a >= m.Y && a < m.Y + ECU.axisSpan(m, 'y')) return title(m) + ' Y axis';
  }
  return '';
}
const addrOf = (v) => { const n = ECU.parseHex(String(v)); if (!isFinite(n)) throw new Error('Not an address: ' + v); return n; };

const needCode = () => { if (!S.A) throw new Error('Open an ECU file first.'); if (S.calOnly) throw new Error('File A holds only the calibration area (' + ECU.hex(S.calOnly.lo) + '-' + ECU.hex(S.calOnly.hi - 1) + '); there is no program code in it.'); };
tool('disassemble', 'Show machine code around an address, with the calibration addresses the code builds and which map they belong to. PowerPC (big-endian: Ford/Delphi, Bosch EDC16, MED9), PowerPC VLE (Bosch MG1), TriCore (little-endian: Bosch EDC17 / MED17, Siemens) or C167 (Bosch ME7), chosen from the file.',
  { address: str('Start address, hex (e.g. 0x45024)'), count: num('Instructions, default 40, max 400'), base: str('Memory address of file offset 0, hex, default 0') }, ['address'],
  (a) => {
    needCode();
    const base = a.base ? addrOf(a.base) : S.tc ? S.tc.base : S.c167 ? S.c167.base : S.vle ? S.vle.base : S.ppcBase || 0, from = (S.tc ? TC.cached(addrOf(a.address)) : addrOf(a.address)) - base, n = Math.min(400, +a.count || 40);
    if (from < 0 || from >= S.A.work.length) throw new Error('Address outside the file.');
    if (S.vle) return VLE.listing(S.A.work, from & ~1, (from & ~1) + 4 * n, base, { sda: S.vle.sda }).slice(0, n).map((r) => ECU.hex(r.addr, 8) + '  ' + (r.mn + (r.ops ? ' ' + r.ops : '')).padEnd(34) + (r.ea != null ? '; -> ' + ECU.hex(r.ea) + (mapAtAddr(r.ea - base) ? ' = ' + mapAtAddr(r.ea - base) : '') : '')).join('\n');
    if (S.c167) return C167.listing(S.A.work, from & ~1, (from & ~1) + 4 * n, base, { dpps: S.c167.dpps }).slice(0, n).map((r) => ECU.hex(r.addr, 8) + '  ' + r.text.padEnd(34) + (r.ea != null ? '; -> ' + ECU.hex(r.ea) + (mapAtAddr(r.ea - base) ? ' = ' + mapAtAddr(r.ea - base) : '') : '')).join('\n');
    if (S.tc) return TC.listing(S.A.work, from, from + 3 * n, base, { globals: S.tc.globals }).slice(0, n).map((r) => ECU.hex(r.addr, 8) + '  ' + r.raw.toString(16).toUpperCase().padStart(r.len === 2 ? 4 : 8, '0').padEnd(8) + '  ' + tcText(r).padEnd(34) + (r.ea != null ? '; -> ' + ECU.hex(r.ea) + (r.via ? ' (' + r.via + ')' : '') + (mapAtAddr(TC.cached(r.ea) - base) ? ' = ' + mapAtAddr(TC.cached(r.ea) - base) : '') : '')).join('\n');
    return PPC.listing(S.A.work, from, from + 4 * n, base, { sda: sdaOf(base) }).map((r) => ECU.hex(r.addr, 8) + '  ' + r.word.toString(16).toUpperCase().padStart(8, '0') + '  ' + insText(r).padEnd(34) + (r.ea != null ? '; -> ' + ECU.hex(r.ea) + (r.via ? ' (' + r.via + ')' : '') + (mapAtAddr(r.ea - base) ? ' = ' + mapAtAddr(r.ea - base) : '') : '')).join('\n');
  });

// TriCore line text: mnemonic, operands, call / loop marks
function tcText(r) { const back = r.target != null && r.kind !== 'call' && TC.cached(r.target) <= r.addr; return (r.mn.padEnd(8) + r.ops + (r.kind === 'call' ? ' (call)' : back ? ' (back, loop)' : '')).trimEnd(); }
// TriCore: start of the function around pc (after the last 16- or 32-bit ret), for listings that stay in step
function tcFnStart(o) { const b = S.A.orig; for (let k = 0; k < 400 && o > 0; k++, o -= 2) if ((o >= 2 && b[o - 2] === 0x00 && b[o - 1] === 0x90) || (o >= 4 && b[o - 4] === 0x0D && b[o - 3] === 0x00 && b[o - 2] === 0x80 && b[o - 1] === 0x01)) return o; return o; }
// readable instruction as in the browser code view: bge instead of bc 4,0, mflr, record dots, call / loop marks
function insText(r) {
  const n = PPC.nice(r.word, r.addr);
  const t = n.target != null ? ECU.hex(n.target) + (n.kind === 'call' ? ' (call)' : n.target <= r.addr ? ' (back, loop)' : '') : '';
  return (n.mn.padEnd(8) + n.ops + (t ? (n.ops ? ', ' : '') + t : '')).trimEnd();
}
// r2/r13 small-data bases of the open file A, cached
function sdaOf(base) {
  if (!S.sda || S.sda.buf !== S.A.orig || S.sda.base !== base) S.sda = { buf: S.A.orig, base, list: PPC.sdaBases(S.A.orig, base) };
  return S.sda.list;
}
// map lookups (Delphi): the calls that pass a directory entry in r3 and the inputs in r4 / r5
function lookups() {
  if (S.lk && S.lk.buf === S.A.orig) return S.lk;
  const ent = new Map(); S.maps.forEach((m) => { if (m.src === 'delphi') ent.set(m.desc, m); });
  S.lk = { buf: S.A.orig, byMap: new Map(), fns: [] };
  if (S.le || S.calOnly || !ent.size) return S.lk;
  const r = PPC.lookupCalls(S.A.orig, { base: 0, sda: sdaOf(0), isEntry: (a) => ent.has(a) });
  S.lk.fns = r.fns;
  r.calls.forEach((k) => { const m = ent.get(k.entry); if (!S.lk.byMap.has(m.id)) S.lk.byMap.set(m.id, []); S.lk.byMap.get(m.id).push({ pc: k.pc, fn: k.fn, alt: k.alt || 0, x: k.x && k.x.k === 'ram' ? k.x.a : null, y: m.ny > 1 && k.y && k.y.k === 'ram' ? k.y.a : null }); });
  return S.lk;
}
function inputName(a) {
  const pin = (S.packUsed && S.packUsed.mode === 'address' && S.packUsed.pack.inputs) || {}, k = Object.keys(pin).find((x) => x.toLowerCase() === ECU.hex(a).toLowerCase());
  return (k ? pin[k] + ' ' : '') + 'RAM ' + ECU.hex(a);
}
// a label's axis names against the inputs the code passes, followed back through the RAM copies (named by the label pack)
function axisChecks(m, x) {
  const L = label(m), pin = (S.packUsed && S.packUsed.mode === 'address' && S.packUsed.pack.inputs) || {};
  const named = (a) => { const k = Object.keys(pin).find((q) => q.toLowerCase() === ECU.hex(a).toLowerCase()); return k ? pin[k] : null; };
  if (!S.orig || S.orig.buf !== S.A.orig) S.orig = { buf: S.A.orig, f: PPC.ramOrigins(S.A.orig, { base: 0, sda: sdaOf(0) }) };
  const chain = (a) => [{ a, depth: 0, name: named(a) }].concat(S.orig.f(a, 4).map((o) => ({ a: o.a, depth: o.depth, name: named(o.a) })));
  return [['X', L.xu, x.x], ['Y', m.ny > 1 ? L.yu : null, x.y]].map(([w, u, a]) => { const t = u && a != null ? ECU.axisCheck(u, chain(a)) : null; return t ? w + ': ' + t + ' (label axis "' + u + '")' : null; }).filter(Boolean);
}
function lookupLines(m) {
  const ls = m.src === 'delphi' ? lookups().byMap.get(m.id) || [] : [];
  return ls.map((x) => { const ck = axisChecks(m, x); return 'Looked up at ' + ECU.hex(x.pc) + ' (lookup ' + ECU.hex(x.fn) + '): X <- ' + (x.x != null ? inputName(x.x) : 'computed') + (m.ny > 1 ? ', Y <- ' + (x.y != null ? inputName(x.y) : 'computed') : '') + (x.alt > 1 ? ' (one of ' + x.alt + ' maps, picked by a branch before the call)' : x.alt ? ' (the entry is set on another path)' : '') + (ck.length ? '. CHECK THE LABEL: ' + ck.join('; ') : ''); });
}
tool('list_lookups', 'List every map lookup call in a range of the program code (or all), with the map each call reads, its X / Y inputs, and two checks: calls whose map could not be found (the directory entry is set some other way) and labels whose axis name does not match the input the code passes (e.g. an axis called temperature that is fed boost pressure). Delphi PowerPC files.',
  { code_from: str('From this code address (hex), default all'), code_to: str('... to this address (hex)'), problems_only: bool('Only calls with a problem') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const lk = lookups(); if (!lk.fns.length) return 'No map lookup routines found (only Delphi PowerPC files are read this way).';
    const lo = a.code_from != null ? addrOf(a.code_from) : 0, hi = a.code_to != null ? addrOf(a.code_to) : Infinity;
    const byPc = new Map(); for (const m of S.maps) for (const x of lk.byMap.get(m.id) || []) { if (!byPc.has(x.pc)) byPc.set(x.pc, []); byPc.get(x.pc).push({ m, x }); }
    const fnSet = new Set(lk.fns.map((f) => f.fn)), rows = []; let nCalls = 0, nOpen = 0, nAxis = 0;
    for (let o = 0; o + 4 <= S.A.orig.length; o += 4) {
      const w = ((S.A.orig[o] << 24) | (S.A.orig[o + 1] << 16) | (S.A.orig[o + 2] << 8) | S.A.orig[o + 3]) >>> 0;
      if ((w >>> 26) !== 18 || !(w & 1) || o < lo || o > hi) continue;
      let li = w & 0x3fffffc; if (li & 0x2000000) li -= 0x4000000; const t = ((w & 2) ? li : o + li) >>> 0;
      if (!fnSet.has(t)) continue;
      nCalls++;
      const hits = byPc.get(o) || [];
      if (!hits.length) { nOpen++; rows.push(ECU.hex(o) + '  lookup ' + ECU.hex(t) + ': MAP NOT FOUND (the directory entry reaches r3 some other way; disassemble around it)'); continue; }
      const ck = hits.flatMap((h) => axisChecks(h.m, h.x).map((c) => title(h.m) + ' ' + c)); if (ck.length) nAxis++;
      if (a.problems_only && !ck.length) continue;
      const x = hits[0].x, two = hits.some((h) => h.m.ny > 1);
      rows.push(ECU.hex(o) + '  ' + hits.map((h) => title(h.m)).join(' / ') + (hits.length > 1 ? ' (one of ' + hits.length + ', picked by a branch before the call)' : '') + '  X <- ' + (x.x != null ? inputName(x.x) : 'computed') + (two ? ', Y <- ' + (x.y != null ? inputName(x.y) : 'computed') : '') + (ck.length ? '\n    CHECK THE LABEL: ' + ck.join('; ') : ''));
    }
    return nCalls + ' lookup calls' + (lo || hi !== Infinity ? ' in ' + ECU.hex(lo) + '..' + (hi === Infinity ? 'end' : ECU.hex(hi)) : '') + ': ' + nOpen + ' with the map not found, ' + nAxis + ' with an axis name that does not fit the input.\n' + (rows.join('\n') || 'None with a problem.');
  });
tool('who_reads', 'Find the code that reads, writes or takes the address of a calibration value or map (PowerPC or TriCore). Use it to see how the ECU uses a table: clamps, scaling, checksum routines. Give an address or a map.',
  { target: str('Address (hex) or map number / name'), bytes: num('Width of the target range in bytes; default 2 for an address, the whole map for a map'), base: str('Memory address of file offset 0, hex, default 0'), code_from: str('Search code only from this address (hex)'), code_to: str('... to this address (hex)'), context: num('Instructions shown around each hit, default 3') }, ['target'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const base = a.base ? addrOf(a.base) : S.tc ? S.tc.base : S.ppcBase || 0;
    let ranges, what;
    if (/^0x[0-9a-f]+$/i.test(String(a.target).trim())) { const lo = addrOf(a.target); ranges = [[lo, lo + (+a.bytes || 2), '']]; what = ECU.hex(lo) + (mapAtAddr(lo - base) ? ' (' + mapAtAddr(lo - base) + ')' : ''); }
    else {
      const m = findMap(a.target);
      ranges = [[m.Z + base, m.Z + base + ECU.span(m), 'data']];
      if (m.X != null) ranges.push([m.X + base, m.X + base + ECU.axisSpan(m, 'x'), 'X axis']);
      if (m.Y != null) ranges.push([m.Y + base, m.Y + base + ECU.axisSpan(m, 'y'), 'Y axis']);
      if (m.desc != null && m.dlen) ranges.push([m.desc + base, m.desc + base + m.dlen, 'directory entry']);
      if (m.start != null && m.start < m.Z) ranges.push([m.start + base, m.Z + base, 'header']);   // counts (and axes) in front of the values
      what = title(m) + ' (data ' + ECU.hex(m.Z + base) + ', axes and directory entry)';
    }
    const key = base + ':' + (a.code_from || '') + ':' + (a.code_to || '') + (S.tc ? ':tc' : '');
    if (S.tc && (!S.refs || S.refs.key !== key || S.refs.buf !== S.A.orig)) S.refs = { key, buf: S.A.orig, list: TC.refs(S.A.orig, { base, globals: S.tc.globals, from: a.code_from ? addrOf(a.code_from) - base : 0, to: a.code_to ? addrOf(a.code_to) - base : 0 }).map((r) => Object.assign(r, { ea: TC.cached(r.ea) })) };
    if (!S.refs || S.refs.key !== key || S.refs.buf !== S.A.orig) S.refs = { key, buf: S.A.orig, list: PPC.refs(S.A.orig, { base, sda: sdaOf(base), from: a.code_from ? addrOf(a.code_from) - base : 0, to: a.code_to ? addrOf(a.code_to) - base : 0 }) };
    const part = (r) => { const g = ranges.find(([l, h]) => r.ea >= l && r.ea < h); return g ? g[2] : null; };
    const hits = S.refs.list.filter((r) => part(r) != null);
    const lkm = /^0x[0-9a-f]+$/i.test(String(a.target).trim()) ? null : findMap(a.target), lkl = lkm && !S.le && !S.calOnly ? lookupLines(lkm) : [];
    if (lkm && lkm.src === 'code' && lkm.pcs) lkl.push(...lkm.pcs.map((pc) => 'Passed to the lookup routine ' + ECU.hex(lkm.fn) + ' at ' + ECU.hex(pc)));
    if (!hits.length && lkl.length) return [title(lkm) + ' is read through the map lookup:'].concat(lkl, ['Use disassemble at one of these addresses to see the code around the call.']).join(String.fromCharCode(10));
    if (!hits.length) return 'No code builds an address in ' + what + '. The ECU may reach it through a lookup function with a table and an index (Ford Delphi does this for most maps), so try a nearby single value or the table start.';
    const ctx = a.context != null ? Math.min(12, +a.context) : 3;
    return hits.length + ' place(s) in the code use ' + what + ':\n\n' + hits.slice(0, 25).map((r) => {
      let lines;
      if (S.tc) { const all = TC.listing(S.A.orig, tcFnStart(r.pc - base), r.pc - base + 4 * (ctx + 1), base, { globals: S.tc.globals }), k = all.findIndex((l) => l.addr === r.pc); lines = (k < 0 ? all.slice(-ctx - 1) : all.slice(Math.max(0, k - ctx), k + ctx + 1)).map((l) => Object.assign(l, { tc: true })); }
      else lines = PPC.listing(S.A.orig, Math.max(0, r.pc - base - 4 * ctx), r.pc - base + 4 * (ctx + 1), base, { sda: sdaOf(base) });
      return lines.map((l) => (l.addr === r.pc ? '> ' : '  ') + ECU.hex(l.addr, 8) + '  ' + (l.tc ? tcText(l) : insText(l)) + (l.addr === r.pc ? '  ; -> ' + ECU.hex(r.ea) + ' (' + r.op + (r.via ? ' via ' + r.via : '') + (part(r) ? ', ' + part(r) : '') + ')' : l.ea != null ? '  ; -> ' + ECU.hex(l.ea) : '')).join('\n');
    }).join('\n\n') + (hits.length > 25 ? '\n\n... ' + (hits.length - 25) + ' more' : '');
  });

tool('find_pulls', 'Find full-throttle pulls and tip-ins (pedal going from part load to full quickly) in the open log, with rpm, speed, km/h per 1000 rpm (shows the gear), peak boost and when it came. A good first step before log_series or log_on_map.',
  { pedal_channel: str('Pedal channel, guessed if not given'), threshold: num('Pedal % counted as full throttle, default 90'), min_seconds: num('Shortest pull, default 2'), boost_channel: str('Boost channel, guessed if not given'), mass_kg: num('Car mass with driver for the power estimate, default 1400'), drag_area: num('Cd x A in m², default 0.68') }, [],
  (a) => {
    const L = curLog(); if (!L) throw new Error('Open a log first (open_log).');
    const pick = (ref, re) => (ref ? chan(L, ref) : L.chans.find((c) => re.test(c.name))) || null;
    const ped = pick(a.pedal_channel, /APP|pedal|accel|fahrpedal|gaspedal/i), rpm = pick(null, /^rpm$|engine speed|drehzahl|\brpm\b/i), vss = pick(null, /VSS|vehicle speed|speed|geschw/i), boost = pick(a.boost_channel, /^MAP\b|boost|ladedruck|manifold|ansaugdruck/i);
    if (!ped) throw new Error('No pedal channel found; pass pedal_channel. Channels: ' + L.chans.map((c) => c.name).join(', '));
    const thr = +a.threshold || 90, minS = +a.min_seconds || 2, segs = [], tips = [];
    let s0 = -1;
    for (let k = 0; k <= L.n; k++) {
      const full = k < L.n && ped.vals[k] >= thr;
      if (full && s0 < 0) s0 = k;
      if (!full && s0 >= 0) { if (L.t[k - 1] - L.t[s0] >= minS) segs.push([s0, k - 1]); s0 = -1; }
    }
    for (let k = 1; k < L.n; k++) {
      if (!(ped.vals[k] >= thr && ped.vals[k - 1] < thr)) continue;
      let j = k; while (j > 0 && L.t[k] - L.t[j] < 1.0) j--;
      if (ped.vals[j] < 50) tips.push(k);
    }
    const info = (i0, i1) => {
      const r0 = rpm ? rpm.vals[i0] : NaN, r1 = rpm ? rpm.vals[i1] : NaN, v0 = vss ? vss.vals[i0] : NaN;
      let bmax = -Infinity, tb = null; if (boost) for (let k = i0; k <= Math.min(L.n - 1, i1); k++) if (boost.vals[k] > bmax) { bmax = boost.vals[k]; tb = L.t[k]; }
      // power at the wheels from the speed trace: (m*a + air drag + rolling) * v, regression over +-0.5 s
      let pk = NaN; if (vss) { const M = +a.mass_kg || 1400, CA = +a.drag_area || 0.68;
        for (let k = i0; k <= Math.min(L.n - 1, i1); k++) { let j0 = k, j1 = k; while (j0 > i0 && L.t[k] - L.t[j0] < 0.5) j0--; while (j1 < i1 && L.t[j1] - L.t[k] < 0.5) j1++;
          let n = 0, st = 0, sv = 0, stt = 0, stv = 0; for (let j = j0; j <= j1; j++) { const t = L.t[j], v = vss.vals[j] / 3.6; n++; st += t; sv += v; stt += t * t; stv += t * v; }
          const den = n * stt - st * st; if (n < 3 || !den) continue; const acc = (n * stv - st * sv) / den, v = sv / n, P = (M * acc + 0.5 * 1.2 * CA * v * v + 0.012 * M * 9.81) * v / 1000; if (!(P <= pk)) pk = P; } }
      return (isFinite(pk) ? 'est. peak ' + Math.round(pk) + ' kW (' + Math.round(pk * 1.36) + ' PS) at the wheels, ' : '') + (rpm ? 'rpm ' + Math.round(r0) + '->' + Math.round(r1) : '') + (vss ? ', ' + Math.round(v0) + ' km/h' + (rpm && r0 > 500 ? ', ' + (v0 / (r0 / 1000)).toFixed(1) + ' km/h per 1000 rpm' : '') : '') + (boost && bmax > -Infinity ? ', peak ' + fmt(bmax, 0) + ' ' + (boost.unit || '') + ' at ' + tb.toFixed(1) + ' s' : '');
    };
    const extra = ['load', /\bload\b|\blast\b|\brl\b/i, 'ignition', /ign|zünd|zuend|spark/i, 'knock retard', /retard|rückzug|knock|klopf/i, 'lambda', /lambda|afr/i, 'boost target', /(soll|specified|desired|target).*(boost|ladedruck)|(boost|ladedruck).*(soll|specified|desired|target)/i];
    const ex = []; for (let i = 0; i < extra.length; i += 2) { const c = L.chans.filter((x) => extra[i + 1].test(x.name)); if (c.length) ex.push(extra[i] + ': ' + c.map((x) => x.name).join(', ')); }
    const out = ['Log ' + L.name + ': pedal = ' + ped.name + (boost ? ', boost = ' + boost.name : '') + '. Full throttle = ' + thr + '% or more. Power is a rough estimate from the speed trace (mass ' + (+a.mass_kg || 1400) + ' kg).' + (ex.length ? '\nAlso logged: ' + ex.join('; ') + ' (read them with log_series).' : '')];
    out.push('\nPulls (' + segs.length + '):'); segs.slice(0, 40).forEach(([i0, i1], n) => out.push((n + 1) + '. ' + L.t[i0].toFixed(1) + '-' + L.t[i1].toFixed(1) + ' s (' + (L.t[i1] - L.t[i0]).toFixed(1) + ' s): ' + info(i0, i1)));
    out.push('\nTip-ins (pedal from below 50% to full within 1 s) (' + tips.length + '):');
    tips.slice(0, 40).forEach((k, n) => { let e = k; while (e < L.n - 1 && L.t[e] - L.t[k] < 3) e++; out.push((n + 1) + '. at ' + L.t[k].toFixed(1) + ' s: ' + info(k, e) + ' (first 3 s)'); });
    return out.join('\n');
  });

tool('check_changes', 'Check the working copy (or file A against B) before flashing: changed bytes only in the allowed maps (with their axes and known copies), protected maps untouched, no cell changed by more than a limit, copies equal to their main maps, axes still increasing, checksum fields. Prints OK / FAIL per check.',
  { against: { type: 'string', enum: ['original', 'B'], description: 'Compare with the opened original (default) or file B' }, allowed_maps: { type: 'array', items: { type: 'string' }, description: 'Maps that may change (numbers or names); everything else must stay' }, protected_maps: { type: 'array', items: { type: 'string' }, description: 'Maps that must not change' }, max_change_pct: num('Largest allowed change per cell in %, optional') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const R = a.against === 'B' ? (S.B ? S.B.orig : null) : S.A.orig; if (!R) throw new Error('Open file B first.');
    const W = S.A.work, len = Math.min(R.length, W.length), lines = []; let bad = 0;
    const check = (ok, msg) => { lines.push((ok ? 'OK    ' : 'FAIL  ') + msg); if (!ok) bad++; };
    const span = (m) => [[m.Z, m.Z + ECU.span(m)]].concat(m.X != null && !m.xv ? [[m.X, m.X + ECU.axisSpan(m, 'x')]] : [], m.Y != null && !m.yv ? [[m.Y, m.Y + ECU.axisSpan(m, 'y')]] : [],
      ECU.packCopies(label(m)).map((c) => [c.at, c.at + ECU.cellBytes(m) * (c.to - c.from + 1)]));
    let changedBytes = 0; for (let i = 0; i < len; i++) if (W[i] !== R[i]) changedBytes++;
    lines.push(changedBytes + ' bytes differ from ' + (a.against === 'B' ? 'B (' + S.B.name + ')' : 'the opened file') + '.');
    if (a.allowed_maps && a.allowed_maps.length) {
      const ms = a.allowed_maps.map(findMap), ok = [];
      ms.forEach((m) => ok.push(...span(m)));
      const pk = S.packUsed && S.packUsed.mode === 'address' ? S.packUsed.pack : null;
      if (pk) (pk.checksums || []).filter((c) => c.type).forEach((c) => { ok.push([ECU.parseHex(c.at), ECU.parseHex(c.at) + 4]); (c.copies || []).forEach((x) => ok.push([ECU.parseHex(x), ECU.parseHex(x) + 4])); });
      const out = []; for (let i = 0; i < len; i++) if (W[i] !== R[i] && !ok.some(([s0, e0]) => i >= s0 && i < e0)) out.push(i);
      const runs = []; out.forEach((o) => { const l = runs[runs.length - 1]; if (l && o - l[1] <= 8) l[1] = o; else runs.push([o, o]); });
      const where = (o) => { const t = mapAtAddr(o); return t ? t.replace(/ cell .*| [XY] axis$/, (x) => (/axis/.test(x) ? x : '')) : ''; };
      check(!out.length, out.length ? out.length + ' changed bytes outside the allowed maps in ' + runs.length + ' area(s): ' + runs.slice(0, 8).map(([a0, a1]) => ECU.hex(a0) + (a1 > a0 ? '-' + ECU.hex(a1) : '') + (where(a0) ? ' (' + where(a0) + ')' : '')).join('; ') + (runs.length > 8 ? '; ...' : '') : 'all changes are inside ' + ms.map((m) => '#' + m.idx).join(', ') + ' (with axes and known copies) or checksum fields');
    }
    for (const ref of a.protected_maps || []) { const m = findMap(ref), sp = span(m); let d = 0; for (const [s0, e0] of sp) for (let i = s0; i < Math.min(e0, len); i++) if (W[i] !== R[i]) d++; check(!d, title(m) + (d ? ': ' + d + ' bytes changed' : ' unchanged')); }
    const edited = S.maps.filter((m) => m.Z + ECU.span(m) <= len && span(m).some(([s0, e0]) => { for (let i = s0; i < Math.min(e0, len); i++) if (W[i] !== R[i]) return true; return false; }));
    for (const m of edited) {
      const x = vals(W, m), y = vals(R, m);
      if (a.max_change_pct != null) { let worst = 0; x.forEach((v, k) => { if (y[k]) worst = Math.max(worst, Math.abs(pct(v, y[k]))); }); check(worst <= +a.max_change_pct, title(m) + ': largest change ' + worst.toFixed(1) + '% (limit ' + a.max_change_pct + '%)'); }
      for (const c of ECU.packCopies(label(m))) { if (ECU.copyDiff(R, m, c, S.le)) continue; const d = ECU.copyDiff(W, m, c, S.le); check(!d, title(m) + ': copy at ' + ECU.hex(c.at) + (d ? ' differs in ' + d + ' cells' : ' equal to the map')); }
      for (const w of ['x', 'y']) { if (w === 'y' && m.ny < 2) continue; if ((w === 'x' ? m.X : m.Y) == null) continue; const av = axis(m, w, W).vals; check(increasing(av), title(m) + ': ' + w.toUpperCase() + ' axis ' + (increasing(av) ? 'still increasing' : 'NOT increasing any more')); }
    }
    lines.push('Checksums of this state: ' + checksumText(W) + '.');
    lines.push(bad ? '\n' + bad + ' CHECK(S) FAILED' : '\nALL CHECKS OK');
    return lines.join('\n');
  });

// ------------------------------------------------------------------ single values (ports of the page)
function packOf() { return S.packUsed && S.packUsed.mode === 'address' ? S.packUsed.pack : null; }
function findValues() {
  if (S.values) return S.values;
  const out = [], buf = S.A.orig, pv = (packOf() && packOf().values) || {};
  if (!S.le && !S.calOnly) {
    if (!S.refs || S.refs.buf !== buf || S.refs.key !== '0::') S.refs = { key: '0::', buf, list: PPC.refs(buf, { base: 0, sda: sdaOf(0) }) };
    const cal = ((packOf() && packOf().checksums) || []).find((c) => /calib/i.test(c.name));
    let lo, hi;
    if (cal) { lo = ECU.parseHex(cal.from); hi = ECU.parseHex(cal.to) + 4; }
    else { const ms = S.maps.filter((m) => m.src === 'delphi' || m.src === 'inline'); lo = ms.length ? Math.min(...ms.map((m) => m.Z)) & ~0xffff : 0; hi = ms.length ? Math.min(buf.length, (Math.max(...ms.map((m) => m.Z + ECU.span(m))) | 0xffff) + 1) : 0; }
    const inMap = (o) => S.maps.some((m) => (o >= m.Z && o < m.Z + ECU.span(m)) || (m.src === 'delphi' && o >= m.desc && o < m.desc + m.dlen) || (m.X != null && o >= m.X && o < m.X + ECU.axisSpan(m, 'x')) || (m.Y != null && o >= m.Y && o < m.Y + ECU.axisSpan(m, 'y')));
    const at = new Map(), W = (o) => PPC.word(buf, o);
    for (const r of S.refs.list) {
      const o = r.ea; if (o < lo || o >= hi || (o & 1) || inMap(o)) continue;
      let pc = r.pc, reg = r.reg, sg = null;
      if (r.op === 'lha' || r.op === 'lhz') sg = r.op === 'lha';
      else if (r.op === 'addi') for (let k = 1; k <= 6 && pc + 4 * k + 4 <= buf.length; k++) { const w = W(pc + 4 * k), op = w >>> 26; if ((op === 42 || op === 40) && ((w >>> 16) & 31) === reg && (w & 0xffff) === 0) { sg = op === 42; reg = (w >>> 21) & 31; pc += 4 * k; break; } }
      if (sg == null) continue;
      let cmp = false;
      for (let k = 1; k <= 6 && pc + 4 * k + 4 <= buf.length; k++) { const w = W(pc + 4 * k), op = w >>> 26, ra = (w >>> 16) & 31, rb = (w >>> 11) & 31, x = (w >>> 1) & 0x3ff; if ((op === 31 && (x === 0 || x === 32) && (ra === reg || rb === reg)) || ((op === 11 || op === 10) && ra === reg)) { cmp = true; break; } }
      const e = at.get(o) || { o, pcs: [], cmp: false, sg }; e.pcs.push(pc); e.cmp = e.cmp || cmp; at.set(o, e);
    }
    at.forEach((e) => out.push(e));
  }
  Object.keys(pv).forEach((k) => { const o = ECU.parseHex(k); if (!out.some((e) => e.o === o)) out.push({ o, pcs: [], cmp: false, sg: !!pv[k].sg }); });
  out.forEach((e) => { const p = pv[ECU.hex(e.o).toLowerCase()] || pv[ECU.hex(e.o)] || {}; e.cb = p.cb === 4 ? 4 : 2; e.sg = p.sg != null ? !!p.sg : e.sg; e.n = p.n || ''; e.u = p.u || ''; e.s = p.s || 1; e.d = p.d || ''; });
  return (S.values = out.sort((a, b) => a.o - b.o));
}
const valText = (e, buf) => { const v = ECU.readAt(buf, e.o, e.cb, e.sg, S.le); return e.s !== 1 || e.u ? fmt(v / e.s, e.s === 1 ? 0 : 2) + (e.u ? ' ' + e.u : '') + ' (raw ' + v + ')' : String(v); };
tool('list_values', 'List single values the program reads from the calibration area (limits, thresholds, switches, sensor scalings), found in the PowerPC code, with names from the label pack where known. PowerPC files with program code only (not calibration-only reads).',
  { named_only: bool('Only values with a name'), compared_only: bool('Only values the code compares (limits, thresholds, switches)'), filter: str('Text in the name or address'), limit: num('Most rows, default 60') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    let list = findValues();
    if (!list.length) return S.calOnly ? 'No program code in this file (calibration-only read), so no values can be found from the code.' : S.le ? 'Values from the code need PowerPC code (big-endian); this file is little-endian.' : 'No values found.';
    if (a.named_only) list = list.filter((e) => e.n);
    if (a.compared_only) list = list.filter((e) => e.cmp);
    if (a.filter) { const q = String(a.filter).toLowerCase(); list = list.filter((e) => (e.n + ' ' + ECU.hex(e.o)).toLowerCase().includes(q)); }
    const n = Math.min(+a.limit || 60, 400);
    return list.length + ' value(s)' + (list.length > n ? ', first ' + n : '') + ':\n' + list.sort((x, y) => (!!y.n - !!x.n) || (y.cmp - x.cmp) || (x.o - y.o)).slice(0, n).map((e) =>
      ECU.hex(e.o) + '  ' + (e.n || 'unnamed') + ' = ' + valText(e, S.A.work) + (S.B && e.o + e.cb <= S.B.orig.length ? ' | B ' + valText(e, S.B.orig) : '') + ' | ' + e.cb * 8 + '-bit' + (e.sg ? ' signed' : '') +
      (e.pcs.length ? ' | ' + (e.cmp ? 'compared' : 'read') + ' at ' + e.pcs.slice(0, 3).map((x) => ECU.hex(x)).join(', ') : '') + (e.d ? '\n      ' + e.d : '')).join('\n');
  });
tool('set_value', 'Set one single value (see list_values) in the working copy of file A. Give the value in its unit, or raw=true for the stored number. Undo with undo_edit.',
  { address: str('Address of the value, hex'), value: num('New value'), raw: bool('The value is the stored number') }, ['address', 'value'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const o = addrOf(a.address), e = findValues().find((x) => x.o === o) || { o, cb: 2, sg: false, s: 1, u: '', n: '' };
    const raw = Math.round(a.raw ? +a.value : +a.value * e.s), max = e.cb === 4 ? 2 ** 32 : 65536;
    if (!isFinite(raw) || (e.sg ? raw < -max / 2 || raw >= max / 2 : raw < 0 || raw >= max)) throw new Error('Value out of range for a ' + e.cb * 8 + '-bit ' + (e.sg ? 'signed' : 'unsigned') + ' value.');
    const dr = dtcRows().find((r) => o < r.o + r.cb && o + e.cb > r.o);
    if (dr && dr.emis && raw !== dr.stock) throw new Error('This is the fault code list entry of ' + ECU.dtcText(dr.stock || dr.cur) + ' (emission-related). Mapsmith only restores such codes, it does not switch them off or change them.');
    const before = ECU.readAt(S.A.work, o, e.cb, false, S.le);
    ECU.writeAt(S.A.work, o, e.cb, e.cb === 4 ? raw >>> 0 : raw & 0xffff, S.le, false);
    S.undo.push({ what: 'value ' + ECU.hex(o), rec: [{ o, cb: e.cb, fl: false, before }] });
    return (e.n || 'Value') + ' at ' + ECU.hex(o) + ' set to ' + valText(e, S.A.work) + '. Original: ' + valText(e, S.A.orig) + '.';
  });

// ------------------------------------------------------------------ fault codes (label pack "dtcs", or found by pattern)
// Without a label pack the file is searched for lists of codes (ECU.findDtcLists). Those are a guess at where a list
// starts and ends: they are shown, entries can be put back from file B (its bytes), nothing is switched off.
function dtcFound() {
  if (!S.A) return [];
  if (S.dtcFoundFor !== S.A) { S.dtcFoundFor = S.A; S.dtcFoundL = ECU.findDtcLists(S.A.orig, S.le).slice(0, 4); }
  return S.dtcFoundL;
}
function dtcSource(pick) {
  const d = S.packUsed && S.packUsed.mode === 'address' ? S.packUsed.pack.dtcs : null;
  if (d) return d;
  const f = dtcFound()[(pick || 1) - 1]; if (!f) return null;
  const sameB = S.B && S.B.orig.length === S.A.orig.length;
  return { at: ECU.hex(f.at), n: f.n, cb: 2, found: f, stock: sameB ? Array.from({ length: f.n }, (_, i) => ECU.readAt(S.B.orig, f.at + 2 * i, 2, false, S.le)) : null };
}
function dtcRows(pick) {
  const d = dtcSource(pick);
  if (!d || !S.A) return [];
  const at = ECU.parseHex(d.at), cb = d.cb || 2;
  return Array.from({ length: d.n }, (_, i) => {
    const o = at + cb * i, cur = ECU.readAt(S.A.work, o, cb, false, S.le), orig = ECU.readAt(S.A.orig, o, cb, false, S.le), stock = d.stock ? d.stock[i] : null;
    return { i, o, cb, cur, orig, stock, found: !!d.found, emis: ECU.dtcEmission(cur) || ECU.dtcEmission(stock) || ECU.dtcEmission(orig), name: (d.names || {})[ECU.dtcText(cur || stock || orig)] || '' };
  });
}
tool('list_fault_codes', 'List the fault codes this software stores (label pack field "dtcs"): one entry per fault path, 0 = that check stores no code. Shows which entries differ from stock. Without a label pack the file is searched for such lists (found by pattern: list ends are a guess, "stock" is then file B). Use restore_fault_codes to put entries back; emission-related codes are never switched off.',
  { not_stock_only: bool('Only entries that differ from stock (or from file B)'), filter: str('Text in the code or its meaning, e.g. P04 or rail'), list: num('Without a label pack: which found list (1 = most likely, default)') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    let rows = dtcRows(a.list);
    if (!rows.length) return 'No label pack with a fault code list for this software, and the search found no list of codes in the file.';
    const d = dtcSource(a.list);
    const head = d.found
      ? 'No label pack with a fault code list. Lists found by pattern (16-bit words that read as fault codes): ' + dtcFound().map((f, k) => (k + 1) + ') ' + ECU.hex(f.at) + ', ' + f.n + ' entries, ' + f.codes + ' different codes').join('; ') +
        '. Showing list ' + (a.list || 1) + '. Where it starts and ends is a guess' + (d.stock ? '; "stock" below is file B' : '; open the stock file as B to see changed entries') + '.' + String.fromCharCode(10)
      : '';
    if (a.not_stock_only) rows = rows.filter((r) => r.stock != null && r.cur !== r.stock);
    if (a.filter) { const q = String(a.filter).toLowerCase(); rows = rows.filter((r) => (ECU.dtcText(r.cur) + ' ' + ECU.dtcText(r.stock) + ' ' + r.name).toLowerCase().includes(q)); }
    const st = (r) => (r.stock == null ? '' : r.cur === r.stock ? (r.cur ? 'as stock' : 'empty slot') : r.cur === 0 ? 'OFF' : 'changed');
    return head + 'Fault code list at ' + ECU.hex(ECU.parseHex(d.at)) + ', ' + d.n + ' entries. ' + (d.note || '') + '\n' + rows.length + ' shown:\n' + rows.map((r) =>
      '#' + (r.i + 1) + ' ' + ECU.hex(r.o) + '  ' + (ECU.dtcText(r.cur) || '----') + (r.stock != null ? ' (stock ' + (ECU.dtcText(r.stock) || '----') + ')' : '') + '  ' + st(r) + (r.emis ? ', emission-related' : '') + (r.name ? '  ' + r.name : '')).join('\n');
  });
tool('restore_fault_codes', 'Put fault code list entries back to their stock code in the working copy of file A (undo with undo_edit). Give entry numbers from list_fault_codes, or all=true for every entry that differs from stock. For a list found by pattern, "stock" is file B (same size as A).',
  { entries: { type: 'array', items: { type: 'number' }, description: 'Entry numbers (#) from list_fault_codes' }, all: bool('Restore every entry that differs from stock'), list: num('Without a label pack: which found list (as in list_fault_codes)') }, [],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const rows = dtcRows(a.list); if (!rows.length) throw new Error('No fault code list: no label pack with one, and none found in the file.');
    if (rows[0].stock == null) throw new Error('This list was found by pattern and has no stock codes: open the stock file as B (same size) first.');
    const pick = a.all ? rows.filter((r) => r.stock != null && r.cur !== r.stock) : (a.entries || []).map((k) => rows[k - 1]).filter((r) => r && r.stock != null && r.cur !== r.stock);
    if (!pick.length) return 'Nothing to restore: the chosen entries are as stock.';
    const rec = pick.map((r) => { const before = ECU.readAt(S.A.work, r.o, r.cb, false, S.le); ECU.writeAt(S.A.work, r.o, r.cb, r.stock, S.le, false); return { o: r.o, cb: r.cb, fl: false, before }; });
    S.undo.push({ what: pick.length + ' fault code(s) restored', rec });
    return 'Restored ' + pick.length + ' entr' + (pick.length === 1 ? 'y' : 'ies') + ': ' + pick.map((r) => '#' + (r.i + 1) + ' ' + ECU.dtcText(r.stock)).join(', ') + (rows[0].found ? '. These are the bytes of file B again; a checksum over this area changes (save_ecu_file corrects checksums a label pack knows, otherwise the flash tool must).' : '. The list sits in the program code area: its checksum changes (save_ecu_file corrects it when the pack knows the checksum and correction is on, otherwise the flash tool must).');
  });

// ------------------------------------------------------------------ templates (label pack "templates", experimental)
const tplRead = (c) => { const o = ECU.parseHex(c.at); return c.code ? ECU.readAt(S.A.work, o, 4, false, S.le) >>> 0 : ECU.readAt(S.A.work, o, c.cb || 2, !!c.sg, S.le); };
const tplFrom = (c) => (c.code ? ECU.parseHex(c.from) >>> 0 : c.from);
tool('list_templates', 'List the experimental templates of the label pack for this exact software (ready-made changes such as turbo duty limits or another boost sensor), with every change, the value now in file A and whether the template fits.',
  {}, [],
  () => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const t = (packOf() && packOf().templates) || [];
    if (!t.length) return 'No templates for this software.';
    return t.map((x) => { const fit = x.changes.every((c) => tplRead(c) === tplFrom(c)), code = x.changes.some((c) => c.code);
      return '[' + x.id + '] ' + x.name + (code ? ' (CHANGES PROGRAM CODE)' : ' (calibration values)') + (fit ? '' : ' - does NOT fit this file') + '\n  ' + (x.note || '') + (x.requires ? '\n  Requires: ' + x.requires : '') + '\n' +
        x.changes.map((c) => '  ' + c.at + ' ' + c.what + ': now ' + (c.code ? ECU.hex(tplRead(c), 8) : tplRead(c)) + ', expected ' + (c.code ? c.from : c.from) + ', new ' + (c.ask ? 'you choose (' + c.ask.min + '-' + c.ask.max + ' ' + (c.ask.u || '') + ', stored x' + c.ask.s + ')' : c.to)).join('\n'); }).join('\n\n');
  });
tool('apply_template', 'Apply an experimental template to the working copy of file A. Refused unless every old value fits. Templates that change program code need allow_code=true; templates with a hardware condition need requirement_met=true (ask the user, never assume). Undo with undo_edit.',
  { id: str('Template id from list_templates'), values: { type: 'object', description: 'For changes you choose: address -> new value in its unit, e.g. {"0x68830": 45}' }, allow_code: bool('Allow patching program code'), requirement_met: bool('The user confirmed the hardware condition') }, ['id'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const t = ((packOf() && packOf().templates) || []).find((x) => x.id === a.id); if (!t) throw new Error('No template "' + a.id + '". Use list_templates.');
    if (t.changes.some((c) => c.code) && !a.allow_code) throw new Error('This template changes program code. Ask the user; then call again with allow_code=true.');
    if (t.requires && !a.requirement_met) throw new Error('Condition not confirmed: ' + t.requires + '. Ask the user; then call again with requirement_met=true.');
    const bad = t.changes.filter((c) => tplRead(c) !== tplFrom(c)); if (bad.length) throw new Error('Does not fit file A: ' + bad.map((c) => c.at + ' ' + c.what).join(', ') + '. Nothing changed.');
    const rec = [], vals_ = a.values || {};
    t.changes.forEach((c) => {
      let to = c.code ? ECU.parseHex(c.to) >>> 0 : c.to;
      if (c.ask) { const v = vals_[c.at] != null ? +vals_[c.at] : vals_[c.at.toUpperCase()] != null ? +vals_[c.at.toUpperCase()] : tplFrom(c) / c.ask.s; if (!isFinite(v) || v < c.ask.min || v > c.ask.max) throw new Error(c.what + ': give a value from ' + c.ask.min + ' to ' + c.ask.max + ' ' + (c.ask.u || '')); to = Math.round(v * c.ask.s); }
      const o = ECU.parseHex(c.at), cb = c.code ? 4 : (c.cb || 2);
      rec.push({ o, cb, fl: false, before: ECU.readAt(S.A.work, o, cb, false, S.le) }); ECU.writeAt(S.A.work, o, cb, cb === 4 ? to >>> 0 : to & 0xffff, S.le, false);
    });
    S.undo.push({ what: 'template ' + t.name, rec });
    return 'Applied: ' + t.name + ' (' + rec.length + ' changes). ' + (t.changes.some((c) => c.code) ? 'Program code was changed: the flash tool has to correct the code checksum. ' : '') + 'Check with check_changes before saving; undo_edit takes it back.';
  });

// ------------------------------------------------------------------ recipes (same format as the page)
function recipeEntries(src) {
  const from = src === 'B' ? S.B.orig : S.A.orig, to = src === 'B' ? S.A.orig : S.A.work, out = [];
  for (const m of S.maps) {
    if (m.Z + ECU.span(m) > from.length) continue;
    const a = vals(from, m), b = vals(to, m);
    const e = { key: (m.src === 'manual' ? 'm' : '') + ECU.hex(m.src === 'manual' ? m.Z : m.desc).toLowerCase(), at: ECU.hex(m.Z).toLowerCase(), idx: m.idx, src: m.src, name: name(m), nx: m.nx, ny: m.ny, cb: ECU.cellBytes(m), from: a, to: b };
    let ax = false;
    ['x', 'y'].forEach((w) => { if ((w === 'x' ? m.X : m.Y) == null || (w === 'y' && m.ny < 2) || (w === 'x' ? m.xv : m.yv)) return;
      const f = ECU.axisValues(from, m, w, S.le), t = ECU.axisValues(to, m, w, S.le); e[w] = f; if (JSON.stringify(f) !== JSON.stringify(t)) { e[w + 'to'] = t; ax = true; } });
    if (ax || a.some((v, k) => v !== b[k])) out.push(e);
  }
  return out;
}
tool('save_recipe', 'Save changes as a recipe file (same format as the page): your edits in the working copy, or what changed from file B to file A (e.g. what a tuner changed in stock). Maps and their axes only; bytes outside maps are not part of a recipe. Never overwrites a file.',
  { path: str('New .json file to write'), source: { type: 'string', enum: ['edits', 'B'], description: 'edits (default) or B (B -> A)' }, name: str('Name of the recipe') }, ['path'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    if (a.source === 'B' && !S.B) throw new Error('Open file B first.');
    const maps = recipeEntries(a.source === 'B' ? 'B' : 'A'); if (!maps.length) throw new Error('Nothing changed.');
    const p = path.resolve(String(a.path));
    fs.writeFileSync(p, JSON.stringify({ app: 'mapsmith', kind: 'recipe', version: 1, name: a.name || path.basename(p), software: S.ids[0] || '', byteOrder: S.le ? 'little' : 'big', created: new Date().toISOString(), maps }, null, 1), { flag: 'wx' });
    return 'Recipe saved: ' + p + ' (' + maps.length + ' maps and values).';
  });
tool('apply_recipe', 'Apply a recipe file to the working copy of file A: each entry is matched by address, then name, then axes; exact values where the file still has the old values, otherwise the change in percent; axes only where the file still has the old axis. preview=true only shows the plan.',
  { path: str('Recipe .json'), preview: bool('Only show what would change') }, ['path'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first.');
    const rec = JSON.parse(fs.readFileSync(path.resolve(String(a.path)), 'utf8'));
    if (rec.kind !== 'recipe' || !Array.isArray(rec.maps)) throw new Error('Not a recipe of Mapsmith.');
    const same = (m, e) => m.nx === e.nx && m.ny === e.ny && ECU.cellBytes(m) === e.cb;
    const key = (m) => (m.src === 'manual' ? 'm' : '') + ECU.hex(m.src === 'manual' ? m.Z : m.desc).toLowerCase();
    const w16 = (v) => JSON.stringify((v || []).map((x) => x & 0xffff));   // 65336 and -200 are the same word
    const axEq = (m, e) => (!e.x || (m.X != null && w16(ECU.axisValues(S.A.orig, m, 'x', S.le)) === w16(e.x))) && (!e.y || (m.Y != null && w16(ECU.axisValues(S.A.orig, m, 'y', S.le)) === w16(e.y)));
    const lines = []; let n = 0;
    for (const e of rec.maps) {
      let t = S.maps.find((m) => key(m) === e.key && same(m, e)), how = 'address';
      if (!t && e.name) { t = S.maps.find((m) => name(m) === e.name && same(m, e)); how = 'name'; }
      if (!t && (e.x || e.y)) { const c = S.maps.filter((m) => same(m, e) && axEq(m, e)); if (c.length === 1) { t = c[0]; how = 'axes'; } }
      if (!t) { lines.push('skip  ' + (e.name || '#' + e.idx) + ' ' + (e.at || e.key) + ': not found'); continue; }
      const cur = vals(S.A.work, t), unch = e.from.every((v, k) => v === e.to[k]);
      let mode = 'values already done', nv = null;
      if (!unch && !cur.every((v, k) => v === e.to[k])) {
        if (cur.every((v, k) => v === e.from[k])) { mode = 'exact values'; nv = e.to.slice(); }
        else { const sg = signed(t), max = e.cb === 1 ? 255 : 65535, lo = sg ? -(max + 1) / 2 : 0, hi = sg ? (max - 1) / 2 : max; nv = cur.map((v, k) => { const f = e.from[k], g = e.to[k]; return Math.max(lo, Math.min(hi, f === g ? v : f ? Math.round(v * g / f) : v + (g - f))); }); mode = 'change in %'; }
      } else if (unch) mode = 'axes only';
      const axes = ['x', 'y'].filter((w) => e[w + 'to'] && w16(ECU.axisValues(S.A.work, t, w, S.le)) === w16(e[w]));
      lines.push((nv || axes.length ? 'apply ' : 'none  ') + title(t) + ' (by ' + how + '): ' + mode + (axes.length ? ' + ' + axes.join('/').toUpperCase() + ' axis' : ''));
      if (a.preview || (!nv && !axes.length)) continue;
      if (nv) writeCells(t, nv.map((raw, k) => ({ k, raw })), 'recipe ' + (rec.name || ''));
      if (axes.length) { const r2 = []; axes.forEach((w) => { const cb = ECU.axisCb(t, w), st = (w === 'x' ? t.xst : t.yst) || cb, base = w === 'x' ? t.X : t.Y; e[w + 'to'].forEach((raw, i) => { const o = base + i * st; r2.push({ o, cb, fl: false, before: ECU.readAt(S.A.work, o, cb, false, S.le) }); ECU.writeAt(S.A.work, o, cb, raw, S.le, false); }); }); S.undo.push({ what: 'recipe axes of ' + title(t), rec: r2 }); }
      n++;
    }
    return (a.preview ? 'Preview (nothing changed):\n' : n + ' map(s) changed:\n') + lines.join('\n');
  });

// ------------------------------------------------------------------ versions
tool('compare_versions', 'Follow one map or value through several files of the same ECU (stock, bought map, own versions): range of values in each file and what changed from one file to the next. File A provides the map layout.',
  { paths: { type: 'array', items: { type: 'string' }, description: 'Files in order, e.g. stock, v1, E1, E2' }, map: str('Map number, address or name; or the address of a single value') }, ['paths', 'map'],
  (a) => {
    if (!S.A) throw new Error('Open an ECU file first (it gives the map layout).');
    let m = null, e = null; try { m = findMap(a.map); } catch (err) { const o = ECU.parseHex(String(a.map)); e = isFinite(o) ? (findValues().find((x) => x.o === o) || { o, cb: 2, sg: false, s: 1, u: '', n: '' }) : null; if (!e) throw err; }
    const d = m ? scale(m) : null; let prev = null;
    const rows = a.paths.map((pp) => { const buf = new Uint8Array(fs.readFileSync(path.resolve(String(pp)))), nm = path.basename(String(pp));
      if (e) return nm + ': ' + valText(e, buf);
      if (m.Z + ECU.span(m) > buf.length) return nm + ': file too short';
      const v = vals(buf, m), sv = v.map((x) => ECU.scaled(x, d.s, d.o)); let ch = 0, sum = 0, cnt = 0;
      if (prev) v.forEach((x, k) => { if (x !== prev[k]) { ch++; if (prev[k]) { sum += pct(x, prev[k]); cnt++; } } });
      prev = v;
      return nm + ': ' + fmt(Math.min(...sv), d.dec) + ' .. ' + fmt(Math.max(...sv), d.dec) + ' ' + (d.unit === 'raw' ? '' : d.unit) + (prev && ch ? ' | ' + ch + ' of ' + v.length + ' cells changed vs previous, mean ' + fmt(sum / Math.max(1, cnt), 1) + ' %' : ''); });
    return (m ? title(m) : (e.n || 'Value') + ' at ' + ECU.hex(e.o)) + ':\n' + rows.join('\n');
  });

tool('status', 'What is open right now: files A and B, logs, number of edits, checksum state.', {}, [],
  () => {
    if (!S.A) return 'Nothing open. Use open_ecu_file. Label packs available: ' + PACKS.map((p) => p.name).join('; ');
    let nb = 0; for (let i = 0; i < S.A.work.length; i++) if (S.A.work[i] !== S.A.orig[i]) nb++;
    return ['A: ' + S.A.path + ' (' + S.maps.length + ' maps)', 'B: ' + (S.B ? S.B.path : 'none'), 'Logs: ' + (S.logs.map((l, i) => (i === S.li ? '*' : '') + l.name).join(', ') || 'none'), 'Working copy: ' + nb + ' bytes changed, ' + S.undo.length + ' edits', 'Checksums of the opened file: ' + checksumText()].join('\n');
  });

// ------------------------------------------------------------------ MCP over stdio (JSON-RPC 2.0, one message per line)
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    const want = params && params.protocolVersion;
    return send({ jsonrpc: '2.0', id, result: { protocolVersion: SUPPORTED.includes(want) ? want : SUPPORTED[0], capabilities: { tools: {} }, serverInfo: { name: 'mapsmith', version: VERSION },
      instructions: 'Tools of Mapsmith. Typical flow: open_ecu_file (A, optionally B), list_maps / read_map, compare_files, open_log, find_pulls, log_series, log_on_map, find_limiters; disassemble and who_reads look into PowerPC code; check_changes before saving; edit_map changes only a working copy, save_ecu_file writes a NEW file. Map names from label packs are best guesses. Never overwrite the original.' } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
  if (method === 'tools/call') {
    const t = TOOLS.find((x) => x.name === (params && params.name));
    if (!t) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool: ' + (params && params.name) } });
    try { return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(t.run((params && params.arguments) || {})) }] } }); }
    catch (e) { return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true } }); }
  }
  if (id !== undefined && method) return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
  // notifications (initialized, cancelled ...) need no answer
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
log('ready, version ' + VERSION + ', ' + TOOLS.length + ' tools, ' + PACKS.length + ' label pack(s)');
