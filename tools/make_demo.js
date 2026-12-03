// Builds the demo files in docs/explorer/demo/: a made-up ECU file (stock and tuned), a label pack with
// names for it and a drive log. All values are invented by this script; nothing comes from a real car or ECU.
//   node tools/make_demo.js
'use strict';
const fs = require('fs');
const path = require('path');
const ECU = require(path.join(__dirname, '..', 'docs', 'explorer', 'core.js'));
const OUT = path.join(__dirname, '..', 'docs', 'explorer', 'demo');
fs.mkdirSync(OUT, { recursive: true });

// deterministic random numbers, so every run gives the same files
let seed = 20261203;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (t) => t * t * (3 - 2 * t);

const SIZE = 0x20000;
const buf = new Uint8Array(SIZE).fill(0xff);
const w16 = (o, v) => { v = clamp(Math.round(v), 0, 65535); buf[o] = v >> 8; buf[o + 1] = v & 255; };
const ascii = (o, s) => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };

// "program" area: noise, so the file does not look empty. It is not real code.
ascii(0x40, 'MAPSMITH DEMO ECU - synthetic data, not from a real car');
ascii(0x80, 'SW MAPSMITH-DEMO-1.0');
for (let o = 0x200; o < 0xc000; o++) buf[o] = (rnd() * 256) | 0;

// axes (raw values; the label pack gives the scale)
const RPM16 = [750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750, 4000, 4250, 4500];
const RPM12 = [750, 1000, 1250, 1500, 1750, 2000, 2500, 3000, 3500, 4000, 4500, 5000];
const FUEL12 = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500];          // mg x 100
const PEDAL12 = [0, 500, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000];         // % x 100
const AIR10 = [1500, 2500, 3500, 4500, 5500, 6500, 7500, 8500, 9500, 10500];                  // mg/stroke x 10
const FUEL10 = [0, 300, 600, 1000, 1500, 2000, 2500, 3000, 4000, 5000];                       // mg x 100
// no square maps: with as many rows as columns the storage order cannot be told from the values
const TEMP10 = [2330, 2530, 2730, 2930, 3030, 3130, 3230, 3330, 3430, 3630];                  // K x 10
const ATM8 = [700, 750, 800, 850, 900, 950, 1000, 1050];                                       // hPa

// one object = [nx u16][ny u16][X][Y][Z] (map) or [n u16][X][Z] (curve), big-endian, like many Bosch ECUs
let at = 0xc000;
const objs = [];
function put(name, X, Y, f, extra) {
  at += 2 + ((rnd() * 3) | 0) * 2;                 // a few bytes between objects
  const o = { name, X, Y, Z: [], at, ...extra };
  if (Y) {
    w16(at, X.length); w16(at + 2, Y.length); let p = at + 4;
    X.forEach((v) => { w16(p, v); p += 2; }); Y.forEach((v) => { w16(p, v); p += 2; });
    o.Zat = p;
    // values with the first axis as the outer index (Z[c * ny + r]), as these ECUs store them
    for (let c = 0; c < X.length; c++) for (let r = 0; r < Y.length; r++) { const v = Math.round(f(X[c], Y[r], c, r)); o.Z.push(v); w16(p, v); p += 2; }
    at = p;
  } else {
    w16(at, X.length); let p = at + 2;
    X.forEach((v) => { w16(p, v); p += 2; });
    o.Zat = p;
    X.forEach((x, c) => { const v = Math.round(f(x, 0, c, 0)); o.Z.push(v); w16(p, v); p += 2; });
    at = p;
  }
  objs.push(o);
  return o;
}
const rpmShape = (n) => clamp(Math.sin(Math.PI * clamp((n - 600) / 4400, 0, 1) * 0.95), 0, 1);

// named maps (rows = Y, columns = X)
put('Driver wish: fuel quantity from pedal and rpm', RPM16, PEDAL12, (n, p) => 100 * (52 * smooth(p / 10000) * (0.75 + 0.25 * rpmShape(n)) + (p === 0 ? 0 : 1.5)),
  { u: 'mg', s: 100, xu: 'engine speed (rpm)', yu: 'pedal position (%)', ys: 100, d: 'How much fuel the driver asks for. X engine speed, Y pedal.' });
