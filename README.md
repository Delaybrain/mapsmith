# Mapsmith

Find, read, compare and edit the calibration maps in an engine ECU file, and check them against your drive logs.
Mapsmith runs in the browser. Your files are read by the page itself and are never uploaded.

**Open it:** https://delaybrain.github.io/mapsmith/explorer/ (works offline once loaded; or download this repository and open `docs/explorer/index.html`).

## What it does

- **Opens** full reads (`.bin`, `.ori`) and Intel HEX / Motorola S-record files (`.hex`, `.s19`, …), definitions in ASAP2 (`.a2l`) and TunerPro (`.xdf`), and drive logs (FORScan `.fsl`, CSV).
- **Finds the maps on its own**, also without a definition:
  - map directories in the program (Delphi diesel ECUs),
  - axes stored right in front of the data (Bosch EDC16 / EDC17, ME7, ME9 / MED9, MED17 and many more), in 8 and 16 bit and mixed,
  - maps the program hands to its lookup routines, read from the code (PowerPC and TriCore), including pointer tables behind run-time base registers,
  - tables without axes (pattern search), split where the code says a new object starts,
  - Ford EEC-V petrol functions.
- **Reads the program code** (PowerPC and TriCore): follow jumps and calls, see which code uses a map and which input it is looked up with, name functions.
- **Puts logs on the maps**: where the engine really ran, which limiter was active, full-throttle pulls with an estimated power curve.
- **Edits safely**: view-only by default, undo / redo, copies of a map edited together, a check before saving (large changes, axes that stop rising, values above a limit in the code), a new file every time.
- **Compares** two files or many versions of one ECU, and keeps your changes as recipes that can be applied to another software version.
- **Connector for Claude** ([docs/explorer/mcp](docs/explorer/mcp/)): the same tools for Claude Desktop or Claude Code.

Map names from detection and label packs are best guesses. The log tells you whether a table is really active.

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
