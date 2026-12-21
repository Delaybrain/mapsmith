// Self-test for core.js.  Run:  node docs/explorer/test/check.js [file.bin descriptors.json]
//  - without arguments: synthetic tests (inline detector, copies, scaling)
//  - with a Delphi file and the output of tools/descriptors.py: the browser parser must find
//    exactly the same maps, axes and values as the Python tool.
'use strict';
const fs = require('fs');
const path = require('path');
const ECU = require(path.join(__dirname, '..', 'core.js'));

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) fails++; };

// deterministic noise
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

function putWords(buf, o, words, le) { words.forEach((w, i) => ECU.write16(buf, o + 2 * i, w, le)); return o + 2 * words.length; }
const ramp = (a, step, n) => Array.from({ length: n }, (_, i) => a + i * step);
const smooth = (nx, ny) => { const z = []; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) z.push(1000 + 40 * i + 25 * j); return z; };

console.log('Inline detector, synthetic file');
for (const le of [true, false]) {
  const buf = new Uint8Array(65536);
  for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(rnd() * 256);
  const planted = [];
  let o = 0x1000;
  // layout A
  planted.push({ Z: 0x1000 + 2 + 16 + 2 + 12, nx: 8, ny: 6 });
  o = putWords(buf, o, [8, ...ramp(800, 500, 8), 6, ...ramp(0, 100, 6), ...smooth(8, 6)], le);
  // layout B
  o = 0x3000;
  planted.push({ Z: 0x3000 + 4 + 20 + 16, nx: 10, ny: 8 });
  putWords(buf, o, [10, 8, ...ramp(1000, 250, 10), ...ramp(10, 10, 8), ...smooth(10, 8)], le);
  // 1D
  o = 0x5000;
  planted.push({ Z: 0x5000 + 2 + 12, nx: 6, ny: 1 });
  putWords(buf, o, [6, ...ramp(0, 1000, 6), 100, 180, 250, 300, 330, 340], le);
  const { maps } = ECU.detectInline(buf, { le });
  for (const p of planted) ok(maps.some((m) => m.Z === p.Z && m.nx === p.nx && m.ny === p.ny), (le ? 'LE' : 'BE') + ' finds planted ' + p.nx + 'x' + p.ny + ' at ' + ECU.hex(p.Z));
  const extra = maps.filter((m) => !planted.some((p) => p.Z === m.Z));
  ok(extra.length <= 3, (le ? 'LE' : 'BE') + ' false candidates in 64 KB of noise: ' + extra.length + ' (max 3)');
}

console.log('Scaling');
ok(ECU.toRaw(270, 12.8) === 3456, '270 Nm -> raw 3456');
ok(ECU.scaled(3456, 12.8) === 270, 'raw 3456 -> 270 Nm');
ok(ECU.toRaw(-5, 1, 0, false) === 0 && ECU.toRaw(70000, 1) === 65535, 'raw values are clamped');

console.log('Checksums');
{
  // 64 bytes: words 0..13 summed, stored at 0x38, copy at an unaligned address 0x3E
  const b = new Uint8Array(68);
  for (let i = 0; i < 56; i++) b[i] = (i * 37 + 11) & 255;
  b.set([0xff, 0xff, 0xff, 0xff], 0x10);                       // carries must wrap at 32 bits
  const list = [{ type: 'sum32be', name: 'test', from: '0x0', to: '0x34', at: '0x38', copies: ['0x3E'] }];
  let want = 0; for (let a = 0; a <= 0x34; a += 4) want = (want + ((b[a] << 24 | b[a + 1] << 16 | b[a + 2] << 8 | b[a + 3]) >>> 0)) >>> 0;
  ok(ECU.sum32be(b, 0, 0x34) === want, 'sum32be adds big-endian words, end word included, modulo 2^32');
  ok(!ECU.checksumState(b, list)[0].ok, 'wrong stored value is reported');
  const r = ECU.fixChecksums(b, list)[0];
  const at = (a) => (b[a] << 24 | b[a + 1] << 16 | b[a + 2] << 8 | b[a + 3]) >>> 0;
  ok(r.fixed && at(0x38) === want && at(0x3E) === want, 'value and unaligned copy written');
  ok(ECU.checksumState(b, list)[0].ok && !ECU.fixChecksums(b, list)[0].fixed, 'after fixing it fits and a second run changes nothing');
  ok(ECU.checksumState(b, [{ type: 'sum32be', from: '0x0', to: '0x40', at: '0x44' }])[0].error, 'ranges outside the file are refused');
  b[0] ^= 1; const before = b.slice(0x38, 0x3c).join();
  const co = ECU.fixChecksums(b, [Object.assign({ checkOnly: 1 }, list[0])])[0];
  ok(!co.ok && !co.fixed && b.slice(0x38, 0x3c).join() === before, 'checkOnly entries are reported but never written');
}