put('Smoke limiter: maximum fuel over air mass', RPM12, AIR10, (n, a) => 100 * Math.min(58, (a / 10) / 18.5 * (0.92 + 0.08 * rpmShape(n))),
  { u: 'mg', s: 100, xu: 'engine speed (rpm)', yu: 'air mass per stroke (mg)', ys: 10, d: 'Fuel limit from the measured air mass, keeps the exhaust clean.' });
put('Fuel quantity limit over rpm', RPM16, null, (n) => 100 * (34 + 20 * rpmShape(n) - (n > 4000 ? (n - 4000) / 40 : 0)),
  { u: 'mg', s: 100, xu: 'engine speed (rpm)', d: 'Full-load limit. Sets the shape of the torque curve.' });
put('Boost pressure target', RPM16, FUEL12, (n, q) => 1000 + 1300 * smooth(clamp(q / 4500, 0, 1)) * clamp((n - 900) / 1300, 0, 1) * (1 - 0.15 * clamp((n - 3500) / 1000, 0, 1)),
  { u: 'hPa', s: 1, xu: 'engine speed (rpm)', yu: 'fuel quantity (mg)', ys: 100, d: 'Wanted absolute boost pressure.' });
put('Boost pressure limit over atmospheric pressure', ATM8, null, (a) => 1800 + (a - 700) * 1.6,
  { u: 'hPa', s: 1, xu: 'atmospheric pressure (hPa)', d: 'Protects the turbo at altitude.' });
put('Turbo duty cycle, pilot control', RPM16, FUEL12, (n, q) => 100 * (28 + 52 * smooth(clamp(q / 5000, 0, 1)) * (1 - 0.35 * clamp((n - 1500) / 3000, 0, 1))),
  { u: '%', s: 100, xu: 'engine speed (rpm)', yu: 'fuel quantity (mg)', ys: 100, d: 'Starting point for the boost control.' });
put('Rail pressure target', RPM16, FUEL12, (n, q) => 10 * (250 + 1100 * smooth(clamp(q / 5000, 0, 1)) * (0.55 + 0.45 * clamp((n - 750) / 3000, 0, 1))),
  { u: 'bar', s: 10, xu: 'engine speed (rpm)', yu: 'fuel quantity (mg)', ys: 100, d: 'Wanted fuel rail pressure.' });
put('Start of main injection', RPM16, FUEL12, (n, q) => 100 * clamp(2 + 14 * clamp((n - 750) / 3750, 0, 1) - 4 * (q / 5500) + 3, 0, 25),
  { u: '° before TDC', s: 100, xu: 'engine speed (rpm)', yu: 'fuel quantity (mg)', ys: 100, d: 'Crank angle of the main injection.' });
put('Pilot injection quantity', RPM12, FUEL10, (n, q) => 100 * clamp(1.6 - 0.9 * clamp((n - 750) / 3000, 0, 1) + (q < 300 ? -0.4 : 0), 0, 3),
  { u: 'mg', s: 100, xu: 'engine speed (rpm)', yu: 'fuel quantity (mg)', ys: 100, d: 'Small injection before the main one, for a quiet engine.' });
put('Idle speed target over coolant temperature', TEMP10, null, (k) => 1150 - 330 * clamp((k - 2330) / 900, 0, 1),
  { u: 'rpm', s: 1, xu: 'coolant temperature (K x 10)', d: 'Higher idle speed while cold.' });
put('Glow time after start over coolant temperature', TEMP10, null, (k) => 10 * clamp(60 - 60 * (k - 2330) / 1000, 0, 60),
  { u: 's', s: 10, xu: 'coolant temperature (K x 10)', d: 'How long the glow plugs stay on after the start.' });
put('Warm-up fuel correction', TEMP10, null, (k) => 1000 + 180 * (1 - clamp((k - 2330) / 1000, 0, 1)),
  { u: 'factor', s: 1000, xu: 'coolant temperature (K x 10)', d: 'Extra fuel while the engine is cold.' });

