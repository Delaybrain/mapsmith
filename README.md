<p align="center"><img src="docs/explorer/icon.svg" width="84" height="84" alt=""></p>

<h1 align="center">Mapsmith</h1>

<p align="center">
Find, read, compare and edit the calibration maps in an engine ECU file, and check them against your drive logs.<br>
Runs in your browser. Your files are read by the page itself and never uploaded.
</p>

<p align="center">
<a href="https://delaybrain.github.io/mapsmith/explorer/"><b>Open Mapsmith</b></a> ·
<a href="https://delaybrain.github.io/mapsmith/explorer/?demo"><b>Try the demo</b></a> ·
<a href="docs/method.md">Tuning with logs</a> ·
<a href="docs/explorer/README.md">Full feature list</a>
</p>

<p align="center">
<img alt="Licence: GPL-3.0" src="https://img.shields.io/badge/licence-GPL--3.0-1F5FD1">
<img alt="Version 1.3.0" src="https://img.shields.io/badge/version-1.3.0-1F5FD1">
<img alt="Works offline" src="https://img.shields.io/badge/works-offline-2E7D32">
<img alt="No install, no account" src="https://img.shields.io/badge/no%20install-no%20account-2E7D32">
</p>

![A boost pressure map with the samples of a drive log on it](docs/img/log-on-map.png)

## What it does

- **Opens** full reads (`.bin`, `.ori`) and Intel HEX / Motorola S-record files (`.hex`, `.s19`, …), definitions in ASAP2 (`.a2l`) and TunerPro (`.xdf`), and drive logs (FORScan `.fsl`, CSV).
- **Finds the maps on its own**, also without a definition:
  - map directories in the program (Delphi diesel ECUs),
  - axes stored right in front of the data (Bosch EDC16 / EDC17, ME7, ME9 / MED9, MED17 and many more), in 8 and 16 bit and mixed,
  - maps the program hands to its lookup routines, read from the code (PowerPC and TriCore), including pointer tables behind run-time base registers,
  - tables without axes (pattern search), split where the code says a new object starts,
  - Ford EEC-V petrol functions.
- **Reads the program code** (PowerPC incl. VLE, TriCore and C167): follow jumps and calls, see which code uses a map and which input it is looked up with, name functions.
- **Puts logs on the maps**: where the engine really ran, which limiter was active, full-throttle pulls with an estimated power curve.
- **Edits safely**: view-only by default, undo / redo, copies of a map edited together, a check before saving (large changes, axes that stop rising, values above a limit in the code), a new file every time.
- **Fault codes**: shows the list of codes the ECU stores, from a label pack or found in the file by pattern, and which entries differ from a stock file B; entries can be put back. Codes of emission controls are never switched off.
- **Compares** two files or many versions of one ECU, and keeps your changes as recipes that can be applied to another software version.
- **Connector for Claude**: the same tools for Claude Desktop or Claude Code. For Claude Desktop download `mapsmith.mcpb` from the [latest release](https://github.com/Delaybrain/mapsmith/releases/latest) and double-click it; setup for Claude Code in [docs/explorer/mcp](docs/explorer/mcp/).

| Compare two files cell by cell | Every map that differs, at a glance |
|---|---|
| ![File A against file B in percent, dark theme](docs/img/compare.png) | ![List of the maps that differ between two files](docs/img/changes.png) |

Map names from detection and label packs are best guesses. The log tells you whether a table is really active.

## Get started

1. **[Open Mapsmith](https://delaybrain.github.io/mapsmith/explorer/)** and drop your ECU file on the page. Or click **Try the demo** first.
2. Optional: drop a second file (it becomes **B**, for comparing) and a drive log.
3. Pick a map on the left. Press **E** to edit, then **Save & export** writes a new file. Your original stays untouched.

Offline: the page keeps working without internet once it has been opened, and it can be installed as an app.
Or download this repository and open `docs/explorer/index.html`.

The demo file is made up by [tools/make_demo.js](tools/make_demo.js). It does not come from a real car or ECU.

## The method: tuning with logs

Mapsmith came out of tuning one diesel car from road logs: a bought file as the starting point, then rounds of
"change one thing, log it, read the log" (five rounds, E1 to E3, two of them revisions) to a final calibration that
every log confirms. The car's files and logs stay private; the way of working is in [docs/method.md](docs/method.md),
with templates for a [car profile](docs/car-profile-template.md), a [log plan](docs/log-plan-template.md) and a
[prompt for an AI assistant](docs/agent-prompt.md). [tools/fsl.py](tools/fsl.py) reads FORScan logs in Python.

## Be careful

- Keep the original file. Always.
- Checksums: Mapsmith corrects them only for software whose checksum a loaded label pack knows. Otherwise your flash tool has to correct them, or the ECU may not start.
- Changes to engines can break them and can make a car illegal on public roads. Mapsmith does not offer, and is not meant for, switching off emission systems.
- No warranty (see the licence).

## Licence

GPL-3.0-or-later. You may use, change and share Mapsmith; if you share a changed version, share its source under the same licence. See [LICENSE](LICENSE).