console.log('Logs');
{
  const C = ECU.parseCsv('Time;RPM;Boost\n s;rpm;kPa\n0,0;800;101,3\n0,1;850;102,0\n0,2;900;103,5\n');
  ok(C.n === 3 && C.chans.length === 2 && C.chans[0].name === 'RPM' && C.chans[0].unit === 'rpm' && C.chans[1].vals[2] === 103.5, 'CSV with unit row and decimal commas');
  const V = ECU.parseCsv('x,Group A:,1\n,TIME,Engine Speed,Coolant\n,Stamp,RPM,C\n,0.10,820,85\n,0.30,840,85\n');
  ok(V.n === 2 && V.chans[0].name === 'Engine Speed' && V.chans[0].unit === 'RPM' && Math.abs(V.t[1] - 0.2) < 1e-9, 'VCDS-style CSV with group and unit rows');
  ok(ECU.axisPos([1000, 2000, 3000], 2500) === 1.5 && ECU.axisPos([1000, 2000], 500) === 0 && ECU.axisPos([1000, 2000], 9000) === 1, 'position on an axis, clamped');
  ok(ECU.interpAt([0, 10, 20, 30], 2, 2, 0.5, 0.5) === 15, 'bilinear interpolation');
}

console.log('Definitions (XDF, A2L) with 8, 16, 32-bit and float values');
{
  const buf = new Uint8Array(4096), dv = new DataView(buf.buffer);
  [500, 1000, 2000, 3000].forEach((v, i) => dv.setUint16(0x100 + 2 * i, v, false));          // X axis 16-bit BE
  [1.5, 2.25, -3.75, 100.125].forEach((v, i) => dv.setFloat32(0x200 + 4 * i, v, false));    // float curve
  [70000, 80000, 90000, 100000].forEach((v, i) => dv.setUint32(0x300 + 4 * i, v, false));  // 32-bit curve
  const xdf = '<XDFFORMAT version="1.60"><XDFHEADER><BASEOFFSET offset="0" subtract="0" /><DEFAULTS lsbfirst="0" /></XDFHEADER>' +
    '<XDFTABLE uniqueid="0x1"><title>Float curve</title><XDFAXIS id="x" uniqueid="0x0"><EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x100" mmedelementsizebits="16" mmedrowcount="1" mmedcolcount="4" /><indexcount>4</indexcount><MATH equation="X"><VAR id="X" /></MATH></XDFAXIS>' +
    '<XDFAXIS id="y" uniqueid="0x0"><indexcount>1</indexcount><LABEL index="0" value="0" /></XDFAXIS>' +
    '<XDFAXIS id="z"><EMBEDDEDDATA mmedtypeflags="0x10000" mmedaddress="0x200" mmedelementsizebits="32" mmedrowcount="1" mmedcolcount="4" /><MATH equation="X*2"><VAR id="X" /></MATH></XDFAXIS></XDFTABLE>' +
    '<XDFTABLE uniqueid="0x2"><title>Long curve</title><XDFAXIS id="x" uniqueid="0x0"><indexcount>4</indexcount><LABEL index="0" value="1" /><LABEL index="1" value="2" /><LABEL index="2" value="3" /><LABEL index="3" value="4" /></XDFAXIS>' +
    '<XDFAXIS id="z"><EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x300" mmedelementsizebits="32" mmedrowcount="1" mmedcolcount="4" /><MATH equation="X/10"><VAR id="X" /></MATH></XDFAXIS></XDFTABLE></XDFFORMAT>';
  const r = ECU.parseXdf(xdf);
  const f = r.maps.find((m) => m.lab.n === 'Float curve'), l = r.maps.find((m) => m.lab.n === 'Long curve');
  ok(f && f.fl && JSON.stringify(ECU.values(buf, f, false, false)) === JSON.stringify([1.5, 2.25, -3.75, 100.125]) && f.lab.s === 0.5, 'XDF float32 table with equation X*2');
  ok(l && JSON.stringify(ECU.values(buf, l, false, false)) === '[70000,80000,90000,100000]' && JSON.stringify(ECU.axisValues(buf, l, 'x', false)) === '[1,2,3,4]', 'XDF 32-bit table with label axis');
  const a2l = '/begin MOD_COMMON "" BYTE_ORDER MSB_FIRST /end MOD_COMMON /begin RECORD_LAYOUT RF FNC_VALUES 1 FLOAT32_IEEE ROW_DIR DIRECT /end RECORD_LAYOUT ' +
    '/begin AXIS_PTS AXP "" 0x80000100 NO_INPUT RA 0 NO_COMPU_METHOD 4 0 4000 /end AXIS_PTS /begin RECORD_LAYOUT RA AXIS_PTS_X 1 UWORD INDEX_INCR DIRECT /end RECORD_LAYOUT ' +
    '/begin CHARACTERISTIC FC "float curve" CURVE 0x80000200 RF 0 NO_COMPU_METHOD -10 200 /begin AXIS_DESCR COM_AXIS NO_INPUT NO_COMPU_METHOD 4 0 4000 AXIS_PTS_REF AXP /end AXIS_DESCR /end CHARACTERISTIC';
  const a = ECU.parseA2l(a2l, buf);
  const c = a.maps[0];
  ok(c && c.fl && JSON.stringify(ECU.values(buf, c, false, a.le)) === JSON.stringify([1.5, 2.25, -3.75, 100.125]) && JSON.stringify(ECU.axisValues(buf, c, 'x', a.le)) === '[500,1000,2000,3000]', 'A2L FLOAT32 curve with shared axis');
  const w = new Uint8Array(8); ECU.writeAt(w, 0, 4, 12.5, true, true); ok(ECU.readAt(w, 0, 4, false, true, true) === 12.5, 'float write and read back');
}