// unnamed maps and curves, so the list looks like a real file
const pick = (a) => a[(rnd() * a.length) | 0];
const axes = [RPM16, RPM12, FUEL10, PEDAL12, TEMP10, ATM8, AIR10, [0, 20, 40, 60, 80, 100, 120, 140], [0, 1000, 2000, 3000, 4000, 5000]];
for (let k = 0; k < 52; k++) {
  const X = pick(axes), Y = rnd() < 0.7 ? pick(axes.filter((a) => a.length !== X.length)) : null;
  const a = 200 + rnd() * 3000, b = rnd() * 2000, c = rnd() * 1500, ph = rnd() * 3;
  put(null, X, Y, (x, y, i, j) => a + b * smooth(i / (X.length - 1)) + (Y ? c * Math.sin(ph + 2.2 * j / (Y.length - 1)) : 0));
  if (rnd() < 0.3) { at += 2; w16(at, (rnd() * 4000) | 0); at += 2; }   // a single value in between
}
if (at > SIZE - 16) throw new Error('demo file too small');

// the tuned version: a moderate tune, the kind of change Mapsmith is made to inspect
const tuned = buf.slice();
const t16 = (o, v) => { v = clamp(Math.round(v), 0, 65535); tuned[o] = v >> 8; tuned[o + 1] = v & 255; };
const edit = (name, fn) => { const o = objs.find((x) => x.name === name); const ny = o.Y ? o.Y.length : 1; o.Z.forEach((v, k) => t16(o.Zat + 2 * k, fn(v, o.X[(k / ny) | 0], o.Y ? o.Y[k % ny] : 0))); };
edit('Driver wish: fuel quantity from pedal and rpm', (v, n, p) => v * (1 + 0.14 * smooth(p / 10000)));
edit('Smoke limiter: maximum fuel over air mass', (v) => v * 1.12);
edit('Fuel quantity limit over rpm', (v, n) => v * (1 + 0.15 * clamp((n - 1250) / 750, 0, 1)));
edit('Boost pressure target', (v, n, q) => Math.min(2450, v + 180 * smooth(clamp((q - 1500) / 3000, 0, 1)) * clamp((n - 1250) / 750, 0, 1)));
edit('Rail pressure target', (v, n, q) => Math.min(16000, v * (1 + 0.06 * clamp(q / 4500, 0, 1))));
edit('Start of main injection', (v, n, q) => v + 100 * clamp((q - 3000) / 2500, 0, 1));

fs.writeFileSync(path.join(OUT, 'demo-stock.bin'), buf);
fs.writeFileSync(path.join(OUT, 'demo-tuned.bin'), tuned);

// label pack: names by the address the detection reports for each map
const det = ECU.detectInline(buf, { le: false });
const labels = {};
let named = 0;
for (const o of objs) {
  if (!o.name) continue;
  const m = det.maps.find((x) => x.Z === o.Zat);
  if (!m) { console.warn('not detected:', o.name); continue; }
  named++;
  const L = { n: o.name, nx: m.nx, ny: m.ny, u: o.u, s: o.s, d: o.d };
  // the detection may call the first stored axis Y (values stored column by column): then the units swap
  const swap = o.Y && m.Y === o.at + 4;
  const xu = swap ? o.yu : o.xu, yu = swap ? o.xu : o.yu;
  if (xu) L.xu = xu; if (yu) L.yu = yu;
  if (o.ys) { if (swap) L.xs = o.ys; else L.ys = o.ys; }
  labels['0x' + m.desc.toString(16)] = L;
}
const pack = { name: 'Mapsmith demo ECU (made-up data)', match: { ascii: ['MAPSMITH-DEMO-1.0'] },
  note: 'Demo pack for the made-up demo file. Nothing here comes from a real ECU.', labels };
fs.writeFileSync(path.join(OUT, 'demo-pack.json'), JSON.stringify(pack, null, 1) + '\n');

