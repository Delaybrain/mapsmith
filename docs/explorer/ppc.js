// PowerPC helpers for ECU code (big-endian): a small disassembler for the common integer and float
// instructions, and a reference scanner that finds which code reads or writes a calibration address
// (tracks lis/addis + D-form loads, stores, addi and ori inside straight-line code).
// Enough to read sensor scaling, clamps and checksum routines; not a full disassembler.
// Copyright (c) 2026 Delaybrain. SPDX-License-Identifier: GPL-3.0-or-later (see LICENSE in the repository root)
(function (root) {
  'use strict';
  const PPC = {};
  const sx = (v, b) => (v & (1 << (b - 1)) ? v - (1 << b) : v);
  const hex = (n) => '0x' + (n >>> 0).toString(16).toUpperCase();
  const X31 = { 266: 'add', 40: 'subf', 235: 'mullw', 75: 'mulhw', 11: 'mulhwu', 491: 'divw', 459: 'divwu', 28: 'and', 444: 'or', 316: 'xor',
    24: 'slw', 536: 'srw', 792: 'sraw', 0: 'cmpw', 32: 'cmplw', 23: 'lwzx', 279: 'lhzx', 343: 'lhax', 87: 'lbzx', 151: 'stwx', 407: 'sthx', 215: 'stbx',
    104: 'neg', 922: 'extsh', 954: 'extsb', 8: 'subfc', 136: 'subfe', 10: 'addc', 138: 'adde', 26: 'cntlzw' };
  const D = { 32: 'lwz', 33: 'lwzu', 34: 'lbz', 35: 'lbzu', 40: 'lhz', 41: 'lhzu', 42: 'lha', 43: 'lhau', 36: 'stw', 37: 'stwu', 38: 'stb', 39: 'stbu',
    44: 'sth', 45: 'sthu', 46: 'lmw', 47: 'stmw', 48: 'lfs', 50: 'lfd', 52: 'stfs', 54: 'stfd' };
  const SPR = { 8: 'lr', 9: 'ctr', 1: 'xer' };
  PPC.dis = function (w, pc) {
    const op = w >>> 26, rt = (w >>> 21) & 31, ra = (w >>> 16) & 31, rb = (w >>> 11) & 31, imm = w & 0xffff;
    if (D[op]) return D[op] + ' r' + rt + ',' + sx(imm, 16) + '(r' + ra + ')';
    if (op === 14) return ra ? 'addi r' + rt + ',r' + ra + ',' + sx(imm, 16) : 'li r' + rt + ',' + sx(imm, 16);
    if (op === 15) return ra ? 'addis r' + rt + ',r' + ra + ',' + hex(imm) : 'lis r' + rt + ',' + hex(imm);
    if (op === 12 || op === 13) return 'addic' + (op === 13 ? '.' : '') + ' r' + rt + ',r' + ra + ',' + sx(imm, 16);
    if (op === 7) return 'mulli r' + rt + ',r' + ra + ',' + sx(imm, 16);
    if (op === 8) return 'subfic r' + rt + ',r' + ra + ',' + sx(imm, 16);
    if (op === 24) return 'ori r' + ra + ',r' + rt + ',' + hex(imm);
    if (op === 25) return 'oris r' + ra + ',r' + rt + ',' + hex(imm);
    if (op === 26) return 'xori r' + ra + ',r' + rt + ',' + hex(imm);
    if (op === 28) return 'andi. r' + ra + ',r' + rt + ',' + hex(imm);
    if (op === 29) return 'andis. r' + ra + ',r' + rt + ',' + hex(imm);
    if (op === 11) return 'cmpwi cr' + (rt >> 2) + ',r' + ra + ',' + sx(imm, 16);
    if (op === 10) return 'cmplwi cr' + (rt >> 2) + ',r' + ra + ',' + imm;
    if (op === 20) return 'rlwimi r' + ra + ',r' + rt + ',' + rb + ',' + ((w >>> 6) & 31) + ',' + ((w >>> 1) & 31);
    if (op === 21) return 'rlwinm r' + ra + ',r' + rt + ',' + rb + ',' + ((w >>> 6) & 31) + ',' + ((w >>> 1) & 31);
    if (op === 18) { const t = sx(w & 0x3fffffc, 26); return 'b' + (w & 1 ? 'l' : '') + ' ' + hex(w & 2 ? t : pc + t); }
    if (op === 16) return 'bc' + (w & 1 ? 'l' : '') + ' ' + rt + ',' + ra + ',' + hex(pc + sx(w & 0xfffc, 16));
    if (op === 19) { const x = (w >>> 1) & 0x3ff; return x === 16 ? (rt === 20 ? 'blr' : 'bclr ' + rt + ',' + ra) : x === 528 ? (rt === 20 ? 'bctr' + (w & 1 ? 'l' : '') : 'bcctr ' + rt + ',' + ra) : x === 150 ? 'isync' : 'op19.' + x; }
    if (op === 31) {
      const x = (w >>> 1) & 0x3ff;
      if (x === 824) return 'srawi r' + ra + ',r' + rt + ',' + rb;
      if (x === 339 || x === 467) { const n = ((w >>> 16) & 31) | (((w >>> 11) & 31) << 5); return (x === 339 ? 'mfspr r' + rt + ',' : 'mtspr ') + (SPR[n] || n) + (x === 467 ? ',r' + rt : ''); }
      if (x === 444 && rt === rb) return 'mr r' + ra + ',r' + rt;
      if (x === 28 || x === 444 || x === 316 || x === 24 || x === 536 || x === 792 || x === 26) return (X31[x] || 'x31.' + x) + ' r' + ra + ',r' + rt + (x === 26 ? '' : ',r' + rb);
      if (x === 922 || x === 954) return X31[x] + ' r' + ra + ',r' + rt;
      return (X31[x] || 'x31.' + x) + ' r' + rt + ',r' + ra + ',r' + rb;
    }
    if (op === 59 || op === 63) {
      const x = (w >>> 1) & 31, n = { 21: 'fadd', 20: 'fsub', 25: 'fmul', 18: 'fdiv', 29: 'fmadd', 28: 'fmsub' }[x];
      if (n) return n + (op === 59 ? 's' : '') + ' f' + rt + ',f' + ra + ',f' + (x !== 25 ? rb : (w >>> 6) & 31);
      const x10 = (w >>> 1) & 0x3ff;
      return ({ 14: 'fctiw f' + rt + ',f' + rb, 15: 'fctiwz f' + rt + ',f' + rb, 846: 'fcfid f' + rt + ',f' + rb, 72: 'fmr f' + rt + ',f' + rb, 12: 'frsp f' + rt + ',f' + rb, 0: 'fcmpu cr' + (rt >> 2) + ',f' + ra + ',f' + rb }[x10]) || 'fp' + op + '.' + x10;
    }
    return '.word ' + hex(w);
  };
  // readable form for the code view: simplified branch names (bge instead of bc 4,0), mflr/mtlr, the dot of
  // record forms, operands with spaces. Returns {mn, ops, target, kind, raw}; kind: 'jump' | 'call' | 'ret' | 'cret' | null
  const COND = ['lt', 'gt', 'eq', 'so'], NEG = { lt: 'ge', gt: 'le', eq: 'ne', so: 'ns' };
  PPC.nice = function (w, pc) {
    const raw = PPC.dis(w, pc), op = w >>> 26, bo = ((w >>> 21) & 31) & ~1, bi = (w >>> 16) & 31, lk = w & 1;
    const cond = () => { const c = COND[bi & 3], cr = bi >> 2; return { m: bo === 12 ? c : bo === 4 ? NEG[c] : null, cr: cr ? 'cr' + cr : '' }; };
    if (op === 18) { const t = ((w & 2 ? 0 : pc) + sx(w & 0x3fffffc, 26)) >>> 0; return { mn: lk ? 'bl' : 'b', ops: '', target: t, kind: lk ? 'call' : 'jump', raw }; }
    if (op === 16) {
      const t = (pc + sx(w & 0xfffc, 16)) >>> 0, c = cond();
      const mn = bo === 20 ? 'b' : bo === 16 ? 'bdnz' : bo === 18 ? 'bdz' : c.m ? 'b' + c.m : 'bc';
      return { mn: mn + (lk ? 'l' : ''), ops: mn === 'bc' ? (w >>> 21 & 31) + ', ' + bi : c.m ? c.cr : '', target: t, kind: lk ? 'call' : 'jump', raw };
    }
    if (op === 19) {
      const x = (w >>> 1) & 0x3ff, c = cond();
      if (x === 16) return bo === 20 ? { mn: 'blr' + (lk ? 'l' : ''), ops: '', target: null, kind: lk ? 'call' : 'ret', raw } : { mn: (c.m ? 'b' + c.m : 'bc') + 'lr', ops: c.cr, target: null, kind: 'cret', raw };
      if (x === 528 && bo === 20) return { mn: 'bctr' + (lk ? 'l' : ''), ops: '', target: null, kind: lk ? 'call' : 'jump', raw };
    }
    let t = raw.replace(/^mfspr (r\d+),(lr|ctr|xer)$/, 'mf$2 $1').replace(/^mtspr (lr|ctr|xer),(r\d+)$/, 'mt$1 $2');
    const sp = t.indexOf(' ');
    let mn = sp < 0 ? t : t.slice(0, sp), ops = sp < 0 ? '' : t.slice(sp + 1).replace(/,/g, ', ');
    const x31 = (w >>> 1) & 0x3ff;
    if ((op === 21 || op === 20 || (op === 31 && [28, 444, 316, 24, 536, 792, 824, 26, 922, 954, 266, 40, 235, 104].includes(x31))) && lk && !/\.$/.test(mn)) mn += '.';
    return { mn, ops, target: null, kind: null, raw };
  };
  const word = (buf, o) => ((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0;
  PPC.word = word;
  // small-data base registers (EABI): r2 points into constants in flash, r13 into RAM. The start-up code sets them
  // with lis rN,hi + addi/ori rN,rN,lo. Returns [{pc, reg, val}] sorted by pc; a file can have several (boot, program).
  PPC.sdaBases = function (buf, base) {
    base = base || 0;
    const res = [];
    for (let o = 0; o + 8 <= buf.length; o += 4) {
      const w = word(buf, o);
      if (w >>> 26 !== 15 || ((w >>> 16) & 31) !== 0) continue;
      const r = (w >>> 21) & 31;
      if (r !== 2 && r !== 13) continue;
      for (let k = 4; k <= 8 && o + k + 4 <= buf.length; k += 4) {
        const v = word(buf, o + k), op = v >>> 26, rt = (v >>> 21) & 31, ra = (v >>> 16) & 31, imm = v & 0xffff;
        if (op === 14 && rt === r && ra === r) { res.push({ pc: o + base, reg: r, val: ((w & 0xffff) << 16) + sx(imm, 16) >>> 0 }); break; }
        if (op === 24 && rt === r && ra === r) { res.push({ pc: o + base, reg: r, val: (((w & 0xffff) << 16) | imm) >>> 0 }); break; }
      }
    }
    return res;
  };
  // value of r2 / r13 for code at pc: the last set-up at or before pc, else the first one
  const sdaAt = (sda, reg, pc) => {
    let v = null;
    for (const s of sda) { if (s.reg !== reg) continue; if (v == null || s.pc <= pc) v = s.val; if (s.pc > pc) break; }
    return v;
  };
  PPC.sdaAt = sdaAt;
  // listing with the effective addresses that lis/addi/ori/load pairs build (base = memory address of file offset 0;
  // opts.sda = result of sdaBases, so r2/r13-relative accesses get an address too)
  PPC.listing = function (buf, from, to, base, opts) {
    base = base || 0;
    const sda = (opts && opts.sda) || [];
    const out = [], hi = {};
    for (let o = from & ~3; o < to && o + 4 <= buf.length; o += 4) {
      const w = word(buf, o), pc = o + base, op = w >>> 26, rt = (w >>> 21) & 31, ra = (w >>> 16) & 31, imm = w & 0xffff;
      let ea = null;
      if (op === 15 && ra === 0) hi[rt] = (imm << 16) >>> 0;
      else if ((D[op] || op === 14) && ra && hi[ra] != null) { ea = (hi[ra] + sx(imm, 16)) >>> 0; if (op === 14) hi[rt] = null; else if (rt === ra && /^l/.test(D[op])) hi[ra] = null; }
      else if (op === 24 && hi[rt] != null) { ea = (hi[rt] | imm) >>> 0; hi[ra] = null; }
      else if (op === 18 || (op === 19 && ((w >>> 1) & 0x3ff) === 16)) { for (const k in hi) delete hi[k]; }
      else if ([14, 15, 21, 24, 25, 31].includes(op) && hi[rt] != null) hi[rt] = null;
      let via = null;
      if (ea == null && (D[op] || op === 14) && (ra === 2 || ra === 13) && rt !== ra) { const b = sdaAt(sda, ra, pc); if (b != null) { ea = (b + sx(imm, 16)) >>> 0; via = 'r' + ra; } }
      const t = op === 18 ? (w & 2 ? sx(w & 0x3fffffc, 26) : pc + sx(w & 0x3fffffc, 26)) >>> 0 : op === 16 ? (pc + sx(w & 0xfffc, 16)) >>> 0 : null;
      out.push({ addr: pc, word: w, text: PPC.dis(w, pc), ea, via, target: t, call: op === 18 && (w & 1) === 1 });
    }
    return out;
  };
  // every place in [from, to) that builds a constant address and reads, writes or takes it
  PPC.refs = function (buf, opts) {
    opts = opts || {};
    const base = opts.base || 0, from = opts.from || 0, to = Math.min(opts.to || buf.length, buf.length - 3), sda = opts.sda || [];
    const res = [], hi = {};
    for (let o = from & ~3; o < to; o += 4) {
      const w = word(buf, o), op = w >>> 26, rt = (w >>> 21) & 31, ra = (w >>> 16) & 31, imm = w & 0xffff;
      if (op === 15) { hi[rt] = ra === 0 ? (imm << 16) >>> 0 : null; continue; }
      if (sda.length && (D[op] || op === 14) && (ra === 2 || ra === 13) && rt !== ra) { const b = sdaAt(sda, ra, o + base); if (b != null) { res.push({ pc: o + base, op: op === 14 ? 'addi' : D[op], reg: rt, ea: (b + sx(imm, 16)) >>> 0, via: 'r' + ra }); continue; } }
      if ((D[op] || op === 14) && ra !== 0 && hi[ra] != null) {
        res.push({ pc: o + base, op: op === 14 ? 'addi' : D[op], reg: rt, ea: (hi[ra] + sx(imm, 16)) >>> 0 });
        if (op === 14) hi[rt] = null; else if (rt === ra && /^l/.test(D[op])) hi[ra] = null;
        continue;
      }
      if (op === 24 && hi[rt] != null) { res.push({ pc: o + base, op: 'ori', reg: ra, ea: (hi[rt] | imm) >>> 0 }); hi[ra] = null; continue; }
      if (op === 18 || (op === 19 && ((w >>> 1) & 0x3ff) === 16)) { for (const k in hi) delete hi[k]; }
      else if ([14, 15, 21, 24, 25, 31].includes(op) && hi[rt] != null) hi[rt] = null;
    }
    return res;
  };
  // Where the program looks up its maps. A lookup function gets the map's directory entry in r3 and its inputs in
  // r4 (x) and r5 (y). For every call, the value of a register is followed back inside the block before the call:
  // an address built from r2 / lis / addi, a halfword loaded from RAM (r13-relative or absolute), or a constant.
  // opts: { base, sda, isEntry(addr) }. A function counts as a lookup when at least 3 calls, and most of its calls,
  // pass a directory entry. Returns { fns: [{ fn, calls }], calls: [{ pc, fn, entry, x, y }] }.
  // follows a register back from pc inside its block: { k: 'addr' | 'const' | 'ram' | 'stack' | 'index' | 'table', ... } or null
  PPC.argResolver = function (buf, opts) {
    const base = opts.base || 0, sda = opts.sda || [], N = buf.length;
    const W = (a) => { const o = a - base; return o >= 0 && o + 4 <= N ? word(buf, o) : 0; };
    const src = (pc, reg, depth) => {
      if (depth > 4) return null;
      for (let q = pc - 4, n = 0; n < (reg >= 14 ? 160 : 24); q -= 4, n++) {
        const w = W(q), op = w >>> 26, rt = (w >>> 21) & 31, ra = (w >>> 16) & 31, rb = (w >>> 11) & 31, d = sx(w & 0xffff, 16), xo = (w >>> 1) & 0x3ff;
        if (!w || w === 0x4e800020 || (op === 18 && !(w & 1))) return null;               // left the block
        if (op === 16 && n > 0) continue;                                                  // a branch around: keep going
        if (op === 18) { if (reg >= 3 && reg <= 12) return null; continue; }               // a call clobbers r3..r12
        if (op === 31 && xo === 444 && ra === reg) return rt === rb ? src(q, rt, depth + 1) : null;   // mr / or
        if (op === 31 && xo === 922 && ra === reg) return src(q, rt, depth + 1);           // extsh
        if (op === 21 && ra === reg) {                                                     // rlwinm: no shift = clear bits; shift left = index * 2^sh
          const sh = (w >>> 11) & 31, me = (w >>> 1) & 31, mb = (w >>> 6) & 31;
          if (sh === 0) return src(q, rt, depth + 1);
          if (mb === 0 && me === 31 - sh) { const i = src(q, rt, depth + 1); return { k: 'index', stride: 1 << sh, of: i }; }
          return null;
        }
        if (op === 7 && rt === reg) { const i = src(q, ra, depth + 1); return { k: 'index', stride: sx(w & 0xffff, 16), of: i }; }   // mulli
        if (op === 31 && xo === 266 && rt === reg) {                                       // add: address + index = entry of a table
          const p = src(q, ra, depth + 1), r = src(q, rb, depth + 1);
          const ad = p && p.k === 'addr' ? p : r && r.k === 'addr' ? r : null, ix = p && p.k === 'index' ? p : r && r.k === 'index' ? r : null;
          return ad && ix ? { k: 'table', a: ad.a, stride: ix.stride, idx: ix.of } : null;
        }
        if ((op === 42 || op === 40) && rt === reg) {                                      // lha / lhz
          const sg = op === 42;
          if (ra === 2 || ra === 13) { const b = sdaAt(sda, ra, q); return b == null ? null : { k: 'ram', a: (b + d) >>> 0, sg }; }
          if (ra === 1) return { k: 'stack', a: d };
          const r = ra ? src(q, ra, depth + 1) : null; return r && r.k === 'addr' ? { k: 'ram', a: (r.a + d) >>> 0, sg } : null;
        }
        if (op === 14 && rt === reg) {                                                     // addi / li
          if (ra === 0) return { k: 'const', v: d };
          if (ra === 2 || ra === 13) { const b = sdaAt(sda, ra, q); return b == null ? null : { k: 'addr', a: (b + d) >>> 0 }; }
          const r = src(q, ra, depth + 1); return r && r.k === 'addr' ? { k: 'addr', a: (r.a + d) >>> 0 } : null;
        }
        if (op === 15 && rt === reg) {                                                     // addis / lis
          if (ra === 0) return { k: 'addr', a: (d << 16) >>> 0 };
          if (ra === 2 || ra === 13) { const b = sdaAt(sda, ra, q); return b == null ? null : { k: 'addr', a: (b + (d << 16)) >>> 0 }; }
          return null;
        }
        if (op === 24 && ra === reg) { const r = src(q, rt, depth + 1); return r && r.k === 'addr' ? { k: 'addr', a: (r.a | (w & 0xffff)) >>> 0 } : null; }  // ori
        // any other instruction that writes reg ends the search
        const toRa = op === 21 || op === 20 || op === 23 || op === 24 || op === 25 || op === 26 || op === 27 || op === 28 || op === 29 || (op === 31 && [24, 26, 28, 60, 124, 284, 316, 412, 444, 476, 536, 792, 824, 922, 954].includes(xo));
        const isStore = op >= 36 && op <= 47 && !(op === 40 || op === 41 || op === 42 || op === 43);
        if (!isStore && (op === 31 || (op >= 7 && op <= 13) || (op >= 20 && op <= 29) || (op >= 32 && op <= 35) || op === 40 || op === 41 || op === 42 || op === 43 || op === 46) && (toRa ? ra : rt) === reg) return null;
      }
      return null;
    };
    return (pc, reg) => src(pc, reg, 0);
  };
  // Every address a register can hold at pc, following the paths that jump in through branches as well as the straight
  // one (a switch that sets r31 to one of three directory entries before a common call). Only addresses built from
  // lis / addis / addi / ori (also through r2 / r13) and copies by mr / addi rX, rY, 0. Returns [addresses] or null.
  PPC.addrAlternatives = function (buf, opts) {
    const base = opts.base || 0, sda = opts.sda || [], N = buf.length;
    const W = (a) => { const o = a - base; return o >= 0 && o + 4 <= N ? word(buf, o) : 0; };
    let incoming = null;
    const inc = () => {
      if (incoming) return incoming;
      incoming = new Map();
      for (let o = 0; o + 4 <= N; o += 4) {
        const w = word(buf, o), op = w >>> 26; if ((op !== 18 && op !== 16) || (w & 1)) continue;
        const pc = o + base, t = op === 18 ? ((w & 2) ? sx(w & 0x3fffffc, 26) : pc + sx(w & 0x3fffffc, 26)) : ((w & 2) ? sx(w & 0xfffc, 16) : pc + sx(w & 0xfffc, 16));
        const k = t >>> 0; if (!incoming.has(k)) incoming.set(k, []); incoming.get(k).push(pc);
      }
      return incoming;
    };
    // walk back from position p (the instruction before p is looked at next) for register reg; `want` 'addr' or a
    // pending addi offset chain: returns a Set of addresses or null when one path gives no address
    const walk = (p, reg, add, budget, seen) => {
      const out = new Set();
      const go = (p, reg, add, budget) => {
        if (budget <= 0 || out.size > 16) return false;
        const key = p + ':' + reg + ':' + add; if (seen.has(key)) return true; seen.add(key);
        for (let q = p - 4, n = 0; n < 64; q -= 4, n++) {
          // paths that jump in right here (to q + 4)
          const ins = inc().get((q + 4) >>> 0);
          if (ins) for (const s of ins) if (s !== q && !go(s, reg, add, budget - 1)) return false;
          const w = W(q), op = w >>> 26, rt = (w >>> 21) & 31, ra = (w >>> 16) & 31, rb = (w >>> 11) & 31, d = sx(w & 0xffff, 16), xo = (w >>> 1) & 0x3ff;
          if (!w || w === 0x4e800020) return ins ? true : false;                                  // start of the function
          if (op === 18 && !(w & 1)) return !!ins;                                                 // an unconditional branch: no fall-through
          if (op === 16) continue;
          if (op === 18) { if (reg >= 3 && reg <= 12) return false; continue; }
          if (op === 31 && xo === 444 && ra === reg) { if (rt !== rb) return false; reg = rt; continue; }   // mr
          if (op === 14 && rt === reg) {                                                           // addi / li
            if (ra === 0) return false;
            if (ra === 2 || ra === 13) { const b = sdaAt(sda, ra, q); if (b == null) return false; out.add((b + d + add) >>> 0); return true; }
            add += d; reg = ra; continue;
          }
          if (op === 15 && rt === reg) {                                                           // addis / lis
            if (ra === 0) { out.add(((d << 16) + add) >>> 0); return true; }
            if (ra === 2 || ra === 13) { const b = sdaAt(sda, ra, q); if (b == null) return false; out.add((b + (d << 16) + add) >>> 0); return true; }
            return false;
          }
          if (op === 24 && ra === reg) {                                                           // ori: low half of a lis / ori pair
            const hi = walk(q, rt, 0, budget - 1, new Set()); if (!hi) return false;
            for (const h of hi) out.add(((h | (w & 0xffff)) + add) >>> 0); return true;
          }
          const isStore = op >= 36 && op <= 47 && !(op >= 40 && op <= 43) && op !== 46;
          const toRa = op === 21 || op === 20 || op === 23 || (op >= 24 && op <= 29) || (op === 31 && [24, 26, 28, 60, 124, 284, 316, 412, 476, 536, 792, 824, 922, 954].includes(xo));
          if (op === 46 && reg >= rt) return false;                                                // lmw restores it
          if (!isStore && (op === 31 || (op >= 7 && op <= 13) || (op >= 20 && op <= 29) || (op >= 32 && op <= 35) || (op >= 40 && op <= 43)) && (toRa ? ra : rt) === reg) return false;
        }
        return false;
      };
      return go(p, reg, add, budget) && out.size ? out : null;
    };
    return (pc, reg) => { const r = walk(pc, reg, 0, 12, new Set()); return r ? [...r] : null; };
  };
  // Where a RAM variable gets its value: the variables (or calibration values) the program copies into it, a few steps
  // back (0x3FAD5C <- 0x3FAF6E <- ...). Returns origins(addr) -> [{ a, depth }] (nearest first).
  PPC.ramOrigins = function (buf, opts) {
    const base = opts.base || 0, sda = opts.sda || [], N = buf.length, arg = PPC.argResolver(buf, opts);
    const stores = new Map();
    for (let o = 0; o + 4 <= N; o += 4) {
      const w = word(buf, o), op = w >>> 26, ra = (w >>> 16) & 31;
      if ((op !== 44 && op !== 36) || (ra !== 13 && ra !== 2)) continue;
      const pc = o + base, b = sdaAt(sda, ra, pc); if (b == null) continue;
      const a = (b + sx(w & 0xffff, 16)) >>> 0;
      if (!stores.has(a)) stores.set(a, []); stores.get(a).push({ pc, rt: (w >>> 21) & 31 });
    }
    return (addr, maxDepth) => {
      const out = [], seen = new Set([addr]);
      let level = [addr];
      for (let d = 1; d <= (maxDepth || 3) && level.length; d++) {
        const next = [];
        for (const a of level) for (const st of stores.get(a) || []) {
          const r = arg(st.pc, st.rt);
          if (r && r.k === 'ram' && !seen.has(r.a)) { seen.add(r.a); out.push({ a: r.a, depth: d }); next.push(r.a); }
        }
        level = next.slice(0, 8);
      }
      return out;
    };
  };
  PPC.lookupCalls = function (buf, opts) {
    const base = opts.base || 0, isEntry = opts.isEntry, N = buf.length;
    const arg = PPC.argResolver(buf, opts), src = (pc, reg) => arg(pc, reg);
    const alts = PPC.addrAlternatives(buf, opts);
    const sites = new Map();
    for (let o = 0; o + 4 <= N; o += 4) {
      const w = word(buf, o); if ((w >>> 26) !== 18 || !(w & 1)) continue;
      const pc = o + base; let li = w & 0x3fffffc; if (li & 0x2000000) li -= 0x4000000;
      const t = ((w & 2) ? li : pc + li) >>> 0;
      if (!sites.has(t)) sites.set(t, []); sites.get(t).push(pc);
    }
    const fns = [], calls = [];
    sites.forEach((pcs, t) => {
      if (pcs.length < 3) return;
      const res = pcs.map((pc) => ({ pc, e: src(pc, 3, 0) }));
      const direct = res.filter((r) => r.e && r.e.k === 'addr' && isEntry(r.e.a));
      const table = res.filter((r) => r.e && r.e.k === 'table' && r.e.stride > 0 && isEntry(r.e.a));
      if (direct.length < 3 || (direct.length + table.length) * 2 < pcs.length) return;
      fns.push({ fn: t, calls: pcs.length });
      direct.forEach((r) => {
        // the entry may reach the call on other paths too (a switch over several maps): then one call per entry
        const al = alts(r.pc, 3), more = al && al.length > 1 && al.every(isEntry) ? al : null;
        if (more) more.forEach((a) => calls.push({ pc: r.pc, fn: t, entry: a, x: src(r.pc, 4, 0), y: src(r.pc, 5, 0), alt: more.length }));
        else calls.push({ pc: r.pc, fn: t, entry: r.e.a, x: src(r.pc, 4, 0), y: src(r.pc, 5, 0) });
      });
      // calls whose entry comes only through branches (no straight-line value)
      res.filter((r) => !r.e).forEach((r) => { const al = alts(r.pc, 3); if (al && al.every(isEntry)) al.forEach((a) => calls.push({ pc: r.pc, fn: t, entry: a, x: src(r.pc, 4, 0), y: src(r.pc, 5, 0), alt: al.length })); });
      // a table of entries picked by an index (variants): every entry from the base on, as long as they are entries
      table.forEach((r) => { const x = src(r.pc, 4, 0), y = src(r.pc, 5, 0), ix = r.e.idx && r.e.idx.k === 'ram' ? r.e.idx.a : null;
        for (let i = 0, a = r.e.a; i < 32 && isEntry(a); i++, a += r.e.stride) calls.push({ pc: r.pc, fn: t, entry: a, x, y, variant: i, of: ix }); });
    });
    calls.sort((a, b) => a.pc - b.pc);
    return { fns, calls };
  };
  // ---- maps found from the code (Bosch PowerPC: ME9, MED9, EDC16 ...): the program passes each map in r3 to a
  // lookup routine (with its counts first), or the values in r3 and the axes in the next registers.
  const ECUref = () => root.ECU || (typeof require !== 'undefined' ? require('./core.js') : null);
  PPC.mapsFromCode = function (buf, opts) {
    opts = opts || {};
    const base = opts.base || 0, N = buf.length, sda = opts.sda || PPC.sdaBases(buf, base), arg = PPC.argResolver(buf, { base, sda });
    const off = (v) => { if (!v || v.k !== 'addr') return -1; const o = v.a - base; return o >= 0 && o < N ? o : -1; };
    const sites = new Map();
    for (let o = 0; o + 4 <= N; o += 4) {
      const w = word(buf, o); if ((w >>> 26) !== 18 || !(w & 1)) continue;
      let li = w & 0x3fffffc; if (li & 0x2000000) li -= 0x4000000;
      const t = ((w & 2) ? li : o + base + li) >>> 0;
      if (!sites.has(t)) sites.set(t, []); sites.get(t).push(o + base);
    }
    const calls = new Map(), starts = new Set();
    for (const r of PPC.refs(buf, { base, sda })) { const o = r.ea - base; if (o >= 0 && o < N) starts.add(o); }
    sites.forEach((pcs, t) => {
      if (pcs.length < 3) return;
      const list = [];
      for (const pc of pcs) { const a = [3, 4, 5, 6, 7, 8].map((r) => off(arg(pc, r))); if (!a.some((x) => x >= 0)) continue; list.push({ pc, a }); for (const x of a) if (x >= 0) starts.add(x); }
      if (list.length >= 3) calls.set(t, list);
    });
    return ECUref().mapsFromCalls(buf, calls, starts, { le: false });
  };
  // memory address of file offset 0 for a PowerPC read without addresses (BIN): MED9 runs from external flash at
  // 0x400000, ME9 / EDC16 from 0. The base at which most call arguments point into the file wins.
  PPC.guessBase = function (buf) {
    // counted are only arguments that point at something shaped like a map or an axis
    let best = 0, bn = -1; const sh = ECUref().shapes(buf, false, 64);
    for (const b of [0, 0x400000, 0x800000, 0x20000, 0x1000000]) {
      const sda = PPC.sdaBases(buf, b), arg = PPC.argResolver(buf, { base: b, sda });
      let n = 0, k = 0;
      for (let o = 0; o + 4 <= buf.length && k < 6000; o += 4) {
        const w = word(buf, o); if ((w >>> 26) !== 18 || !(w & 1)) continue;
        k++;
        for (const r of [3, 4]) { const v = arg(o + b, r), x = v && v.k === 'addr' ? v.a - b : -1; if (x >= 0 && x < buf.length && (sh.inlineAt(x) || sh.axisObj(x))) n++; }
      }
      if (n > bn) { bn = n; best = b; }
    }
    return best;
  };
  // maps from the code for a big-endian file whose maps were partly found otherwise. Returns null when the file has
  // too few calls to be program code, else { maps, base, fns, info }.
  PPC.codeMaps = function (buf, existing, opts) {
    opts = opts || {};
    let calls = 0; for (let o = 0; o + 4 <= buf.length; o += 4) { const w = word(buf, o); if ((w >>> 26) === 18 && (w & 1)) calls++; }
    if (calls < 300) return null;
    const base = opts.base != null ? opts.base : PPC.guessBase(buf);
    const r = PPC.mapsFromCode(buf, { base });
    const added = ECUref().addCodeMaps(existing, r.maps, false);
    return { maps: added, base, fns: r.fns, starts: r.starts, info: added.length ? { kind: 'Maps from the code (lookup calls)', from: added[0].Z, to: added[added.length - 1].Z, count: added.length, le: false } : null };
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PPC;
  else root.PPC = PPC;
})(typeof window !== 'undefined' ? window : globalThis);