console.log('Copy search');
{
  const buf = new Uint8Array(4096);
  const m = { idx: 0, nx: 6, ny: 4, Z: 0x100, X: 0x80, Y: 0x90 };
  const z = smooth(6, 4);
  putWords(buf, m.Z, z);
  putWords(buf, 0x800, z);                       // whole copy
  putWords(buf, 0xA00 + 12, z.slice(6, 18));     // rows 1-2 as a block
  const { copies } = ECU.findCopies(buf, m, [m], []);
  ok(copies.some((c) => c.at === 0x800 && c.from === 0 && c.to === 23 && c.mirror), 'whole copy found and suggested');
  ok(copies.some((c) => c.at === 0xA0C && c.from === 6 && c.to === 17 && c.mirror), 'row block 1-2 found and suggested');
}

// ---- PowerPC helpers: address building, small-data base (r2), branch targets
{
  const PPC = require(path.join(__dirname, '..', 'ppc.js'));
  const code = [
    0x3C400006, 0x3842FD64,             // 0x00 lis r2,0x6 ; addi r2,r2,-668  -> r2 = 0x5FD64
    0x3C600006, 0x38638830,             // 0x08 lis r3,0x6 ; addi r3,r3,-30672 -> 0x58830
    0xA8830000,                         // 0x10 lha r4,0(r3)
    0x3862FFFC,                         // 0x14 addi r3,r2,-4 -> 0x5FD60 via r2
    0x4BFFFFE9,                         // 0x18 bl 0x0
    0x3C400001,                         // 0x1C lis r2,0x1 (not followed by addi r2: no base)
  ];
  const buf = Buffer.alloc(code.length * 4);
  code.forEach((w, i) => buf.writeUInt32BE(w >>> 0, 4 * i));
  const sda = PPC.sdaBases(buf);
  ok(sda.length === 1 && sda[0].reg === 2 && sda[0].val === 0x5FD64, 'r2 base found from lis + addi');
  const L = PPC.listing(buf, 0, buf.length, 0, { sda });
  ok(L[3].ea === 0x58830 && !L[3].via, 'lis + addi builds the address');
  ok(L[1].ea === 0x5FD64 && !L[1].via, 'the r2 set-up itself is not read through r2');
  ok(L[5].ea === 0x5FD60 && L[5].via === 'r2', 'r2-relative addi gets its address');
  ok(L[6].target === 0 && L[6].call, 'bl target and call flag');
  const refs = PPC.refs(buf, { sda });
  ok(refs.some((r) => r.pc === 0x14 && r.ea === 0x5FD60 && r.via === 'r2') && refs.some((r) => r.pc === 0xC && r.ea === 0x58830), 'reference search finds both kinds');
}

if (process.argv[2]) {
  const bin = process.argv[2], ref = process.argv[3];
  console.log('Delphi directory vs Python reference: ' + path.basename(bin));
  const buf = new Uint8Array(fs.readFileSync(bin));
  const { maps, info } = ECU.detectDelphi(buf, {});
  ok(!!info, 'directory found: ' + (info ? info.count + ' maps from ' + ECU.hex(info.from) : 'none'));
  if (ref) {
    const desc = JSON.parse(fs.readFileSync(ref, 'utf8'));
    ok(maps.length === desc.length, 'same number of maps as Python: ' + maps.length + ' / ' + desc.length);
    let bad = 0;
    desc.forEach((d, i) => {
      const m = maps[i];
      const same = m && m.desc === d.desc && m.nx === d.nx && m.ny === d.ny && m.Z === d.Z &&
        JSON.stringify(ECU.values(buf, m, false)) === JSON.stringify(d.z) &&
        JSON.stringify(ECU.axisValues(buf, m, 'x').map((v) => v & 0xffff)) === JSON.stringify(d.xv);
      if (!same) bad++;
    });
    ok(bad === 0, 'addresses, sizes, X axes and values identical (' + bad + ' differences)');
  }
  const avoid = maps.map((m) => [m.Z, 2 * m.nx * m.ny]);
  const inl = ECU.detectInline(buf, { avoid });
  console.log('  info inline candidates outside the directory maps: ' + inl.maps.length + ' (this ECU has none, so these are false)');
}