// drive log: idle, a full-throttle pull in 3rd gear, then cruising. Read from the tuned file's maps.
const val = (name, x, y) => {
  const o = objs.find((q) => q.name === name), ny = o.Y ? o.Y.length : 1;
  const ip = (ax, v) => { let i = 0; while (i < ax.length - 2 && v > ax[i + 1]) i++; const t = clamp((v - ax[i]) / (ax[i + 1] - ax[i]), 0, 1); return [i, t]; };
  const rd = (k) => (tuned[o.Zat + 2 * k] << 8) | tuned[o.Zat + 2 * k + 1];
  const [i, ti] = ip(o.X, x);
  if (!o.Y) return rd(i) * (1 - ti) + rd(i + 1) * ti;
  const [j, tj] = ip(o.Y, y);
  const a = rd(i * ny + j) * (1 - ti) + rd((i + 1) * ny + j) * ti, b = rd(i * ny + j + 1) * (1 - ti) + rd((i + 1) * ny + j + 1) * ti;
  return a * (1 - tj) + b * tj;
};
const rows = ['Time (s);Engine speed (rpm);Vehicle speed (km/h);Pedal position (%);Fuel quantity (mg);Boost pressure (hPa);Boost pressure target (hPa);Rail pressure (bar);Coolant temperature (°C)'];
let rpm = 800, boost = 1000, rail = 280, kmh = 0;
const f1 = (v) => v.toFixed(1), f0 = (v) => Math.round(v);
for (let k = 0; k <= 900; k++) {
  const t = k / 10;
  let pedal;
  if (t < 8) pedal = 0;
  else if (t < 30) pedal = 25 + 10 * Math.sin(t / 3);
  else if (t < 34) pedal = 15;
  else if (t < 50) pedal = 100;                    // the pull
  else if (t < 56) pedal = 0;
  else pedal = 22 + 4 * Math.sin(t / 4);
  if (t < 8) { rpm = 800 + 10 * Math.sin(t * 3); kmh = 0; }
  else if (t < 30) { kmh = Math.min(55, kmh + 0.35); rpm = 900 + kmh * 32; }
  else if (t < 34) { kmh = Math.max(40, kmh - 0.3); rpm = 1300 + (kmh - 40) * 10; }
  else if (t < 50) { rpm = Math.min(4350, rpm + 18 + (rpm < 2000 ? 4 : 0) - (rpm > 3600 ? 6 : 0)); kmh = rpm / 34; }
  else if (t < 56) { rpm = Math.max(1600, rpm - 45); kmh = Math.max(60, kmh - 0.6); }
  else { rpm = 1750 + 40 * Math.sin(t / 5); kmh = 85 + 2 * Math.sin(t / 5); }
  const wish = val('Driver wish: fuel quantity from pedal and rpm', rpm, pedal * 100) / 100;
  const lim = val('Fuel quantity limit over rpm', rpm) / 100;
  const q = pedal === 0 && t >= 8 ? 0 : Math.max(t < 8 ? 4.5 : 0, Math.min(wish, lim));
  const bt = val('Boost pressure target', rpm, q * 100);
  boost += (bt - boost) * (bt > boost ? 0.12 : 0.25);
  const rt = val('Rail pressure target', rpm, q * 100) / 10;
  rail += (rt - rail) * 0.5;
  const ct = Math.min(88, 78 + t * 0.15);
  rows.push([f1(t), f0(rpm + (rnd() - 0.5) * 8), f1(kmh), f1(pedal), f1(q + (rnd() - 0.5) * 0.3), f0(boost + (rnd() - 0.5) * 12), f0(bt), f0(rail + (rnd() - 0.5) * 6), f1(ct)].join(';'));
}
fs.writeFileSync(path.join(OUT, 'demo-log.csv'), rows.join('\n') + '\n');

// the same four files as one script: a page opened as a file (no server) may not fetch files, but it may load a script
const b64 = (f) => fs.readFileSync(path.join(OUT, f)).toString('base64');
const all = {}; for (const f of ['demo-pack.json', 'demo-stock.bin', 'demo-tuned.bin', 'demo-log.csv']) all[f] = b64(f);
fs.writeFileSync(path.join(OUT, 'demo-data.js'), '// Demo files for a page opened without a server, built by tools/make_demo.js (made-up data).\n' +
  'window.MAPSMITH_DEMO = ' + JSON.stringify(all) + ';\n');
console.log('maps', objs.length, '| detected', det.maps.length, '| named', named, '| end of calibration', ECU.hex(at));
