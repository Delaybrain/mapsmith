/* C167 (C166 family) code reading for Mapsmith: Bosch ME7 and other 16-bit Infineon ECUs.
   Every instruction is 2 or 4 bytes long, little-endian. 16-bit data addresses go through the data page
   pointers DPP0..DPP3 (the top two bits pick one, each page is 16 KB), or EXTP / EXTS give the page or segment
   for the next instructions. Code is reached by CALLS seg,addr (far) or CALLA / CALLR (same segment).
   The C compiler passes the first arguments in R12..R15: map lookup routines get their axis and value
   pointers there, as 16-bit addresses (through a DPP) or as offset and page / segment in two registers.
   GPL-3.0-or-later, part of Mapsmith. */
(function (root) {
  'use strict';
  const C167 = {};
  const LEN4 = new Set([2, 3, 4, 5, 6, 7, 10]);
  C167.len = (op) => (LEN4.has(op & 15) ? 4 : 2);
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const s8 = (x) => (x & 0x80 ? x - 256 : x);
  const R = (r) => (r >= 0xf0 ? 'r' + (r & 15) : r <= 3 ? 'dpp' + r : '0x' + (0xfe00 + 2 * r).toString(16).toUpperCase());
  const CC = ['cc_UC', 'cc_NET', 'cc_Z', 'cc_NZ', 'cc_V', 'cc_NV', 'cc_N', 'cc_NN', 'cc_C', 'cc_NC', 'cc_SGT', 'cc_SLE', 'cc_SLT', 'cc_SGE', 'cc_UGT', 'cc_ULE'];
  const ARI = ['add', 'addc', 'sub', 'subc', 'cmp', 'xor', 'and', 'or'];
  const hex = (v) => '0x' + (v >>> 0).toString(16).toUpperCase();
  // One instruction at file offset o (memory address pc). Returns { len, mn, text, kind, target } where kind is
  // 'call', 'jump', 'cjump', 'ret' or ''. Enough of the instruction set for reading and for the register walk.
  C167.dis = function (b, o, pc) {
    const op = b[o], n = C167.len(op), b1 = b[o + 1], w = n === 4 ? u16(b, o + 2) : 0, seg = pc & 0xff0000;
    const hi = op >> 4, lo = op & 15;
    let mn = '.db', text = '', kind = '', target = null;
    if (lo === 0xd) { const rel = s8(b1); target = (pc + 2 + 2 * rel) >>> 0; mn = 'jmpr'; text = CC[hi] + ', ' + hex(target); kind = hi === 0 ? 'jump' : 'cjump'; }
    else if (lo === 0xe || lo === 0xf) { mn = lo === 0xe ? 'bclr' : 'bset'; text = hex(b1) + '.' + hi; }
    else if (hi <= 7 && lo <= 9) {
      const nm = ARI[hi] + (lo & 1 ? 'b' : '');
      mn = nm;
      if (lo <= 1) text = 'r' + (b1 >> 4) + ', r' + (b1 & 15);
      else if (lo <= 3) text = R(b1) + ', ' + hex(w);
      else if (lo <= 5) text = hex(w) + ', ' + R(b1);
      else if (lo <= 7) text = R(b1) + ', #' + hex(w);
      else text = 'r' + (b1 >> 4) + ', ' + ((b1 & 8) ? '[r' + (b1 & 3) + (b1 & 4 ? '+]' : ']') : '#' + (b1 & 7));
    } else switch (op) {
      case 0xe6: mn = 'mov'; text = R(b1) + ', #' + hex(w); break;
      case 0xe7: mn = 'movb'; text = R(b1) + ', #' + hex(b[o + 2]); break;
      case 0xe0: mn = 'mov'; text = 'r' + (b1 & 15) + ', #' + (b1 >> 4); break;
      case 0xe1: mn = 'movb'; text = 'rb' + (b1 & 15) + ', #' + (b1 >> 4); break;
      case 0xf0: mn = 'mov'; text = 'r' + (b1 >> 4) + ', r' + (b1 & 15); break;
      case 0xf1: mn = 'movb'; text = 'rb' + (b1 >> 4) + ', rb' + (b1 & 15); break;
      case 0xf2: mn = 'mov'; text = R(b1) + ', ' + hex(w); break;
      case 0xf3: mn = 'movb'; text = R(b1) + ', ' + hex(w); break;
      case 0xf6: mn = 'mov'; text = hex(w) + ', ' + R(b1); break;
      case 0xf7: mn = 'movb'; text = hex(w) + ', ' + R(b1); break;
      case 0xa8: mn = 'mov'; text = 'r' + (b1 >> 4) + ', [r' + (b1 & 15) + ']'; break;
      case 0x98: mn = 'mov'; text = 'r' + (b1 >> 4) + ', [r' + (b1 & 15) + '+]'; break;
      case 0xb8: mn = 'mov'; text = '[r' + (b1 & 15) + '], r' + (b1 >> 4); break;
      case 0x88: mn = 'mov'; text = '[-r' + (b1 & 15) + '], r' + (b1 >> 4); break;
      case 0xd4: mn = 'mov'; text = 'r' + (b1 >> 4) + ', [r' + (b1 & 15) + '+#' + hex(w) + ']'; break;
      case 0xc4: mn = 'mov'; text = '[r' + (b1 & 15) + '+#' + hex(w) + '], r' + (b1 >> 4); break;
      case 0xf4: mn = 'movb'; text = 'rb' + (b1 >> 4) + ', [r' + (b1 & 15) + '+#' + hex(w) + ']'; break;
      case 0xe4: mn = 'movb'; text = '[r' + (b1 & 15) + '+#' + hex(w) + '], rb' + (b1 >> 4); break;
      case 0xc0: mn = 'movbz'; text = 'r' + (b1 >> 4) + ', rb' + (b1 & 15); break;
      case 0xd0: mn = 'movbs'; text = 'r' + (b1 >> 4) + ', rb' + (b1 & 15); break;
      case 0xc2: mn = 'movbz'; text = R(b1) + ', ' + hex(w); break;
      case 0xd2: mn = 'movbs'; text = R(b1) + ', ' + hex(w); break;
      case 0xda: target = ((b1 << 16) | w) >>> 0; mn = 'calls'; text = hex(target); kind = 'call'; break;
      case 0xca: target = (seg | w) >>> 0; mn = 'calla'; text = CC[b1 >> 4] + ', ' + hex(target); kind = 'call'; break;
      case 0xbb: target = (pc + 2 + 2 * s8(b1)) >>> 0; mn = 'callr'; text = hex(target); kind = 'call'; break;
      case 0xe2: target = (seg | w) >>> 0; mn = 'pcall'; text = R(b1) + ', ' + hex(target); kind = 'call'; break;
      case 0xab: mn = 'calli'; text = CC[b1 >> 4] + ', [r' + (b1 & 15) + ']'; kind = 'call'; break;
      case 0xea: target = (seg | w) >>> 0; mn = 'jmpa'; text = CC[b1 >> 4] + ', ' + hex(target); kind = (b1 >> 4) === 0 ? 'jump' : 'cjump'; break;
      case 0xfa: target = ((b1 << 16) | w) >>> 0; mn = 'jmps'; text = hex(target); kind = 'jump'; break;
      case 0x9c: mn = 'jmpi'; text = CC[b1 >> 4] + ', [r' + (b1 & 15) + ']'; kind = (b1 >> 4) === 0 ? 'jump' : 'cjump'; break;
      case 0x8a: case 0x9a: case 0xaa: case 0xba: target = (pc + 4 + 2 * s8(b[o + 2])) >>> 0; mn = ['jb', 'jnb', 'jbc', 'jnbs'][hi - 8]; text = hex(b1) + '.' + (b[o + 3] >> 4) + ', ' + hex(target); kind = 'cjump'; break;
      case 0xcb: mn = 'ret'; kind = 'ret'; break;
      case 0xdb: mn = 'rets'; kind = 'ret'; break;
      case 0xeb: mn = 'retp'; text = R(b1); kind = 'ret'; break;
      case 0xfb: mn = 'reti'; kind = 'ret'; break;
      case 0xec: mn = 'push'; text = R(b1); break;
      case 0xfc: mn = 'pop'; text = R(b1); break;
      case 0xc6: mn = 'scxt'; text = R(b1) + ', #' + hex(w); break;
      case 0xd6: mn = 'scxt'; text = R(b1) + ', ' + hex(w); break;
      case 0xcc: mn = 'nop'; break;
      case 0xd7: { const sub = b1 >> 6, k = ((b1 >> 4) & 3) + 1; mn = ['exts', 'extp', 'extsr', 'extpr'][sub]; text = '#' + hex(sub & 1 ? w & 0x3ff : w & 0xff) + ', #' + k; break; }
      case 0xdc: { const sub = b1 >> 6, k = ((b1 >> 4) & 3) + 1; mn = ['exts', 'extp', 'extsr', 'extpr'][sub]; text = 'r' + (b1 & 15) + ', #' + k; break; }
      case 0xd1: mn = (b1 >> 6) === 0 ? 'atomic' : 'extr'; text = '#' + (((b1 >> 4) & 3) + 1); break;
      case 0x0b: case 0x1b: mn = op === 0x0b ? 'mul' : 'mulu'; text = 'r' + (b1 >> 4) + ', r' + (b1 & 15); break;
      case 0x4b: case 0x5b: case 0x6b: case 0x7b: mn = ['div', 'divu', 'divl', 'divlu'][hi - 4]; text = 'r' + (b1 >> 4); break;
      default: mn = n === 4 ? '.op4' : '.op2'; text = hex(op);
    }
    return { len: n, mn, text, kind, target };
  };
  // Is this C167 code? Far calls into a plausible flash segment, with even targets, are frequent in ME7 code.
  C167.isCode = function (buf) {
    let calls = 0, good = 0;
    for (let o = 0; o + 4 <= buf.length; o += 2) {
      if (buf[o] !== 0xda) continue;
      const seg = buf[o + 1], t = u16(buf, o + 2);
      calls++;
      if (seg >= 0x80 && seg <= 0x9f && !(t & 1) && (buf[o + 4] !== 0xff)) good++;
    }
    return { code: good >= 300 && good > calls * 0.35, calls, good };
  };
  // Data page pointers the start-up code sets (mov dppN, #page); the most frequent value per DPP.
  C167.dpps = function (buf) {
    const cnt = [new Map(), new Map(), new Map(), new Map()];
    for (let o = 0; o + 4 <= buf.length; o += 2) if (buf[o] === 0xe6 && buf[o + 1] <= 3) { const m = cnt[buf[o + 1]], v = u16(buf, o + 2) & 0x3ff; m.set(v, (m.get(v) || 0) + 1); }
    return cnt.map((m, i) => { let best = [0, 0], d = [0, 1, 2, 3][i]; for (const e of m) if (e[1] > best[1]) best = e; return best[1] ? best[0] : d; });
  };
  // Walk the code in address order with what is known about R0..R15 (constants from mov / add), reset at
  // returns, unconditional jumps and call targets. For every call: the target and the values of R12..R15.
  C167.calls = function (buf, opts) {
    opts = opts || {};
    const base = opts.base != null ? opts.base : 0x800000, N = buf.length;
    const rg = new Array(16).fill(null), out = [], entries = new Set();
    let pushed = [];   // values put on the stack (mov [-r0], Rn) since the last call: arguments after R15
    // call targets first, to reset the registers there
    for (let o = 0; o + 4 <= N; o += 2) {
      if (buf[o] === 0xda && buf[o + 1] >= 0x80 && buf[o + 1] <= 0x9f) entries.add((((buf[o + 1] << 16) | u16(buf, o + 2)) - base) >>> 0);
    }
    const reset = () => { rg.fill(null); pushed = []; };
    let o = opts.from || 0;
    const to = Math.min(opts.to || N, N);
    let skip = 0;
    while (o + 2 <= to) {
      if (entries.has(o)) reset();
      const op = buf[o], n = C167.len(op), b1 = buf[o + 1];
      if (op === 0xff && b1 === 0xff) { reset(); o += 2; skip++; continue; }   // erased flash
      const w = n === 4 ? u16(buf, o + 2) : 0;
      switch (op) {
        case 0xe6: if (b1 >= 0xf0) rg[b1 & 15] = w; break;                                  // mov Rn, #imm16
        case 0xe0: rg[b1 & 15] = b1 >> 4; break;                                              // mov Rn, #imm4
        case 0xf0: rg[b1 >> 4] = rg[b1 & 15]; break;                                         // mov Rn, Rm
        case 0x06: if (b1 >= 0xf0 && rg[b1 & 15] != null) rg[b1 & 15] = (rg[b1 & 15] + w) & 0xffff; else if (b1 >= 0xf0) rg[b1 & 15] = null; break;   // add Rn, #imm16
        case 0x88: if ((b1 & 15) === 0) pushed.push(rg[b1 >> 4]); break;                   // mov [-r0], Rn: a stack argument
        case 0x08: { const r = b1 >> 4; if (!(b1 & 8) && rg[r] != null) rg[r] = (rg[r] + (b1 & 7)) & 0xffff; else rg[r] = null; break; }   // add Rn, #imm3
        case 0xda: case 0xca: case 0xbb: case 0xe2: case 0xab: {
          const t = op === 0xda ? ((b1 << 16) | w) - base : op === 0xbb ? o + 2 + 2 * s8(b1) : op === 0xab ? -1 : (((o + base) & 0xff0000) | w) - base;
          out.push({ pc: o, t, r: [rg[12], rg[13], rg[14], rg[15]], s: pushed.slice().reverse() }); pushed = [];
          for (const k of [1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15]) rg[k] = null;        // the callee may change these
          break;
        }
        case 0xcb: case 0xdb: case 0xeb: case 0xfb: case 0xfa: reset(); break;
        case 0xea: if ((b1 >> 4) === 0) reset(); break;
        case 0x0d: reset(); break;                                                            // jmpr cc_UC
        default:
          // any other write to a register: forget it (moves from memory, arithmetic, pops ...)
          if (n === 2 && (op === 0xf1 || op === 0xa8 || op === 0x98 || op === 0xc0 || op === 0xd0 || (op >> 4) <= 7 && (op & 15) <= 1 || (op >> 4) <= 7 && ((op & 15) === 8 || (op & 15) === 9))) rg[b1 >> 4] = null;
          else if (op === 0xfc || op === 0xf2 || op === 0xf3 || op === 0xc2 || op === 0xd2 || op === 0xe7 || ((op >> 4) <= 7 && ((op & 15) === 2 || (op & 15) === 3 || (op & 15) === 6 || (op & 15) === 7))) { if (b1 >= 0xf0) rg[b1 & 15] = null; }
          else if (op === 0xd4 || op === 0xf4) rg[b1 >> 4] = null;
          else if (op === 0xe1) rg[(b1 & 15) >> 1] = null;
      }
      o += n;
    }
    return { calls: out, entries, skip };
  };
  // Memory address a 16-bit data address points to: the DPP its top bits pick, or the page / segment of an
  // extp / exts prefix still in force.
  const dataAddr = (mem, dpp, ext) => (ext ? (ext.seg != null ? ext.seg * 0x10000 + mem : ext.page * 0x4000 + (mem & 0x3fff)) : dpp[mem >> 14] * 0x4000 + (mem & 0x3fff));
  const MEMOPS = new Set([0xf2, 0xf3, 0xf6, 0xf7, 0xc2, 0xd2, 0xc5, 0xd5, 0xd6, 0x84, 0x94, 0xa4, 0xb4]);
  const hasMem = (op) => MEMOPS.has(op) || ((op >> 4) <= 7 && (op & 15) >= 2 && (op & 15) <= 5);
  // Listing of [from, to) in the form the code view uses: { addr, len, raw, mn, ops, text, target, kind, ea }.
  // ea: the memory address a data operand refers to (through the DPPs or an extp / exts prefix).
  C167.listing = function (buf, from, to, base, opts) {
    opts = opts || {};
    const dpp = opts.dpps || C167.dpps(buf), out = [];
    let ext = null, left = 0;
    for (let o = from; o + 2 <= Math.min(to, buf.length);) {
      const i = C167.dis(buf, o, o + base), op = buf[o], b1 = buf[o + 1];
      let ea = null;
      if (i.len === 4 && hasMem(op)) ea = dataAddr(buf[o + 2] | (buf[o + 3] << 8), dpp, left > 0 ? ext : null);
      out.push({ addr: o + base, len: i.len, raw: i.len === 4 ? (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)) >>> 0 : buf[o] | (buf[o + 1] << 8),
        mn: i.mn, ops: i.text, text: i.mn + (i.text ? ' ' + i.text : ''), target: i.target, kind: i.kind, ea, call: i.kind === 'call' });
      if (left > 0) left--;
      if (op === 0xd7) { const sub = b1 >> 6, w = buf[o + 2] | (buf[o + 3] << 8); ext = sub & 1 ? { page: w & 0x3ff } : { seg: w & 0xff }; left = ((b1 >> 4) & 3) + 1; }
      o += i.len;
    }
    return out;
  };
  // Every data operand of [from, to) with the memory address it refers to: [{ pc, ea, op }].
  C167.refs = function (buf, opts) {
    opts = opts || {};
    const base = opts.base != null ? opts.base : 0x800000;
    return C167.listing(buf, opts.from || 0, opts.to || buf.length, base, opts).filter((l) => l.ea != null).map((l) => ({ pc: l.addr, ea: l.ea, op: l.mn }));
  };
  const ECUref = () => root.ECU || (typeof require !== 'undefined' ? require('./core.js') : null);
  // Maps from the code: the lookup routines get axis and value pointers in R12..R15. A 16-bit pointer goes
  // through the DPP its top bits pick; a pair of registers can also be offset + page (or segment).
  C167.mapsFromCode = function (buf, opts) {
    opts = opts || {};
    const base = opts.base != null ? opts.base : 0x800000, N = buf.length, dpp = opts.dpps || C167.dpps(buf);
    const off = (lin) => { const x = lin - base; return x >= 0 && x < N ? x : -1; };
    const near = (v) => (v == null ? -1 : off(dpp[v >> 14] * 0x4000 + (v & 0x3fff)));
    const page = (o, p) => (o == null || p == null || p > 0x3ff ? -1 : off(p * 0x4000 + (o & 0x3fff)));
    const segm = (o, s) => (o == null || s == null || s > 0xff ? -1 : off(s * 0x10000 + o));
    const { calls } = C167.calls(buf, { base });
    // the calibration pages: the DPPs that point into the file and the pages right after them
    const pages = [...new Set([dpp[0], dpp[1], dpp[0] + 1, dpp[1] + 1, dpp[1] + 2].filter((p) => off(p * 0x4000) >= 0))];
    const by = new Map(), starts = new Set();
    for (const c of calls) {
      if (c.t < 0 || c.t >= N) continue;
      const [r12, r13, r14, r15] = c.r;
      // per register: through its DPP, or as an offset in one of the calibration pages (routines that set the
      // page themselves with extp); per register pair: offset + page, offset + segment
      const a = [];
      a.push(page(r12, r13), page(r14, r15), segm(r12, r13), segm(r14, r15));   // far pointers first (ME7 lookups)
      // stack arguments (after R15): offset + page pairs and single values
      const st = c.s || []; a.push(page(st[0], st[1]), page(st[2], st[3]), near(st[0]), near(st[1]), near(st[2]), near(st[3]));
      for (const v of c.r) { a.push(near(v)); for (const p of pages) a.push(v == null || v > 0x3fff ? -1 : off(p * 0x4000 + v)); }
      if (!a.some((x) => x >= 0)) continue;
      if (!by.has(c.t)) by.set(c.t, []);
      by.get(c.t).push({ pc: c.pc, a });
      for (const x of a) if (x >= 0) starts.add(x);
    }
    const sites = new Map(); by.forEach((l, t) => { if (l.length >= 3) sites.set(t, l); });
    return ECUref().mapsFromCalls(buf, sites, starts, { le: true, hdrAny: true });
  };
  // Maps from the code for a C167 file, next to the maps found otherwise; null when it is not C167 code.
  C167.codeMaps = function (buf, existing, opts) {
    opts = opts || {};
    const ic = C167.isCode(buf); if (!ic.code) return null;
    const base = opts.base != null ? opts.base : 0x800000;
    const r = C167.mapsFromCode(buf, { base });
    const added = ECUref().addCodeMaps(existing, r.maps, true);
    return { maps: added, base, fns: r.fns, starts: r.starts, info: added.length ? { kind: 'Maps from the code (C167 lookup calls)', from: added[0].Z, to: added[added.length - 1].Z, count: added.length, le: true } : null };
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = C167;
  else root.C167 = C167;
})(typeof window !== 'undefined' ? window : globalThis);
