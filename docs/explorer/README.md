# Mapsmith (the browser tool)

**Open it:** https://delaybrain.github.io/mapsmith/explorer/

**Try it:** https://delaybrain.github.io/mapsmith/explorer/?demo opens a made-up ECU file (tuned as A, stock as B), a drive log and names for it. The demo files are in [demo/](demo/) and are built by [tools/make_demo.js](../../tools/make_demo.js).

A map viewer and editor that runs in the browser. Your file is read by the page itself and is not uploaded anywhere. It also works offline: download this folder and open `index.html`, or install it as an app from the page.

## Opening files

- **ECU files:** full reads (`.bin`, `.ori`), Intel HEX and Motorola S-record (`.hex`, `.s19`, `.s37`, `.mot`, `.srec`, also renamed ones like `.h389`). HEX and S-record files are opened as one image from their lowest address; map addresses are shown as the ECU sees them, and the file is saved again in its own format (name it `.bin` for the plain image). TriCore files with blocks in the non-cached address range are put together.
- **Definitions:** ASAP2 `.a2l` (also of a related software version: when it does not fit as it is, it is moved onto the file, each map checked by its stored point counts and axes; moved names are guesses) (CHARACTERISTIC VALUE / CURVE / MAP, STD / COM / FIX axes, record layouts, conversions, byte order) and TunerPro `.xdf`. Export XDF to use the detection in TunerPro.
- **Logs:** FORScan `.fsl` and CSV (FORScan, VCDS and others).

## Finding maps without a definition

- **Map directories** in the program (Delphi diesel ECUs): every map with its axes.
- **Axes in front of the data** (Bosch EDC16 / EDC17, ME7, ME9 / MED9, MED17 and similar): counts and axes in 8 or 16 bit in any mix, padded axes, row or column order, signed values, 2-point axes next to confirmed maps.
- **Maps from the code** (PowerPC, PowerPC VLE for Bosch MG1, TriCore and C167 for Bosch ME7): the program passes each map to a lookup routine, either the whole map in the first argument register or the values and the axes in separate registers. Mapsmith finds these routines from their calls and builds the maps from every call, also when the program loads the map pointers from a table behind a base register set at run time.
- **Tables without axes** (pattern search) for maps whose axes are stored elsewhere; with program code in the file they are split where the code says a new object starts.
- **Ford EEC-IV / EEC-V functions** (older petrol ECUs).
- **Maps you define by hand.**

Measured on our own test files, the automatic detection finds about 85 % of the 2D maps in EDC16 / EDC17 files, and fewer in petrol ECUs with many maps that share their axes. A definition (A2L / XDF) for exactly your software is always better.

## Names

- Label packs (your own, see [labels/](labels/README.md)) name maps by address when the software matches, or by shape in related software versions.
- Name suggestions from copies, map neighbours, shared axes, the inputs a map is looked up with and the values that limit it in the code.
- Axis scaling presets (rpm, rpm × 4, load, pressure, temperatures, ignition angle, lambda) and a check whether a logged channel fits an axis.

## Logs

- On every map: where the engine ran (a dot per cell) and a cursor; channels for X and Y come from the axes and can be changed.
- Filter ("only where pedal ≥ 90 %"), lanes over time, "Which maps does a logged value follow?".
- Pulls and tip-ins of all logs, with rpm, speed, gear and an estimated power curve.

## Editing

- View only until you switch Edit on. Set, add, %, take from B, smooth, interpolate, copy and paste with Excel, undo and redo.
- Axis points can be edited; maps that share the axis and copies of a map are named.
- 8, 16 and 32-bit values and 32-bit floats.
- **Check before saving:** large changes, copies that differ, axes that stop rising, maps above a limit the code applies, changed bytes outside the maps. Every save is a new file.
- **Fault codes** (list menu › Fault codes): the list of codes the software stores. With a label pack that knows it (field `dtcs`): stock code, meaning, restore, switch off (never for emission-related codes). Without one, Mapsmith searches the file for lists of 16-bit words that read as fault codes; such a list is view only, and entries that differ from file B can be put back from B. Measured on 162 Bosch files with A2L: the real list is among the first three found in 131, found at all in 143.
- **Checksums** are corrected only for software whose checksum a loaded label pack knows (experimental, off by default). Otherwise your flash tool has to correct them.

## Code view (PowerPC and TriCore)

- Disassembly at any address; follow jumps and calls, see callers, the data a function uses and the code that uses a map, with the input it is looked up with.
- Addresses built through the base registers of both processors are followed; functions can be named.
- Single values the program reads from the calibration area (PowerPC) appear as entries of their own; a value counts as a map's limit only when the code compares it with that map's result.

## Compare, versions, recipes

- File B shows what differs; the Changes tab lists every changed map and the changed bytes outside them.
- Versions of one ECU side by side; recipes save changes and apply them by address, name or axes to another software version.

## For Claude (MCP connector)

[mcp/](mcp/) holds a small server that gives Claude Desktop or Claude Code the same tools: open and compare files, read maps, put logs on maps, find active limiters, read code, edit a working copy and save it under a new name. Setup: [mcp/README.md](mcp/README.md).

## Testing

`core.js` has no browser dependencies.

```
node docs/explorer/test/check.js                          # generated data
node docs/explorer/test/corpus.js <folder> --pair stock.bin tuned.bin
```

`corpus.js` runs the automatic detection on every ECU file in a folder and, for stock / tuned pairs, measures how much of the changes lie inside detected maps. ECU files stay on your computer.

## Licence

GPL-3.0-or-later, see [LICENSE](../../LICENSE).