// map lookups: three calls pass a directory entry (r2-relative) in r3 and RAM inputs (r13-relative) in r4 / r5
{
  const PPC = require(path.join(__dirname, '..', 'ppc.js'));
  const code = [], put = (w) => code.push(w >>> 0);
  const addi = (rt, ra, d) => (14 << 26) | (rt << 21) | (ra << 16) | (d & 0xffff), lha = (rt, ra, d) => (42 << 26) | (rt << 21) | (ra << 16) | (d & 0xffff);
  for (let i = 0; i < 64; i++) put(0x60000000);                          // nop, the lookup function sits at 0x100 (word 64)
  put(0x4e800020);                                                       // blr
  [[0x10, 0x20, 0x22], [0x20, 0x20, 0x24], [0x30, 0x26, 0x22]].forEach(([e, x, y]) => {
    put(0x60000000); put(addi(3, 2, e)); put(lha(4, 13, x)); put(lha(5, 13, y));
    const pc = code.length * 4; put((18 << 26) | ((0x100 - pc) & 0x3fffffc) | 1);
  });
  const buf = new Uint8Array(code.length * 4); code.forEach((w, i) => { buf[4 * i] = w >>> 24; buf[4 * i + 1] = (w >>> 16) & 255; buf[4 * i + 2] = (w >>> 8) & 255; buf[4 * i + 3] = w & 255; });
  const sda = [{ pc: 0, reg: 2, val: 0x5000 }, { pc: 0, reg: 13, val: 0x400000 }];
  const r = PPC.lookupCalls(buf, { base: 0, sda, isEntry: (a) => a === 0x5010 || a === 0x5020 || a === 0x5030 });
  ok(r.fns.length === 1 && r.fns[0].fn === 0x100 && r.calls.length === 3, 'lookup function found from its calls');
  ok(r.calls[0].entry === 0x5010 && r.calls[0].x.k === 'ram' && r.calls[0].x.a === 0x400020 && r.calls[2].y.a === 0x400022, 'entry and RAM inputs of each call');
}

// signed axes and values (Ford Delphi loads everything with lha / cmpw)
{
  const w16 = (arr) => { const b = new Uint8Array(arr.length * 2); arr.forEach((v, i) => { const u = v & 0xffff; b[2 * i] = u >> 8; b[2 * i + 1] = u & 0xff; }); return b; };
  ok(ECU.axisKind(ECU.reader(w16([-200, -70, -30, -10, 10, 20]), false), 0, 6) === 's', 'axis -200 … 20 is read signed, not 65336 … with filler');
  ok(ECU.axisKind(ECU.reader(w16([800, 1000, 1500, 2000, 65535, 65535]), false), 0, 6) === 'u', 'rising axis with 0xFFFF filler stays unsigned');
  ok(ECU.looksSigned([65496, 0, 0, 0, 127, 127]) && ECU.looksSigned([65000, 65400]), 'values just below 65536 look signed');
  ok(!ECU.looksSigned([0, 100, 65535]) && !ECU.looksSigned([1000, 40000, 65000]), '65535 alone or a middle value keeps a map unsigned');
  ok(ECU.writeMax({ src: 'delphi' }, 2) === 32767 && ECU.writeMax({ src: 'inline' }, 2) === null && ECU.writeMax({ src: 'delphi' }, 4) === null, 'Delphi 16-bit cells are capped at raw 32767 when written');
}

