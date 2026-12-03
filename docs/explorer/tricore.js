// TriCore helpers for ECU code (Infineon TC17xx / TC27x / TC29x, little-endian, 16- and 32-bit instructions):
// a disassembler for the instructions that matter when reading ECU code (branches, calls, address building,
// loads and stores, moves, simple arithmetic and compares) and a reference scanner that follows which
// constant addresses the code builds (movh.a + lea, movh + addi, the global base registers a0 / a1 / a8 / a9).
// Instructions it does not know are shown as ".hw" / ".w" with their raw value; lengths are always right
// (bit 0 of the first halfword says 16 or 32 bit), so the listing never loses step.
// Copyright (c) 2026 Delaybrain. SPDX-License-Identifier: GPL-3.0-or-later (see LICENSE in the repository root)
(function (root) {
  'use strict';
  const TC = {};
  const sx = (v, b) => (v & (1 << (b - 1)) ? v - (1 << b) : v);
  const hex = (n) => '0x' + (n >>> 0).toString(16).toUpperCase();
  const D = (n) => 'd' + n, A = (n) => (n === 10 ? 'sp' : n === 11 ? 'a11' : 'a' + n);
  const h16 = (buf, o) => buf[o] | (buf[o + 1] << 8);
  const w32 = (buf, o) => (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)) >>> 0;
  TC.len = (buf, o) => (buf[o] & 1 ? 4 : 2);
  // segment 0xA (and 0xB) is the non-cached view of segment 0x8 (0x9): same flash
  TC.cached = (a) => (a >>> 28 === 0xA || a >>> 28 === 0xB ? (a - 0x20000000) >>> 0 : a >>> 0);

  // memory operand text: [a4]0x10, [+a4]4 (pre-increment), [a4+]4 (post-increment)
  const mem = (b, off, mode) => (mode === 'pre' ? '[+' + A(b) + ']' : mode === 'post' ? '[' + A(b) + '+]' : '[' + A(b) + ']') + (off ? off : '');
  const BO_LD = { 0x0: 'ld.b', 0x1: 'ld.bu', 0x2: 'ld.h', 0x3: 'ld.hu', 0x4: 'ld.w', 0x5: 'ld.d', 0x6: 'ld.a', 0x7: 'ld.da', 0x8: 'ld.q' };
  const BO_ST = { 0x0: 'st.b', 0x2: 'st.h', 0x4: 'st.w', 0x5: 'st.d', 0x6: 'st.a', 0x7: 'st.da', 0x8: 'st.q' };
  const WID = { b: 1, bu: 1, h: 2, hu: 2, w: 4, d: 8, a: 4, da: 8, q: 2 };
  const isA = (mn) => /\.a$|\.da$/.test(mn);
  // RR / RC operations on data registers (op2 -> name); the most common ones
  const RR0B = { 0x00: 'add', 0x02: 'adds', 0x08: 'sub', 0x0A: 'subs', 0x10: 'eq', 0x11: 'ne', 0x12: 'lt', 0x13: 'lt.u', 0x14: 'ge', 0x15: 'ge.u',
    0x18: 'min', 0x19: 'min.u', 0x1A: 'max', 0x1B: 'max.u', 0x1C: 'abs', 0x1F: 'mov', 0x20: 'and.eq', 0x24: 'or.eq', 0x27: 'or.ne', 0x0E: 'absdif', 0x30: 'abs', 0x80: 'mov', 0x1D: 'abss' };
  const RR0F = { 0x00: 'sh', 0x01: 'sha', 0x02: 'shas', 0x08: 'and', 0x09: 'nand', 0x0A: 'or', 0x0B: 'nor', 0x0C: 'xor', 0x0D: 'xnor', 0x0E: 'andn', 0x0F: 'orn', 0x1B: 'clz' };
  const RC8B = { 0x00: 'add', 0x02: 'adds', 0x05: 'adds.u', 0x08: 'rsub', 0x10: 'eq', 0x11: 'ne', 0x12: 'lt', 0x13: 'lt.u', 0x14: 'ge', 0x15: 'ge.u',
    0x18: 'min', 0x19: 'min.u', 0x1A: 'max', 0x1B: 'max.u', 0x20: 'and.eq', 0x24: 'or.eq', 0x27: 'or.ne', 0x0E: 'absdif' };
  const RC8F = { 0x00: 'sh', 0x01: 'sha', 0x02: 'shas', 0x08: 'and', 0x09: 'nand', 0x0A: 'or', 0x0B: 'nor', 0x0C: 'xor', 0x0D: 'xnor', 0x0E: 'andn', 0x0F: 'orn' };
  const RR01 = { 0x00: 'mov.aa', 0x01: 'add.a', 0x02: 'sub.a', 0x40: 'eq.a', 0x41: 'ne.a', 0x42: 'lt.a', 0x43: 'ge.a', 0x48: 'eqz.a', 0x49: 'nez.a', 0x4C: 'mov.d', 0x60: 'addsc.a', 0x62: 'addsc.at', 0x63: 'mov.a' };
  const SYS = { 0x00: 'nop', 0x04: 'debug', 0x06: 'ret', 0x07: 'rfe', 0x05: 'rfm', 0x08: 'svlcx', 0x09: 'rslcx', 0x0C: 'enable', 0x0D: 'disable', 0x12: 'dsync', 0x13: 'isync', 0x14: 'trapsv', 0x15: 'trapv', 0x0E: 'restore', 0x0F: 'bisr', 0x03: 'fret' };

  // Decode one instruction at file offset o, memory address pc.
  // Returns { len, mn, ops, target, kind, s } — kind: 'jump' | 'cjump' | 'call' | 'ret' | 'ijump' | 'icall' | null;
  // s = semantics for the reference scanner: { k, ... } (see step()).
  TC.decode = function (buf, o, pc) {
    if (o + 2 > buf.length) return { len: 2, mn: '.end', ops: '', target: null, kind: null, s: null };
    const hw = h16(buf, o), op = hw & 0xff;
    if (!(op & 1)) return dec16(hw, op, pc);
    if (o + 4 > buf.length) return { len: 2, mn: '.hw', ops: hex(hw), target: null, kind: null, s: null };
    return dec32(w32(buf, o), pc);
  };

  function dec16(hw, op, pc) {
    const r = { len: 2, mn: '.hw', ops: hex(hw), target: null, kind: null, s: null };
    const a = (hw >>> 8) & 15, b = (hw >>> 12) & 15, c8 = (hw >>> 8) & 0xff;
    const set = (mn, ops, s, extra) => { r.mn = mn; r.ops = ops; r.s = s || null; if (extra) Object.assign(r, extra); return r; };
    const br = (mn, ops, t, kind) => set(mn, ops ? ops + ', ' + hex(t) : hex(t), null, { target: t >>> 0, kind: kind || 'cjump' });
    switch (op) {
      case 0x00: {                                         // SR: nop / ret / rfe / debug
        const n = { 0x0: 'nop', 0x9: 'ret', 0x8: 'rfe', 0xA: 'debug', 0x7: 'fret' }[b];
        if (!n) return r;
        return set(n, '', null, n === 'ret' || n === 'rfe' || n === 'fret' ? { kind: 'ret' } : null);
      }
      case 0x3C: return br('j', '', pc + 2 * sx(c8, 8), 'jump');
      case 0x5C: return br('call', '', pc + 2 * sx(c8, 8), 'call');
      case 0xDC: return b === 0 ? set('ji', A(a), null, { kind: 'ijump' }) : r;
      case 0x6E: return br('jz', 'd15', pc + 2 * sx(c8, 8));
      case 0xEE: return br('jnz', 'd15', pc + 2 * sx(c8, 8));
      case 0x1E: return br('jeq', 'd15, ' + sx(b, 4), pc + 2 * a);
      case 0x9E: return br('jeq', 'd15, ' + sx(b, 4), pc + 2 * (a + 16));
      case 0x5E: return br('jne', 'd15, ' + sx(b, 4), pc + 2 * a);
      case 0xDE: return br('jne', 'd15, ' + sx(b, 4), pc + 2 * (a + 16));
      case 0x3E: return br('jeq', 'd15, ' + D(b), pc + 2 * a);
      case 0xBE: return br('jeq', 'd15, ' + D(b), pc + 2 * (a + 16));
      case 0x7E: return br('jne', 'd15, ' + D(b), pc + 2 * a);
      case 0xFE: return br('jne', 'd15, ' + D(b), pc + 2 * (a + 16));
      case 0xBC: return br('jz.a', A(b), pc + 2 * a);
      case 0x7C: return br('jnz.a', A(b), pc + 2 * a);
      case 0x76: return br('jz', D(b), pc + 2 * a);
      case 0xF6: return br('jnz', D(b), pc + 2 * a);
      case 0x0E: return br('jltz', D(b), pc + 2 * a);
      case 0x4E: return br('jgtz', D(b), pc + 2 * a);
      case 0x8E: return br('jlez', D(b), pc + 2 * a);
      case 0xCE: return br('jgez', D(b), pc + 2 * a);
      case 0x2E: return br('jz.t', 'd15, ' + b, pc + 2 * a);
      case 0xAE: return br('jnz.t', 'd15, ' + b, pc + 2 * a);
      case 0xFC: return br('loop', A(b), pc + 2 * (a - 16));
      // moves
      case 0x02: return set('mov', D(a) + ', ' + D(b), { k: 'movdd', d: a, s: b });
      case 0x82: return set('mov', D(a) + ', ' + sx(b, 4), { k: 'movdi', d: a, v: sx(b, 4) });
      case 0xDA: return set('mov', 'd15, ' + c8, { k: 'movdi', d: 15, v: c8 });
      case 0x40: return set('mov.aa', A(a) + ', ' + A(b), { k: 'movaa', d: a, s: b });
      case 0x60: return set('mov.a', A(a) + ', ' + D(b), { k: 'movad', d: a, s: b });
      case 0xA0: return set('mov.a', A(a) + ', ' + b, { k: 'movai', d: a, v: b });
      case 0x80: return set('mov.d', D(a) + ', ' + A(b), { k: 'movda', d: a, s: b });
      // arithmetic
      case 0x42: return set('add', D(a) + ', ' + D(b), { k: 'dclob', d: a });
      case 0xC2: return set('add', D(a) + ', ' + sx(b, 4), { k: 'addi', d: a, s: a, v: sx(b, 4) });
      case 0x12: return set('add', D(a) + ', d15, ' + D(b), { k: 'dclob', d: a });
      case 0x1A: return set('add', 'd15, ' + D(a) + ', ' + D(b), { k: 'dclob', d: 15 });
      case 0x92: return set('add', D(a) + ', d15, ' + sx(b, 4), { k: 'addi', d: a, s: 15, v: sx(b, 4) });
      case 0x9A: return set('add', 'd15, ' + D(a) + ', ' + sx(b, 4), { k: 'addi', d: 15, s: a, v: sx(b, 4) });
      case 0x30: return set('add.a', A(a) + ', ' + A(b), { k: 'aclob', d: a });
      case 0xB0: return set('add.a', A(a) + ', ' + sx(b, 4), { k: 'adda', d: a, s: a, v: sx(b, 4) });
      case 0x20: return set('sub.a', 'sp, ' + c8, { k: 'aclob', d: 10 });
      case 0xA2: return set('sub', D(a) + ', ' + D(b), { k: 'dclob', d: a });
      case 0x52: return set('sub', D(a) + ', d15, ' + D(b), { k: 'dclob', d: a });
      case 0x5A: return set('sub', 'd15, ' + D(a) + ', ' + D(b), { k: 'dclob', d: 15 });
      case 0xE2: return set('mul', D(a) + ', ' + D(b), { k: 'dclob', d: a });
      case 0x26: return set('and', D(a) + ', ' + D(b), { k: 'dclob', d: a });
      case 0x16: return set('and', 'd15, ' + c8, { k: 'dclob', d: 15 });
      case 0xA6: return set('or', D(a) + ', ' + D(b), { k: 'dclob', d: a });
      case 0x96: return set('or', 'd15, ' + c8, { k: 'dclob', d: 15 });
      case 0xC6: return set('xor', D(a) + ', ' + D(b), { k: 'dclob', d: a });
      case 0x06: return set('sh', D(a) + ', ' + sx(b, 4), { k: 'dclob', d: a });
      case 0x86: return set('sha', D(a) + ', ' + sx(b, 4), { k: 'dclob', d: a });
      case 0x3A: return set('eq', 'd15, ' + D(a) + ', ' + D(b), { k: 'dclob', d: 15 });
      case 0xBA: return set('eq', 'd15, ' + D(a) + ', ' + sx(b, 4), { k: 'dclob', d: 15 });
      case 0x7A: return set('lt', 'd15, ' + D(a) + ', ' + D(b), { k: 'dclob', d: 15 });
      case 0xFA: return set('lt', 'd15, ' + D(a) + ', ' + sx(b, 4), { k: 'dclob', d: 15 });
      case 0x2A: return set('cmov', D(a) + ', d15, ' + D(b), { k: 'dclob', d: a });
      case 0xAA: return set('cmov', D(a) + ', d15, ' + sx(b, 4), { k: 'dclob', d: a });
      case 0x6A: return set('cmovn', D(a) + ', d15, ' + D(b), { k: 'dclob', d: a });
      case 0xEA: return set('cmovn', D(a) + ', d15, ' + sx(b, 4), { k: 'dclob', d: a });
      case 0x46: return b === 0 ? set('not', D(a), { k: 'dclob', d: a }) : r;
      case 0x32: return set(['sat.b', 'sat.bu', 'sat.h', 'sat.hu', '', 'rsub'][b] || '.hw', b < 6 && b !== 4 ? D(a) : hex(hw), { k: 'dclob', d: a });
      case 0x10: case 0x50: case 0x90: case 0xD0:          // addsc.a a[a], a[b], d15, n
        return set('addsc.a', A(a) + ', ' + A(b) + ', d15, ' + (op >>> 6), { k: 'aclob', d: a });
      // loads and stores (16-bit)
      case 0x14: return ldst('ld.bu', D(a), b, 0, 'base', true, a);
      case 0x04: return ldst('ld.bu', D(a), b, 0, 'post', true, a);
      case 0x08: return ldst('ld.bu', D(a), 15, b, 'base', true, a);
      case 0x0C: return ldst('ld.bu', 'd15', b, a, 'base', true, 15);
      case 0x94: return ldst('ld.h', D(a), b, 0, 'base', true, a);
      case 0x84: return ldst('ld.h', D(a), b, 0, 'post', true, a);
      case 0x88: return ldst('ld.h', D(a), 15, 2 * b, 'base', true, a);
      case 0x8C: return ldst('ld.h', 'd15', b, 2 * a, 'base', true, 15);
      case 0x54: return ldst('ld.w', D(a), b, 0, 'base', true, a);
      case 0x44: return ldst('ld.w', D(a), b, 0, 'post', true, a);
      case 0x48: return ldst('ld.w', D(a), 15, 4 * b, 'base', true, a);
      case 0x4C: return ldst('ld.w', 'd15', b, 4 * a, 'base', true, 15);
      case 0x58: return ldst('ld.w', 'd15', 10, 4 * c8, 'base', true, 15);
      case 0xD4: return ldst('ld.a', A(a), b, 0, 'base', true, a);
      case 0xC4: return ldst('ld.a', A(a), b, 0, 'post', true, a);
      case 0xC8: return ldst('ld.a', A(a), 15, 4 * b, 'base', true, a);
      case 0xCC: return ldst('ld.a', 'a15', b, 4 * a, 'base', true, 15);
      case 0xD8: return ldst('ld.a', 'a15', 10, 4 * c8, 'base', true, 15);
      case 0x34: return ldst('st.b', D(a), b, 0, 'base', false);
      case 0x24: return ldst('st.b', D(a), b, 0, 'post', false);
      case 0x28: return ldst('st.b', D(a), 15, b, 'base', false);
      case 0x2C: return ldst('st.b', 'd15', b, a, 'base', false);
      case 0xB4: return ldst('st.h', D(a), b, 0, 'base', false);
      case 0xA4: return ldst('st.h', D(a), b, 0, 'post', false);
      case 0xA8: return ldst('st.h', D(a), 15, 2 * b, 'base', false);
      case 0xAC: return ldst('st.h', 'd15', b, 2 * a, 'base', false);
      case 0x74: return ldst('st.w', D(a), b, 0, 'base', false);
      case 0x64: return ldst('st.w', D(a), b, 0, 'post', false);
      case 0x68: return ldst('st.w', D(a), 15, 4 * b, 'base', false);
      case 0x6C: return ldst('st.w', 'd15', b, 4 * a, 'base', false);
      case 0x78: return ldst('st.w', 'd15', 10, 4 * c8, 'base', false);
      case 0xF4: return ldst('st.a', A(a), b, 0, 'base', false);
      case 0xE4: return ldst('st.a', A(a), b, 0, 'post', false);
      case 0xE8: return ldst('st.a', A(a), 15, 4 * b, 'base', false);
      case 0xEC: return ldst('st.a', 'a15', b, 4 * a, 'base', false);
      case 0xF8: return ldst('st.a', 'a15', 10, 4 * c8, 'base', false);
    }
    return r;
    // reg text, base register, offset, mode, load?, destination register number (loads)
    function ldst(mn, reg, base, off, mode, load, dst) {
      return set(mn, load ? reg + ', ' + mem(base, off, mode) : mem(base, off, mode) + ', ' + reg,
        { k: load ? 'ld' : 'st', mn, base, off, mode, d: dst, isA: isA(mn), w: WID[mn.split('.')[1]] });
    }
  }

  function dec32(w, pc) {
    const op = w & 0xff, a = (w >>> 8) & 15, b = (w >>> 12) & 15, c = (w >>> 28) & 15;
    const r = { len: 4, mn: '.w', ops: hex(w), target: null, kind: null, s: null };
    const set = (mn, ops, s, extra) => { r.mn = mn; r.ops = ops; r.s = s || null; if (extra) Object.assign(r, extra); return r; };
    const disp24 = () => sx(((w >>> 16) & 0xffff) | (((w >>> 8) & 0xff) << 16), 24);
    const abs24 = () => { const d = ((w >>> 16) & 0xffff) | (((w >>> 8) & 0xff) << 16); return (((d >>> 20) & 15) * 0x10000000 + (d & 0xfffff) * 2) >>> 0; };
    const disp15 = () => sx((w >>> 16) & 0x7fff, 15);
    const br = (mn, ops, kind) => { const t = (pc + 2 * disp15()) >>> 0; return set(mn, ops + ', ' + hex(t), null, { target: t, kind: kind || 'cjump' }); };
    const const16 = (w >>> 12) & 0xffff;
    // BO / BOL offsets
    const off10 = sx(((w >>> 16) & 0x3f) | (((w >>> 28) & 15) << 6), 10);
    const off16 = sx(((w >>> 16) & 0x3f) | (((w >>> 22) & 0x3f) << 10) | (((w >>> 28) & 15) << 6), 16);
    // ABS address: off18 = {[25:22] -> 17:14, [31:28] -> 13:10, [15:12] -> 9:6, [21:16] -> 5:0}; EA = {off18[17:14], 14'b0, off18[13:0]}
    const absEA = () => {
      const lo14 = ((w >>> 16) & 0x3f) | (((w >>> 12) & 15) << 6) | (((w >>> 28) & 15) << 10), hi4 = (w >>> 22) & 15;
      return (hi4 * 0x10000000 + lo14) >>> 0;
    };
    const ldst = (mn, reg, base, off, mode, load, dst) => set(mn, load ? reg + ', ' + mem(base, off, mode) : mem(base, off, mode) + ', ' + reg,
      { k: load ? 'ld' : 'st', mn, base, off, mode, d: dst, isA: isA(mn), w: WID[mn.split('.')[1]] });
    const ldabs = (mn, reg, load, dst) => { const ea = absEA(); return set(mn, load ? reg + ', ' + hex(ea) : hex(ea) + ', ' + reg, { k: load ? 'lda' : 'sta', mn, ea, d: dst, isA: isA(mn), w: WID[mn.split('.')[1]] }); };
    switch (op) {
      // calls and jumps
      case 0x1D: { const t = (pc + 2 * disp24()) >>> 0; return set('j', hex(t), null, { target: t, kind: 'jump' }); }
      case 0x5D: { const t = (pc + 2 * disp24()) >>> 0; return set('jl', hex(t), null, { target: t, kind: 'call' }); }
      case 0x6D: { const t = (pc + 2 * disp24()) >>> 0; return set('call', hex(t), null, { target: t, kind: 'call' }); }
      case 0x9D: { const t = abs24(); return set('ja', hex(t), null, { target: t, kind: 'jump' }); }
      case 0xDD: { const t = abs24(); return set('jla', hex(t), null, { target: t, kind: 'call' }); }
      case 0xED: { const t = abs24(); return set('calla', hex(t), null, { target: t, kind: 'call' }); }
      case 0x2D: {
        const o2 = (w >>> 20) & 0xff;
        if (o2 === 0x00) return set('calli', A(a), null, { kind: 'icall' });
        if (o2 === 0x02) return set('jli', A(a), null, { kind: 'icall' });
        if (o2 === 0x03) return set('ji', A(a), null, { kind: 'ijump' });
        return r;
      }
      case 0x0D: { const o2 = (w >>> 22) & 0x3f, n = SYS[o2]; if (!n) return r; return set(n, '', null, n === 'ret' || n === 'rfe' || n === 'rfm' || n === 'fret' ? { kind: 'ret' } : null); }
      // conditional branches
      case 0xDF: return br(w >>> 31 ? 'jne' : 'jeq', D(a) + ', ' + sx(b, 4));
      case 0x5F: return br(w >>> 31 ? 'jne' : 'jeq', D(a) + ', ' + D(b));
      case 0xFF: return br(w >>> 31 ? 'jge.u' : 'jge', D(a) + ', ' + (w >>> 31 ? b : sx(b, 4)));
      case 0x7F: return br(w >>> 31 ? 'jge.u' : 'jge', D(a) + ', ' + D(b));
      case 0xBF: return br(w >>> 31 ? 'jlt.u' : 'jlt', D(a) + ', ' + (w >>> 31 ? b : sx(b, 4)));
      case 0x3F: return br(w >>> 31 ? 'jlt.u' : 'jlt', D(a) + ', ' + D(b));
      case 0x9F: return br(w >>> 31 ? 'jnei' : 'jned', D(a) + ', ' + sx(b, 4));
      case 0x1F: return br(w >>> 31 ? 'jnei' : 'jned', D(a) + ', ' + D(b));
      case 0x7D: return br(w >>> 31 ? 'jne.a' : 'jeq.a', A(a) + ', ' + A(b));
      case 0xBD: return br(w >>> 31 ? 'jnz.a' : 'jz.a', A(a));
      case 0x6F: case 0xEF: return br(w >>> 31 ? 'jnz.t' : 'jz.t', D(a) + ', ' + (b | ((op >>> 7) << 4)));
      case 0xFD: return br(w >>> 31 ? 'loopu' : 'loop', w >>> 31 ? '' : A(b));
      // constants and addresses
      case 0x91: return set('movh.a', A(c) + ', ' + hex(const16), { k: 'movha', d: c, v: (const16 * 0x10000) >>> 0 });
      case 0x7B: return set('movh', D(c) + ', ' + hex(const16), { k: 'movh', d: c, v: (const16 * 0x10000) >>> 0 });
      case 0x3B: return set('mov', D(c) + ', ' + sx(const16, 16), { k: 'movdi', d: c, v: sx(const16, 16) });
      case 0xBB: return set('mov.u', D(c) + ', ' + hex(const16), { k: 'movdi', d: c, v: const16 });
      case 0x1B: return set('addi', D(c) + ', ' + D(a) + ', ' + sx(const16, 16), { k: 'addi', d: c, s: a, v: sx(const16, 16) });
      case 0x9B: return set('addih', D(c) + ', ' + D(a) + ', ' + hex(const16), { k: 'addi', d: c, s: a, v: (const16 * 0x10000) | 0 });
      case 0x11: return set('addih.a', A(c) + ', ' + A(a) + ', ' + hex(const16), { k: 'adda', d: c, s: a, v: (const16 * 0x10000) | 0 });
      case 0xD9: return set('lea', A(a) + ', ' + mem(b, off16, 'base'), { k: 'lea', d: a, base: b, off: off16 });
      case 0xC5: { const o2 = (w >>> 26) & 3; const ea = absEA(); if (o2 === 0) return set('lea', A(a) + ', ' + hex(ea), { k: 'leaabs', d: a, ea }); return r; }
      // loads / stores with a 16-bit offset (BOL)
      case 0x19: return ldst('ld.w', D(a), b, off16, 'base', true, a);
      case 0x99: return ldst('ld.a', A(a), b, off16, 'base', true, a);
      case 0x79: return ldst('ld.b', D(a), b, off16, 'base', true, a);
      case 0x39: return ldst('ld.bu', D(a), b, off16, 'base', true, a);
      case 0xC9: return ldst('ld.h', D(a), b, off16, 'base', true, a);
      case 0xB9: return ldst('ld.hu', D(a), b, off16, 'base', true, a);
      case 0x59: return ldst('st.w', D(a), b, off16, 'base', false);
      case 0xB5: return ldst('st.a', A(a), b, off16, 'base', false);
      case 0xE9: return ldst('st.b', D(a), b, off16, 'base', false);
      case 0xF9: return ldst('st.h', D(a), b, off16, 'base', false);
      // loads / stores with a 10-bit offset (BO): base + offset, post- and pre-increment
      case 0x09: case 0x89: {
        const o2 = (w >>> 22) & 0x3f, kind = o2 >>> 4, sub = o2 & 15, load = op === 0x09;
        const mode = kind === 2 ? 'base' : kind === 0 ? 'post' : kind === 1 ? 'pre' : null;
        const mn = (load ? BO_LD : BO_ST)[sub];
        if (!mode || !mn) return r;
        const reg = isA(mn) ? A(a) : D(a);
        return ldst(mn, reg, b, off10, mode, load, a);
      }
      // absolute loads / stores (ABS)
      case 0x85: { const mn = ['ld.w', 'ld.d', 'ld.a', 'ld.da'][(w >>> 26) & 3]; return ldabs(mn, isA(mn) ? A(a) : D(a), true, a); }
      case 0x05: { const mn = ['ld.b', 'ld.bu', 'ld.h', 'ld.hu'][(w >>> 26) & 3]; return ldabs(mn, D(a), true, a); }
      case 0xA5: { const mn = ['st.w', 'st.d', 'st.a', 'st.da'][(w >>> 26) & 3]; return ldabs(mn, isA(mn) ? A(a) : D(a), false); }
      case 0x25: { const o2 = (w >>> 26) & 3; if (o2 === 1 || o2 === 3) return r; const mn = o2 === 0 ? 'st.b' : 'st.h'; return ldabs(mn, D(a), false); }
      // register operations
      case 0x01: {
        const o2 = (w >>> 20) & 0xff, n = RR01[o2];
        if (!n) return r;
        if (n === 'mov.aa') return set(n, A(c) + ', ' + A(b), { k: 'movaa', d: c, s: b });
        if (n === 'mov.a') return set(n, A(c) + ', ' + D(b), { k: 'movad', d: c, s: b });
        if (n === 'mov.d') return set(n, D(c) + ', ' + A(b), { k: 'movda', d: c, s: b });
        if (/^(eq|ne|lt|ge)/.test(n)) return set(n, D(c) + ', ' + A(a) + (n.includes('z') ? '' : ', ' + A(b)), { k: 'dclob', d: c });
        return set(n, A(c) + ', ' + A(a) + ', ' + (n.startsWith('addsc') ? D(b) + ', ' + ((w >>> 16) & 3) : A(b)), { k: 'aclob', d: c });
      }
      case 0x0B: { const o2 = (w >>> 20) & 0xff, n = RR0B[o2]; if (!n) return set('.w', hex(w), { k: 'dclob', d: c }); return set(n, D(c) + ', ' + (n === 'mov' ? D(b) : D(a) + ', ' + D(b)), n === 'mov' ? { k: 'movdd', d: c, s: b } : { k: 'dclob', d: c }); }
      case 0x0F: { const o2 = (w >>> 20) & 0xff, n = RR0F[o2]; if (!n) return set('.w', hex(w), { k: 'dclob', d: c }); return set(n, D(c) + ', ' + D(a) + ', ' + D(b), { k: 'dclob', d: c }); }
      case 0x8B: { const o2 = (w >>> 21) & 0x7f, n = RC8B[o2], k9 = (w >>> 12) & 0x1ff; if (!n) return set('.w', hex(w), { k: 'dclob', d: c }); const v = /\.u$/.test(n) ? k9 : sx(k9, 9); return set(n, D(c) + ', ' + D(a) + ', ' + v, n === 'add' ? { k: 'addi', d: c, s: a, v } : { k: 'dclob', d: c }); }
      case 0x8F: { const o2 = (w >>> 21) & 0x7f, n = RC8F[o2], k9 = (w >>> 12) & 0x1ff; if (!n) return set('.w', hex(w), { k: 'dclob', d: c }); return set(n, D(c) + ', ' + D(a) + ', ' + (/^sh/.test(n) ? sx(k9 & 0x3f, 6) : hex(k9)), { k: 'dclob', d: c }); }
      // bit fields: extract / insert (RRPW, RCPW): pos [27:23], width [20:16]
      case 0x37: { const o2 = (w >>> 21) & 3, pos = (w >>> 23) & 31, wd = (w >>> 16) & 31, n = ['insert', 'imask', 'extr', 'extr.u'][o2];
        return set(n, (n === 'imask' ? 'e' + c : D(c)) + ', ' + D(a) + (o2 < 2 ? ', ' + D(b) : '') + ', ' + pos + ', ' + wd, { k: 'dclob', d: c }); }
      case 0xB7: { const o2 = (w >>> 21) & 3, pos = (w >>> 23) & 31, wd = (w >>> 16) & 31; if (o2 > 1) return set('.w', hex(w), { k: 'dclob', d: c });
        return set(o2 ? 'imask' : 'insert', (o2 ? 'e' + c : D(c)) + ', ' + (o2 ? '' : D(a) + ', ') + b + ', ' + pos + ', ' + wd, { k: 'dclob', d: c }); }
      // core registers
      case 0x4D: return set('mfcr', D(c) + ', ' + hex(const16), { k: 'dclob', d: c });
      case 0xCD: return set('mtcr', hex(const16) + ', ' + D(a));
      // select and conditional add (RRR / RCR): d[c] = cond d[d] ? ...
      case 0x2B: { const o2 = (w >>> 20) & 15, n = ['cadd', 'caddn', 'csub', 'csubn', 'sel', 'seln'][o2], dd = (w >>> 24) & 15; if (!n) return set('.w', hex(w), { k: 'dclob', d: c });
        return set(n, D(c) + ', ' + D(dd) + ', ' + D(a) + ', ' + D(b), { k: 'dclob', d: c }); }
      case 0xAB: { const o2 = (w >>> 21) & 7, n = { 0: 'cadd', 1: 'caddn', 4: 'sel', 5: 'seln' }[o2], dd = (w >>> 24) & 15, k9 = sx((w >>> 12) & 0x1ff, 9); if (!n) return set('.w', hex(w), { k: 'dclob', d: c });
        return set(n, D(c) + ', ' + D(dd) + ', ' + D(a) + ', ' + k9, { k: 'dclob', d: c }); }
      // multiply (and multiply-add): shown by name, operands as raw value
      case 0x53: return set('mul', D(c) + ', ' + D(a) + ', ' + sx((w >>> 12) & 0x1ff, 9), { k: 'dclob', d: c });
      case 0x73: return set('mul', D(c) + ', ' + D(a) + ', ' + D(b), { k: 'dclob', d: c });
      case 0x13: case 0x03: return set('madd', D(c) + ', …  (' + hex(w) + ')', { k: 'dclob', d: c });
      case 0x33: case 0x23: return set('msub', D(c) + ', …  (' + hex(w) + ')', { k: 'dclob', d: c });
      case 0x4B: case 0x6B: return set('fpu/div', D(c) + ', …  (' + hex(w) + ')', { k: 'dclob', d: c });
      case 0xD5: return set('st.t', hex(w));
      case 0x77: case 0x17: case 0x57: case 0xD7: case 0x97: case 0x07: case 0x87: case 0xC7: case 0x47: case 0x27: case 0x67: case 0xA7:
        return set('.w', hex(w), { k: 'dclob', d: c });     // multiply, bit field and bit operations: result in d[c]
    }
    return r;
  }

  // register state for the reference scanner: known constant values of a0..a15 and d0..d15 (null = unknown)
  const fresh = (glob) => { const s = { a: new Array(16).fill(null), d: new Array(16).fill(null) }; if (glob) for (const k of [0, 1, 8, 9]) s.a[k] = glob[k] != null ? glob[k] : null; return s; };
  // apply one decoded instruction; returns the address it builds / reads / writes, or null
  function step(st, ins, readWord) {
    const s = ins.s; if (!s) return null;
    const A_ = st.a, D_ = st.d;
    switch (s.k) {
      case 'movha': A_[s.d] = s.v; return null;
      case 'movh': D_[s.d] = s.v; return null;
      case 'movdi': D_[s.d] = s.v >>> 0; return null;
      case 'movai': A_[s.d] = s.v; return null;
      case 'movdd': D_[s.d] = D_[s.s]; return null;
      case 'movaa': A_[s.d] = A_[s.s]; return null;
      case 'movad': A_[s.d] = D_[s.s]; return null;
      case 'movda': D_[s.d] = A_[s.s]; return null;
      case 'addi': D_[s.d] = D_[s.s] != null ? (D_[s.s] + s.v) >>> 0 : null; return D_[s.d] != null && s.v && (D_[s.s] >>> 16) ? { kind: 'addi', ea: D_[s.d], reg: 'd' + s.d } : null;
      case 'adda': A_[s.d] = A_[s.s] != null ? (A_[s.s] + s.v) >>> 0 : null; return null;
      case 'lea': { const b = A_[s.base]; A_[s.d] = b != null ? (b + s.off) >>> 0 : null; return A_[s.d] != null ? { kind: 'lea', ea: A_[s.d], reg: A(s.d), via: [0, 1, 8, 9].includes(s.base) ? A(s.base) : null } : null; }
      case 'leaabs': A_[s.d] = s.ea; return { kind: 'lea', ea: s.ea, reg: A(s.d) };
      case 'ld': case 'st': {
        const b = A_[s.base]; let res = null;
        if (b != null && s.mode !== 'post' && s.mode !== 'pre') res = { kind: s.k, ea: (b + s.off) >>> 0, w: s.w, reg: s.d != null ? (s.isA ? A(s.d) : D(s.d)) : null, via: [0, 1, 8, 9].includes(s.base) ? A(s.base) : null, mn: s.mn };
        else if (b != null && s.mode === 'pre') { A_[s.base] = (b + s.off) >>> 0; res = { kind: s.k, ea: A_[s.base], w: s.w, mn: s.mn }; }
        else if (b != null && s.mode === 'post') { res = { kind: s.k, ea: b, w: s.w, mn: s.mn }; A_[s.base] = (b + s.off) >>> 0; }
        if (s.k === 'ld') { const v = res && s.w === 4 && readWord ? readWord(res.ea) : null; if (s.isA) A_[s.d] = v; else D_[s.d] = v; }
        return res;
      }
      case 'lda': case 'sta': {
        const res = { kind: s.k === 'lda' ? 'ld' : 'st', ea: s.ea, w: s.w, mn: s.mn };
        if (s.k === 'lda') { const v = s.w === 4 && readWord ? readWord(s.ea) : null; if (s.isA) A_[s.d] = v; else D_[s.d] = v; }
        return res;
      }
      case 'dclob': D_[s.d] = null; return null;
      case 'aclob': A_[s.d] = null; return null;
    }
    return null;
  }
  TC.step = step;
  TC.fresh = fresh;

  // global base registers: the start-up code loads a0, a1, a8 and a9 with movh.a + lea (small data areas).
  // Returns { 0: value, 1: value, 8: value, 9: value } for the ones found (most frequent set-up wins).
  TC.globals = function (buf, base) {
    base = base || 0;
    const votes = { 0: new Map(), 1: new Map(), 8: new Map(), 9: new Map() };
    for (let o = 0; o + 8 <= buf.length; o += 2) {
      if (buf[o] !== 0x91) continue;
      const w = w32(buf, o), cR = (w >>> 28) & 15;
      if (!(cR in votes)) continue;
      const hi = (((w >>> 12) & 0xffff) * 0x10000) >>> 0;
      const n = TC.decode(buf, o + 4, o + 4 + base);
      if (n.s && n.s.k === 'lea' && n.s.d === cR && n.s.base === cR) { const v = (hi + n.s.off) >>> 0; votes[cR].set(v, (votes[cR].get(v) || 0) + 1); }
    }
    const out = {};
    for (const k of [0, 1, 8, 9]) { let best = null, bn = 0; votes[k].forEach((n, v) => { if (n > bn) { bn = n; best = v; } }); if (best != null) out[k] = best; }
    return out;
  };

  // listing of [from, to) (file offsets), with the address each instruction builds or uses (ea)
  // walk [from, to) instruction by instruction with the register state; fn(o, ins, ref, st) for each one.
  // After a return everything is forgotten; after a jump the address registers are kept (pointers set up once at
  // the start of a function stay valid on its paths in compiled ECU code), data registers are not (opts.keepA = false: forget all).
  TC.walk = function (buf, from, to, base, opts, fn) {
    base = base || 0; opts = opts || {};
    const st = fresh(opts.globals), keep = opts.keepA !== false;
    const readWord = opts.readWord || ((ea) => { const o = TC.cached(ea) - base; return o >= 0 && o + 4 <= buf.length ? w32(buf, o) : null; });
    for (let o = from & ~1; o < to && o + 2 <= buf.length;) {
      // erased flash (0xFF) and zero fill: skip whole runs instead of decoding them (big images are mostly empty)
      if (opts.skipEmpty !== false && (buf[o] === 0xff || buf[o] === 0) && o + 64 <= to) {
        const b = buf[o]; let e = o; while (e < to && buf[e] === b) e++;
        if (e - o >= 64) { o = e - ((e - o) & 1); const g = fresh(opts.globals); st.a = g.a; st.d = g.d; continue; }
      }
      const ins = TC.decode(buf, o, o + base), ref = step(st, ins, readWord);
      fn(o, ins, ref, st);
      if (ins.kind === 'call' || ins.kind === 'icall') { st.a[2] = st.a[3] = null; for (let k = 2; k <= 7; k++) st.d[k] = null; for (let k = 4; k <= 7; k++) st.a[k] = null; }
      if (ins.kind === 'ret' || ((ins.kind === 'jump' || ins.kind === 'ijump') && !keep)) { const g = fresh(opts.globals); st.a = g.a; st.d = g.d; }
      else if (ins.kind === 'jump' || ins.kind === 'ijump') st.d = fresh().d;
      o += ins.len;
    }
  };
  TC.listing = function (buf, from, to, base, opts) {
    const out = [];
    TC.walk(buf, from, to, base, opts, (o, ins, ref, st) => {
      const l = { addr: o + (base || 0), len: ins.len, raw: ins.len === 4 ? w32(buf, o) : h16(buf, o), mn: ins.mn, ops: ins.ops, text: ins.mn + (ins.ops ? ' ' + ins.ops : ''),
        ea: ref ? ref.ea : null, via: ref ? ref.via || null : null, target: ins.target, kind: ins.kind, call: ins.kind === 'call' };
      // arguments of a call (TriCore EABI: addresses in a4..a7, data in d4..d7)
      if (ins.kind === 'call' || ins.kind === 'icall') l.args = { a4: st.a[4], a5: st.a[5], a6: st.a[6], a7: st.a[7], d4: st.d[4], d5: st.d[5], d6: st.d[6], d7: st.d[7] };
      out.push(l);
    });
    return out;
  };

  // every place in [from, to) that builds a constant address and reads, writes or takes it.
  // Linear sweep; register values are forgotten at jumps and returns, call-clobbered ones at calls.
  TC.refs = function (buf, opts) {
    opts = opts || {};
    const base = opts.base || 0, from = opts.from || 0, to = Math.min(opts.to || buf.length, buf.length - 1);
    const lst = TC.listing(buf, from, to, base, opts), res = [];
    for (const l of lst) if (l.ea != null) res.push({ pc: l.addr, op: l.mn, ea: l.ea, via: l.via });
    return res;
  };

  // Does this file hold TriCore code? 32-bit calls (op 0x6D) whose targets land inside the file, many of them on
  // the same functions. Random data gives scattered targets.
  TC.isCode = function (buf) {
    let n = 0, inside = 0; const N = buf.length, seen = new Map();
    for (let o = 0; o + 4 <= N; o += 2) {
      if (buf[o] !== 0x6D) continue;
      const w = w32(buf, o), t = o + 2 * sx(((w >>> 16) & 0xffff) | (((w >>> 8) & 0xff) << 16), 24);
      n++;
      if (t >= 0 && t < N) { inside++; seen.set(t, (seen.get(t) || 0) + 1); }
    }
    let shared = 0; seen.forEach((c) => { if (c >= 3) shared += c; });
    return { calls: n, inside, shared, code: n >= 300 && inside > n * 0.5 && shared > inside * 0.3 };
  };

  // ---- maps found from the code: calls of lookup routines with the map in the argument registers.
  // Bosch:   a4 = the map itself, starting with its counts (1D: [n][X][values], 2D: [nx][ny][X][Y][values]).
  // Siemens: a4 = the values, a5 = the X axis and a6 = the Y axis, each axis as [n][points].
  // A routine counts as a lookup when it is called at least 3 times and most calls fit one of the two forms.
  // opts: { base, globals, maxN }. Returns { maps, fns } with maps in file offsets (Z, X, Y), cb / xcb / ycb and the calling places.
  // shape checks on file offsets: a stand-alone axis [n][points], a map that starts with its counts
  function shapes(buf, MAXN) {
    const N = buf.length;
    const rd = (o, w) => (w === 1 ? buf[o] : buf[o] | (buf[o + 1] << 8));
    const even = (o, w) => (w === 2 && (o & 1) ? o + 1 : o);
    const rising = (o, n, w) => {
      if (o < 0 || o + n * w > N) return false;
      let k = 1; while (k < n && rd(o + w * k, w) > rd(o + w * (k - 1), w)) k++;
      if (k < Math.max(2, Math.ceil(n / 2))) return false;
      const last = rd(o + w * (k - 1), w); if (w === 2 && last === 0xffff) return false;
      for (let i = k; i < n; i++) if (rd(o + w * i, w) !== last) return false;
      return true;
    };
    const axisObj = (o) => {
      if (o < 0 || o + 3 > N) return null;
      const n16 = rd(o, 2), n8 = buf[o];
      if (!(o & 1) && n16 >= 2 && n16 <= MAXN && rising(o + 2, n16, 2)) return { n: n16, at: o + 2, cb: 2, end: o + 2 + 2 * n16 };
      if (n8 >= 2 && n8 <= MAXN && rising(o + 1, n8, 1)) return { n: n8, at: o + 1, cb: 1, end: o + 1 + n8 };
      if (n8 >= 2 && n8 <= MAXN && rising(even(o + 1, 2), n8, 2)) { const at = even(o + 1, 2); return { n: n8, at, cb: 2, end: at + 2 * n8 }; }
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
          const X = even(s0, wx); if (!rising(X, nx, wx)) continue;
          const Y = even(X + wx * nx, wy); if (!rising(Y, ny, wy)) continue;
          return { type: '2D', nx, ny, X, xcb: wx, Y, ycb: wy, Zraw: Y + wy * ny };
        }
      }
      const a = axisObj(o);
      if (a) return { type: '1D', nx: a.n, ny: 1, X: a.at, xcb: a.cb, Y: null, ycb: null, Zraw: a.end };
      return null;
    };
    return { rd, even, rising, axisObj, inlineAt };
  }
  TC.shapes = (buf, MAXN) => (ECUref() ? ECUref().shapes(buf, true, MAXN) : shapes(buf, MAXN));

  // A global base register the start-up code does not set in a way we can follow (Bosch MED17.1.6x: a9 points to a
  // table of pointers to the maps). The code loads pointers with ld.a aX, [reg]offset; the table is the place in the
  // file where most of these offsets hold pointers to something that looks like a map or an axis. opts: { base }.
  // Returns { at (memory address), hits, of } or null.
  TC.tableBase = function (buf, reg, opts) {
    opts = opts || {};
    const base = opts.base || 0, N = buf.length;
    const offs = new Map();
    for (let o = 0; o + 2 <= N;) { const i = TC.decode(buf, o, o + base), s = i.s; if (s && s.k === 'ld' && s.isA && s.base === reg && s.mode === 'base' && !(s.off & 3)) offs.set(s.off, (offs.get(s.off) || 0) + 1); o += i.len; }
    const O = [...offs.keys()];
    if (O.length < 20) return null;
    // good[q]: the aligned word at q is an even pointer into the file (calibration pointers: maps, axes, values)
    const nw = N >> 2, good = new Uint8Array(nw);
    for (let q = 0; q < nw; q++) { const v = w32(buf, 4 * q), p = TC.cached(v) - base; if (p >= 0 && p < N && !(v & 1) && v !== 0) good[q] = 1; }
    // anchor on the most used offset, then count over all offsets
    O.sort((a, b) => offs.get(b) - offs.get(a));
    const o0 = O[0], lo = Math.max(0, -Math.min(...O)), hi = N - 4 - Math.max(...O);
    // 1) places where nearly all offsets hold pointers into the file; 2) among them the one whose pointers rise with
    // the offset (the linker lays the objects out in the order of the table), all in the same 1 MB block
    const cand = [];
    let top = 0;
    for (let T = lo - (lo & 3); T <= hi; T += 4) {
      if (!good[(T + o0) >> 2]) continue;
      let n = 0; for (const off of O) n += good[(T + off) >> 2];
      if (n >= O.length * 0.6) { cand.push([T, n]); if (n > top) top = n; }
    }
    const So = O.slice().sort((a, b) => a - b);
    let best = null;
    for (const [T, n] of cand) {
      if (n < top * 0.9) continue;
      let up = 0, prev = -1; const blk = new Map();
      for (const off of So) {
        if (!good[(T + off) >> 2]) continue;
        const v = TC.cached(w32(buf, T + off));
        if (prev >= 0 && v > prev) up++;
        prev = v; const b = v >>> 20; blk.set(b, (blk.get(b) || 0) + 1);
      }
      let main = 0; blk.forEach((c) => { if (c > main) main = c; });
      const score = Math.min(up, main);
      if (!best || score > best.hits) best = { at: T + base, hits: score, of: O.length };
    }
    return best && best.hits >= Math.max(20, O.length * 0.6) ? best : null;
  };

  const ECUref = () => root.ECU || (typeof require !== 'undefined' ? require('./core.js') : null);
  TC.mapsFromCode = function (buf, opts) {
    opts = opts || {};
    const base = opts.base || 0, N = buf.length;
    const off = (a) => { if (a == null) return -1; const o = TC.cached(a) - base; return o >= 0 && o < N ? o : -1; };
    // one walk: the calls with a known address in a4, and every place the code points at in the data (all address
    // arguments and built addresses): the next one after an object marks where that object must end
    const calls = new Map(), starts = new Set();   // calls: target -> [{pc, a: [a4, a5, a6, a7]}]
    TC.walk(buf, 0, N, base, { globals: opts.globals }, (o, ins, ref, st) => {
      if (ref) { const x = off(ref.ea); if (x >= 0) starts.add(x); }
      if (ins.kind !== 'call' || ins.target == null) return;
      const a = [off(st.a[4]), off(st.a[5]), off(st.a[6]), off(st.a[7])]; if (a[0] < 0) return;
      const t = TC.cached(ins.target);
      if (!calls.has(t)) calls.set(t, []);
      calls.get(t).push({ pc: o + base, a });
      for (const x of a) if (x >= 0) starts.add(x);
    });
    return ECUref().mapsFromCalls(buf, calls, starts, { le: true, maxN: opts.maxN });
  };
  // Maps from the code for a file whose maps were partly found otherwise: runs only when the file holds TriCore code,
  // keeps the code maps that do not overlap a map already known. opts: { base } (else guessed).
  // Returns null (no TriCore code) or { maps, base, globals, fns, info }.
  TC.codeMaps = function (buf, existing, opts) {
    opts = opts || {};
    if (!TC.isCode(buf).code) return null;
    const base = opts.base != null ? opts.base : TC.guessBase(buf);
    const globals = TC.globals(buf, base);
    // base registers set at run time: look for the pointer table they point to (a9 first, it is the usual one)
    for (const reg of [9, 8, 1]) {
      const g = globals[reg], inFile = g != null && TC.cached(g) - base >= 0 && TC.cached(g) - base < buf.length;
      if (inFile) continue;
      const t = TC.tableBase(buf, reg, { base });
      if (!t) continue;
      // a table shifted by one entry looks just as good by its pointers; the right start is the one with which the
      // most lookup calls get a real map
      let best = null;
      for (const d of [0, -4, 4]) {
        const g = Object.assign({}, globals, { [reg]: t.at + d }), r = TC.mapsFromCode(buf, { base, globals: g });
        if (!best || r.maps.length > best.r.maps.length) best = { at: t.at + d, r };
      }
      globals[reg] = best.at;
    }
    const r = TC.mapsFromCode(buf, { base, globals });
    const added = ECUref().addCodeMaps(existing, r.maps, true);
    return { maps: added, base, globals, fns: r.fns, starts: r.starts, info: added.length ? { kind: 'Maps from the code (lookup calls)', from: added[0].Z, to: added[added.length - 1].Z, count: added.length, le: true } : null };
  };
  // base address of a TriCore read without addresses (BIN): the start that puts most built addresses inside the file
  TC.guessBase = function (buf) {
    let best = 0x80000000, bn = -1;
    for (const b of [0x80000000, 0xA0000000]) {
      let n = 0; const g = TC.globals(buf, b);
      TC.walk(buf, 0, Math.min(buf.length, 1 << 20), b, { globals: g }, (o, ins, ref) => { if (ref) { const x = TC.cached(ref.ea) - TC.cached(b); if (x >= 0 && x < buf.length) n++; } });
      if (n > bn) { bn = n; best = b; }
    }
    return best;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = TC;
  else root.TC = TC;
})(typeof self !== 'undefined' ? self : this);
