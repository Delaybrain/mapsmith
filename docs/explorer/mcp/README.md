# Mapsmith for Claude (MCP server)

Gives Claude the tools of Mapsmith, so it can work on your files the log-based way: open the ECU file, read and compare maps, put drive logs on them, find the limiters that are active, change a working copy and save it under a new name.

It uses the same `core.js` as the browser page. It needs only [Node.js](https://nodejs.org) 18 or later, no other packages.

## Tools

| Tool | What it does |
|---|---|
| `open_ecu_file` | Opens file A (to analyse and edit) or B (to compare). Finds the maps, names them if a label pack knows the software, and reports the checksum state. |
| `list_maps` | Lists maps by number, name, size and address. Filters for named, edited and different from B. |
| `read_map` | One map with axes and all values as a table. With B open, also B and the difference in %. Includes label-pack notes and known copies. |
| `compare_files` | Lists every map that differs (A vs B, or your edits), plus changed bytes outside the detected maps. |
| `open_log` | Opens a FORScan `.fsl` or CSV log and lists its channels and ranges. |
| `log_series` | Gives channels over time, thinned but with the peaks kept, for a pull or a tip-in. |
| `log_on_map` | Shows where the engine ran on a map (samples per cell), the map value at the logged points, and an optional comparison with a logged channel. |
| `find_limiters` | Answers which maps a logged value follows: ranks all maps by matching samples, marks maps with one value in every cell as fixed caps, and checks the lowest of the limiters per sample (how often it matches, median logged / lowest, which one is lowest how often). |
| `list_lookups` | Every map lookup in a range of the code with its map, X / Y inputs and two checks: calls whose map was not found, and labels whose axis name does not fit the input (followed back through RAM copies). Delphi PowerPC. |
| `edit_map` | Changes cells in a **working copy** (set, add, percent, or a whole table). Known copies from the label pack are written too. |
| `undo_edit` | Takes back the last edit. |
| `save_ecu_file` | Writes the working copy to a **new** file and never overwrites one. Checksum correction is an experimental option. |
| `find_pulls` | Finds full-throttle pulls and tip-ins in the log, with rpm, speed, km/h per 1000 rpm (the gear), peak boost and an estimated peak power at the wheels; names the petrol channels it sees (load, ignition, knock, lambda, boost target). |
| `check_changes` | Checks before flashing: changes only in allowed maps, protected maps untouched, change limit per cell, copies equal, axes increasing. Prints OK / FAIL. |
| `disassemble` | Shows PowerPC or TriCore code around an address, with the calibration addresses it uses (also through the base registers). |
| `who_reads` | Finds the code that reads a calibration value or map (data, axes and directory entry), for clamps, scaling and checksum routines. PowerPC only. Most whole maps are reached through lookup functions and are not found; single values usually are. |
| `list_values` | Lists single values the program reads (limits, thresholds, switches, sensor scalings), found in the PowerPC code, with names from the label pack. |
| `set_value` | Sets one single value in the working copy, in its unit or raw. |
| `list_templates` | Experimental templates of the label pack for this exact software (e.g. turbo duty limits, another boost sensor), with every change and whether it fits. |
| `apply_template` | Applies a template only when every old value fits. Templates that change program code need `allow_code`, hardware conditions need `requirement_met` (Claude has to ask you). |
| `save_recipe` / `apply_recipe` | Save your edits, or what changed from B to A, as a recipe file, and apply one to another file (exact values on the same software, otherwise in percent). |
| `compare_versions` | Follows one map or value through several files (stock, bought map, own versions). |
| `status` | Shows what is open. |

## Set up

### Claude Desktop
Open *Settings → Developer → Edit config*. This opens `claude_desktop_config.json`, on Windows in `%APPDATA%\Claude\`. Add:

```json
{
  "mcpServers": {
    "ecu-explorer": {
      "command": "node",
      "args": ["C:\\path\\to\\docs\\explorer\\mcp\\server.js"]
    }
  }
}
```

Then restart Claude Desktop. The tools appear under the tools icon in the chat.

### Claude Desktop, one file (extension)
The easy way: download `mapsmith.mcpb` from the [latest release](https://github.com/Delaybrain/mapsmith/releases/latest), then in Claude Desktop open *Settings → Extensions* and install it (or double-click the file).

To build it yourself: `python pack_mcpb.py` builds `dist/mapsmith.mcpb` from the same files. In Claude Desktop, open *Settings → Extensions* and install the file (or double-click it). Claude Desktop brings Node.js on Windows and macOS. Only the public label packs go into the file; `--include-local-labels` adds the others for your own use.

### Claude Code

```
claude mcp add ecu-explorer -- node "C:\path\to\docs\explorer\mcp\server.js"
```

### Try it
Ask, for example: *"Open C:\ecu\stock.bin as A and C:\ecu\stage1.bin as B. What did the tuner change, and what stands out?"* or *"Open my log C:\logs\pull.fsl and tell me which maps limit the injected quantity at full throttle."*

## Privacy and safety

- The server reads files from your disk and answers on your computer. Your ECU files are never uploaded as a whole.
- What Claude sees are the tool **answers**: map tables, comparisons, log excerpts. They are part of your conversation with Claude, like anything else you paste into a chat.
- Edits stay in memory until `save_ecu_file` writes a new file. Existing files are never overwritten, so the original stays your way back.
- Map names from label packs are best guesses. Checksums are left to your flash tool unless you ask for the experimental correction (known software only; the boot block is never written).

## Licence

Part of Mapsmith, open source under the GPL-3.0-or-later. See [LICENSE](../../../LICENSE).