// flash images as text: Intel HEX and Motorola S-record (self-made data)
{
  const enc = (t) => new Uint8Array(Array.from(t, (c) => c.charCodeAt(0)));
  // Intel HEX: 4 bytes at 0x80000010 (extended linear address 0x8000), then 2 bytes at 0x80000100
  const line = (bs) => ':' + bs.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('') + ((0x100 - (bs.reduce((s, b) => s + b, 0) & 0xff)) & 0xff).toString(16).toUpperCase().padStart(2, '0');
  const hexText = [line([2, 0, 0, 4, 0x80, 0x00]), line([4, 0, 0x10, 0, 0x11, 0x22, 0x33, 0x44]), line([2, 0x01, 0x00, 0, 0xAB, 0xCD]), ':00000001FF', ''].join('\r\n');
  const img = ECU.parseImage(enc(hexText));
  ok(img && img.fmt === 'ihex' && img.base === 0x80000000 && img.buf.length === 0x102 && img.buf[0x10] === 0x11 && img.buf[0x13] === 0x44 && img.buf[0x101] === 0xCD && img.buf[0x20] === 0xff && img.bad === 0, 'Intel HEX: extended address, gap filled with 0xFF');
  ok(JSON.stringify(img.segs) === JSON.stringify([[0x80000010, 4], [0x80000100, 2]]), 'Intel HEX: address blocks kept');
  const back = ECU.parseImage(ECU.writeImage(img, img.buf));
  ok(back.base === img.base && back.buf.every((v, i) => v === img.buf[i]) && JSON.stringify(back.segs) === JSON.stringify(img.segs), 'Intel HEX written back reads the same');
  const sr = ECU.parseImage(ECU.writeImage(img, img.buf, 'srec'));
  ok(sr.fmt === 'srec' && sr.base === img.base && sr.buf.every((v, i) => v === img.buf[i]), 'the same image as S-record (S3) reads the same');
  // S-record with S1 (16-bit addresses) and a header
  const s1 = (a, bs) => { const all = [bs.length + 3, a >> 8, a & 0xff].concat(bs); return 'S1' + all.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('') + (0xff - (all.reduce((s, b) => s + b, 0) & 0xff)).toString(16).toUpperCase().padStart(2, '0'); };
  const srec = ECU.parseImage(enc(['S00600004844521B', s1(0x2000, [1, 2, 3, 4]), s1(0x2004, [5, 6]), 'S9030000FC', ''].join('\n')));
  ok(srec && srec.fmt === 'srec' && srec.base === 0 && srec.buf[0x2000] === 1 && srec.buf[0x2005] === 6 && srec.segs.length === 1 && srec.head === 'HDR', 'S-record S1 with header, contiguous lines become one block');
  const broken = ECU.parseImage(enc(hexText.replace(line([2, 0x01, 0x00, 0, 0xAB, 0xCD]), line([2, 0x01, 0x00, 0, 0xAB, 0xCD]).slice(0, -2) + '00')));
  ok(broken.bad === 1, 'a line with a wrong checksum is counted');
  ok(ECU.parseImage(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3])) === null && ECU.parseImage(enc('Scope of this text\n')) === null, 'binaries and plain text are no image');
  const placed = ECU.imageAt(img, 0x80000000, 0x200);
  ok(placed.length === 0x200 && placed[0x10] === 0x11 && placed[0x150] === 0xff, 'image placed at the addresses of another file');
  // A2L with BYTE_ORDER MSB_LAST (= little-endian, as in TriCore A2L files)
  const le = new Uint8Array(64); le[0] = 0x34; le[1] = 0x12;
  const a2l = '/begin MOD_COMMON "" BYTE_ORDER MSB_LAST /end MOD_COMMON /begin RECORD_LAYOUT RW FNC_VALUES 1 UWORD ROW_DIR DIRECT /end RECORD_LAYOUT ' +
    '/begin CHARACTERISTIC V "value" VALUE 0x80000000 RW 0 NO_COMPU_METHOD 0 65535 /end CHARACTERISTIC';
  const r = ECU.parseA2l(a2l, le, { base: 0x80000000 });
  ok(r.le === true && ECU.values(le, r.maps[0], false, r.le)[0] === 0x1234, 'A2L BYTE_ORDER MSB_LAST is read little-endian');
}

// label packs on foreign files: only maps of the pack's kind, and never on a handful of shape hits
{
  const buf = new Uint8Array(256), put = (o, a) => a.forEach((v, i) => { buf[o + 2 * i] = v >> 8; buf[o + 2 * i + 1] = v & 255; });
  put(0x10, [100, 200, 300, 400]); put(0x20, [1, 2, 3, 4]);
  const m = { id: 'i1', idx: 0, src: 'inline', type: '1D', nx: 4, ny: 1, X: 0x10, Y: null, Z: 0x20, desc: 0x0E };
  const pack = { src: 'delphi', labels: { '0x999': { n: 'Some map', nx: 4, ny: 1, x: [100, 200, 300, 400] } } };
  ok(ECU.applyPack(buf, [m], pack, false, false, 0.6).matched.size === 0, 'a Delphi pack does not name Bosch-style maps');
  delete pack.src;
  ok(ECU.applyPack(buf, [m], pack, false, false, 0.6).matched.size === 0, 'one map alike by shape is not enough to take a name');
}

// a table found by pattern over two group maps is split where the code says the second one starts
{
  const buf = new Uint8Array(256);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { buf[0x40 + j * 4 + i] = 10 + 3 * i + 5 * j; buf[0x50 + j * 4 + i] = 90 - 4 * i - 2 * j; }
  const block = { src: 'block', type: '2D', nx: 8, ny: 4, Z: 0x40, start: 0x40, end: 0x60, cb: 1, id: 'b40' };
  const out = ECU.splitBlocks(buf, [block], [0x40, 0x50, 0x60], false);
  ok(out.length === 2 && out[0].Z === 0x40 && out[1].Z === 0x50 && out[0].nx * out[0].ny === 16 && out[1].nx * out[1].ny === 16, 'a block over two maps is split at the code-referenced start');
  ok(ECU.splitBlocks(buf, [block], [], false)[0] === block, 'without starts from the code a block stays as it is');
}

