// Test corpus: run the automatic detection on every ECU file in a folder and print one line per file.
// Optional pairs (stock / tuned) measure how much of the tuner's changes lie inside detected maps.
//
//   node docs/explorer/test/corpus.js <folder> [--pair <stock> <tuned>]...
//
// ECU files stay on your computer; nothing is written. Use it before and after a change to the
// detection and compare the numbers.
'use strict';
const fs = require('fs');
const path = require('path');
const ECU = require(path.join(__dirname, '..', 'core.js'));

const args = process.argv.slice(2);
const folder = args[0];
if (!folder) { console.log('usage: node corpus.js <folder> [--pair <stock> <tuned>]...'); process.exit(1); }
const pairs = [];
for (let i = 1; i < args.length; i++) if (args[i] === '--pair') { pairs.push([args[i + 1], args[i + 2]]); i += 2; }

// same order as the automatic mode of the explorer
function detect(buf) {
  for (const le of [false, true]) {
    const r = ECU.detectDelphi(buf, { le });
    if (r.maps.length) return { kind: 'Delphi', le, maps: r.maps };
  }
  const a = ECU.detectInline(buf, { le: false }), b = ECU.detectInline(buf, { le: true }), e = ECU.detectEEC(buf);
  const c = [[a, false, 50, 'Bosch BE'], [b, true, 50, 'Bosch LE'], [e, true, 30, 'EEC']].filter((x) => x[0].maps.length >= x[2]).sort((p, q) => q[0].maps.length - p[0].maps.length)[0];
  let res = c ? { kind: c[3], le: c[1], maps: c[0].maps } : { kind: 'none', le: false, maps: [] };
  const main = res.maps.filter((m) => m.src === 'inline' || m.src === 'delphi');
  if (main.length < 50) {
    const avoid = res.maps.map((m) => [m.start != null ? m.start : m.Z, (m.end != null ? m.end : m.Z + ECU.span(m)) - (m.start != null ? m.start : m.Z)]);
    res.blocks = ECU.detectBlocks(buf, { le: res.le, cb: 1, avoid }).maps;
  }
  return res;
}
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); const st = fs.statSync(p); if (st.isDirectory()) walk(p); else if (st.size >= 65536 && !/\.(txt|zip|md|json|js|fsl|csv|xdf|a2l)$/i.test(f)) files.push(p); } })(folder);
console.log('file | detection | maps | layouts | 8-bit | tables without axes | software');
for (const p of files) {
  const buf = new Uint8Array(fs.readFileSync(p));
  const t = Date.now();
  const r = detect(buf);
  const lay = {}; r.maps.forEach((m) => { const k = m.layout || m.src; lay[k] = (lay[k] || 0) + 1; });
  const ids = ECU.softwareIds(buf).slice(0, 2).join(' ');
  console.log([path.relative(folder, p).replace(/[A-HJ-NPR-Z0-9]{17}/gi, '<vin>'), r.kind, r.maps.length, JSON.stringify(lay), r.maps.filter((m) => m.cb === 1).length, r.blocks ? r.blocks.length : '-', ids, (Date.now() - t) + ' ms'].join(' | '));
}
for (const [s, tf] of pairs) {
  const a = new Uint8Array(fs.readFileSync(s)), b = new Uint8Array(fs.readFileSync(tf));
  const r = detect(a);
  const inMap = (o) => r.maps.some((m) => o >= m.Z && o < m.Z + ECU.span(m));
  let all = 0, inside = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) { all++; if (inMap(i)) inside++; }
  console.log('pair', path.basename(s), '->', path.basename(tf).replace(/[A-HJ-NPR-Z0-9]{17}/gi, '<vin>'), '| changed bytes', all, '| inside detected maps', (100 * inside / Math.max(1, all)).toFixed(1) + ' %');
}