// TriCore: decoding, built addresses and maps found from lookup calls (self-made code)
{
  const TC = require(path.join(__dirname, '..', 'tricore.js'));
  const buf = new Uint8Array(0x200), w32 = (o, w) => { buf[o] = w & 255; buf[o + 1] = (w >>> 8) & 255; buf[o + 2] = (w >>> 16) & 255; buf[o + 3] = (w >>> 24) & 255; };
  const h16 = (o, v) => { buf[o] = v & 255; buf[o + 1] = v >>> 8; };
  // three calls of a lookup at 0x80: movh.a a4, 0x8000 / lea a4, [a4]0x100 / call 0x80
  for (let k = 0; k < 3; k++) {
    const p = k * 12; w32(p, 0x48000091); w32(p + 4, 0x400044D9);
    const d = ((0x80 - (p + 8)) / 2) & 0xffffff; w32(p + 8, 0x6D | ((d >>> 16) & 0xff) << 8 | (d & 0xffff) << 16);
  }
  h16(0x80, 0x9000);                                   // ret
  h16(0x100, 4); [10, 20, 30, 40].forEach((v, i) => h16(0x102 + 2 * i, v)); [100, 200, 300, 400].forEach((v, i) => h16(0x10A + 2 * i, v));   // curve [n][X][values]
  const base = 0x80000000;
  const i0 = TC.decode(buf, 0, base), i1 = TC.decode(buf, 4, base + 4), i2 = TC.decode(buf, 8, base + 8), r = TC.decode(buf, 0x80, base + 0x80);
  ok(i0.mn === 'movh.a' && i0.ops === 'a4, 0x8000' && i1.mn === 'lea' && i1.ops === 'a4, [a4]256', 'TriCore movh.a and lea decoded');
  ok(i2.kind === 'call' && i2.target === base + 0x80 && r.kind === 'ret' && r.len === 2, 'TriCore call target and 16-bit ret');
  const L = TC.listing(buf, 0, 12, base, {});
  ok(L[1].ea === base + 0x100 && L[2].args && L[2].args.a4 === base + 0x100, 'built address and call argument a4 followed');
  const mf = TC.mapsFromCode(buf, { base });
  const m = mf.maps[0];
  ok(mf.fns.length === 1 && m && m.type === '1D' && m.nx === 4 && m.X === 0x102 && m.Z === 0x10A && m.cb === 2 && m.pcs.length === 3, 'curve found from three lookup calls');
  ok(TC.cached(0xA0001234) === 0x80001234 && TC.cached(0x80001234) === 0x80001234, 'non-cached segment maps onto the cached one');
  ok(!TC.isCode(new Uint8Array(4096)).code, 'empty data is not taken for code');
}

// an A2L of a related software version, moved onto a file where everything lies 6 bytes later
{
  const buf = new Uint8Array(4096).fill(0xff), w = (o, v) => { buf[o] = v >> 8; buf[o + 1] = v & 255; };
  let a2l = '/begin PROJECT P "" /begin MODULE M ""\n/begin MOD_COMMON "" BYTE_ORDER MSB_FIRST /end MOD_COMMON\n' +
    '/begin RECORD_LAYOUT CUR NO_AXIS_PTS_X 1 UWORD AXIS_PTS_X 2 UWORD INDEX_INCR DIRECT FNC_VALUES 3 UWORD COLUMN_DIR DIRECT /end RECORD_LAYOUT\n' +
    '/begin COMPU_METHOD ID "" IDENTICAL "%6.0" "" /end COMPU_METHOD\n';
  const names = [];
  for (let k = 0; k < 12; k++) {
    const n = 4 + (k % 5), at = 0x100 + k * 40, o = at + 6;      // in the definition at `at`, in the file 6 bytes later
    w(o, n); for (let i = 0; i < n; i++) { w(o + 2 + 2 * i, 100 * (i + 1) + k); w(o + 2 + 2 * n + 2 * i, 7 * i + k); }
    names.push('Curve_' + k);
    a2l += '/begin CHARACTERISTIC Curve_' + k + ' "test curve" CURVE 0x' + at.toString(16) + ' CUR 0 ID 0 65535\n' +
      '/begin AXIS_DESCR STD_AXIS NO_INPUT_QUANTITY ID 8 0 65535 /end AXIS_DESCR /end CHARACTERISTIC\n';
  }
  a2l += '/end MODULE /end PROJECT\n';
  const asIs = ECU.parseA2l(a2l, buf, { base: 0 }), moved = ECU.a2lOnto(a2l, buf, { base: 0, detected: [] });
  ok(ECU.a2lFit(buf, asIs.maps) < 0.2, 'the definition does not fit as it is');
  ok(moved.moved && moved.maps.length === 12 && moved.maps.every((m) => m.d === 6 && m.Z === 0x100 + names.indexOf(m.lab.n) * 40 + 6 + 2 + 2 * m.nx),
    'moved onto the file: all 12 curves 6 bytes later, with their names');
}

// object shapes the code passes to lookup routines (Siemens): 16-bit count + 8-bit points, 16-bit count + float32
// points, signed points
{
  const b = new Uint8Array(64), dv = new DataView(b.buffer);
  b.set([6, 0, 0, 1, 2, 3, 4, 5]);
  dv.setUint16(16, 5, true); [-17, -3, -2, 0.5, 4].forEach((v, i) => dv.setFloat32(18 + 4 * i, v, true));
  dv.setUint16(40, 4, true); [-400, -100, 200, 600].forEach((v, i) => dv.setInt16(42 + 2 * i, v, true));
  const sh = ECU.shapes(b, true, 64), a = sh.axisObj(0), f = sh.axisObj(16), g = sh.axisObj(40);
  ok(a && a.n === 6 && a.cb === 1 && a.at === 2, '16-bit count with 8-bit points');
  ok(f && f.n === 5 && f.cb === 4 && f.fl && f.at === 18, '16-bit count with float32 points');
  ok(g && g.n === 4 && g.cb === 2 && g.sg === 's', 'axis that rises only when read signed');
}

// PowerPC VLE (MG1): lengths, address building, a call with the counts as numbers
{
  const VLE = require(path.join(__dirname, '..', 'vle.js'));
  // se_li r5,6 | se_li r6,6 | e_lis r7,0x969 | e_add16i r7,r7,-31372 | e_bl +8 | se_blr
  const code = new Uint8Array([0x48, 0x65, 0x48, 0x66, 0x70, 0xe1, 0xe1, 0x69, 0x1c, 0xe7, 0x85, 0x74, 0x78, 0x00, 0x00, 0x09, 0x00, 0x04]);
  const L = VLE.listing(code, 0, code.length, 0x9000000, {});
  ok(L.map((l) => l.len).join() === '2,2,4,4,4,2' && L[4].mn === 'e_bl' && L[4].target === 0x9000014 && L[5].kind === 'ret', 'VLE: lengths, e_bl target, se_blr');
  ok(L[2].mn === 'e_lis' && L[3].ea === 0x9688574, 'VLE: e_lis + e_add16i build an address');
  const w = VLE.walk(code, { base: 0x9000000, sda: {} });
  ok(w.calls.length === 1 && w.calls[0].r[2] === 6 && w.calls[0].r[3] === 6 && w.calls[0].r[4] === 0x9688574, 'VLE: r5 / r6 counts and r7 address known at the call');
}

// C167 (ME7): instruction lengths, a listing with a far call, the register walk to the call
{
  const C167 = require(path.join(__dirname, '..', 'c167.js'));
  const code = new Uint8Array([0xe6, 0xfc, 0x0c, 0x11, 0xe6, 0xfd, 0x07, 0x02, 0xda, 0x82, 0x74, 0x62, 0xf2, 0xf4, 0x52, 0x09, 0xdb, 0x00]);
  const L = C167.listing(code, 0, code.length, 0x800000, { dpps: [0x204, 0x205, 0xe0, 3] });
  ok(L.map((l) => l.len).join() === '4,4,4,4,2' && L[2].mn === 'calls' && L[2].target === 0x826274 && L[4].kind === 'ret', 'C167: lengths, calls target, rets');
  ok(L[0].text === 'mov r12, #0x110C' && L[3].ea === 0x810952, 'C167: mov immediate, data address through DPP0');
  const cl = C167.calls(code, { base: 0x800000 }).calls;
  ok(cl.length === 1 && cl[0].r[0] === 0x110c && cl[0].r[1] === 0x207, 'C167: R12 / R13 known at the call');
}

// fault codes: text and the emission rule (shown and restored, never switched off)
ok(ECU.dtcText(0x0404) === 'P0404' && ECU.dtcText(0xC105) === 'U0105' && ECU.dtcText(0x9864) === 'B1864' && ECU.dtcText(0) === '', 'fault code text P/C/B/U');
ok(ECU.dtcEmission(0x0404) && ECU.dtcEmission(0x1000) && ECU.dtcEmission(0x2002) && ECU.dtcEmission(0x0420), 'EGR, readiness, particulate filter and catalyst codes count as emission-related');
ok(!ECU.dtcEmission(0x0335) && !ECU.dtcEmission(0x0190) && !ECU.dtcEmission(0xC105) && !ECU.dtcEmission(0), 'sensor, rail and network codes do not');

{
  // fault code list found by pattern: a made-up list of 200 entries among random calibration words
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const buf = new Uint8Array(0x8000); for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(rnd() * 256);
  const pool = [0x0100, 0x0101, 0x0102, 0x0105, 0x0110, 0x0115, 0x0190, 0x0191, 0x0201, 0x0202, 0x0234, 0x0263, 0x0335, 0x0340, 0x0380, 0x0401, 0x0402, 0x0480, 0x0500, 0x0560, 0x0562, 0x0600, 0x0606, 0x0627, 0x0642, 0x0650, 0x0685,
    0x1193, 0x1211, 0x1288, 0x1576, 0x1609, 0x2015, 0x2279, 0x2146, 0xc001, 0xc100, 0xc121, 0xc155, 0xc415, 0xd017, 0x0087, 0x0088, 0x0089, 0x0093, 0x0237, 0x0238, 0x0299, 0x0045, 0x0046];
  const at = 0x3000, L = [];
  for (let k = 0; k < 200; k++) { const w = k % 9 === 4 ? 0 : k && rnd() < 0.4 ? L[k - 1] || pool[0] : pool[Math.floor(rnd() * pool.length)]; L.push(w); buf[at + 2 * k] = w & 255; buf[at + 2 * k + 1] = w >> 8; }
  const F = ECU.findDtcLists(buf, true);
  ok(F.length >= 1 && Math.abs(F[0].at - at) <= 8 && Math.abs(F[0].n - 200) <= 8, 'fault code list found by pattern (' + (F[0] ? ECU.hex(F[0].at) + ' n' + F[0].n : 'none') + ')');
  ok(ECU.findDtcLists(buf.slice(0, 0x2000), true).length === 0, 'no fault code list in random data');
}

{
  // a 1-byte boost value above 255 starts again at 0; the straight dip FORScan draws is put back
  const v = Float64Array.from([240, 250, 252, 227, 202, 177, 152, 126, 101, 76, 51, 26, 1, 26, 50, 75, 99, 124, 149, 173, 198, 222, 247, 245]);
  ok(ECU.unwrapByte(v) === 1 && v[12] === 257 && Math.max(...v) === 257 && v.every((x, i) => !i || Math.abs(x - v[i - 1]) <= 10), 'byte wrap of the OBD boost value put back');
  const w = Float64Array.from([100, 40, 30, 20, 30, 40, 100]); ok(ECU.unwrapByte(w) === 0, 'a real dip stays');
  // limiters: the value follows the lowest of two maps; a fixed cap; a map it goes above is no limiter
  const mk = (id, z, nx) => ({ id, idx: id, nx, ny: 1, z });
  const A = mk(1, [100, 100, 100, 100], 4), Bm = mk(2, [300, 150, 50], 3), C = mk(3, [80, 80, 80, 80], 4), Dm = mk(4, [10, 10, 10], 3);
  const rpm = [], y = [], idx = [];
  for (let k = 0; k < 300; k++) { const x = (k % 100) / 50; rpm.push(x); const b = x <= 1 ? 300 - 150 * x : 150 - 100 * (x - 1); y.push(Math.min(100, b, 120)); idx.push(k); }
  const r = ECU.findLimiters({ maps: [A, Bm, Dm], z: (m) => m.z, axis: () => [0, 1, 2], chan: () => rpm, ch: y, idx });
  ok(r.set.share > 0.95 && Math.abs(r.set.ratio - 1) < 0.01 && r.list.find((x) => x.m.id === 1).cap === 100 && !r.list.some((x) => x.m.id === 4), 'lowest of the limiters explains the value; constant map marked as fixed cap');
  ok(ECU.axisCheck('intake air (K x 10)', [{ a: 1, depth: 0, name: 'intake air temperature' }, { a: 2, depth: 1, name: 'boost pressure, filtered' }]) && !ECU.axisCheck('boost pressure (kPa)', [{ a: 1, depth: 0, name: 'boost pressure, filtered' }]) && !ECU.axisMismatch('fuel quantity (raw)', 'fuel quantity for rail pressure'), 'axis name checked along the copies of its input');
}
{
  // PowerPC: an entry set on two paths before one call (a switch): both maps found for the call
  const PPCm = require('../ppc.js'), W = [];
  const put = (w) => W.push(w >>> 0);
  put(0x2C030000);            // 0x00 cmpwi r3,0
  put(0x41820010);            // 0x04 beq 0x14
  put(0x3FE00006);            // 0x08 lis r31,6
  put(0x3BFF1000);            // 0x0C addi r31,r31,0x1000   (0x61000)
  put(0x4800000C);            // 0x10 b 0x1C
  put(0x3FE00006);            // 0x14 lis r31,6
  put(0x3BFF2000);            // 0x18 addi r31,r31,0x2000   (0x62000)
  put(0x387F0000);            // 0x1C addi r3,r31,0
  put(0x48000005);            // 0x20 bl 0x24
  put(0x4E800020);            // 0x24 blr
  const buf = new Uint8Array(W.length * 4); W.forEach((w, i) => { buf[4 * i] = w >>> 24; buf[4 * i + 1] = (w >>> 16) & 255; buf[4 * i + 2] = (w >>> 8) & 255; buf[4 * i + 3] = w & 255; });
  const al = PPCm.addrAlternatives(buf, { base: 0, sda: [] })(0x20, 3);
  ok(al && al.length === 2 && al.includes(0x61000) && al.includes(0x62000), 'PowerPC: entry from two paths before one call (' + (al ? al.map((a) => a.toString(16)).join(',') : 'none') + ')');
}

console.log(fails ? fails + ' FAILED' : 'all checks passed');
process.exit(fails ? 1 : 0);
