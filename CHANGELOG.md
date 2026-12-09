# Changelog

## 1.4.0 (2026-12-09)

- Fault codes without a label pack: Mapsmith searches the file for the list of codes the ECU stores (16-bit words that read as fault codes, P0401 stored as 0x0401, with the repeats and close neighbours such lists have) and shows the most likely lists. Measured on 162 Bosch files with A2L (EDC17, MED17, MEVD17, MD1, MG1): the real list is found in 143, among the first three in 131. Such a list is view only: entries that differ from a stock file B can be put back from B, nothing is switched off, and *Copy as pack entry* gives a start for a label pack. Connector: `list_fault_codes` and `restore_fault_codes` work on found lists too (`list` picks one).
- Maps from the code for C167 (Bosch ME7): the lookup routines get the map as a far pointer (offset + page) in R12 / R13, R14 / R15 or on the stack. Stand-alone axes (axis search routines) are not taken for curves. Measured on 59 ME7 pairs: 2D maps 34-36 -> 43 %, curves 29 -> 37 %, precision 94 %.

## 1.3.0 (2026-12-04)

- PowerPC VLE code (Bosch MG1 on NXP MPC57xx): the code view, the connector's `disassemble` and maps from the lookup calls, including routines that get the point counts as numbers (r5 / r6), the axes (r7 / r8) and the values (r9). Measured on 16 MG1 pairs: 2D maps 22 -> 49 %, curves 25 -> 58 %, precision 85 -> 92 %.
- A VLE read without addresses (.bin) gets its memory address from the code: the window of the file's size that covers the most flash references (pages the program stores into count as RAM), aligned where the axes passed to the lookup routines rise.

## 1.2.0 (2026-12-03)

- An A2L of a related software version can be used too: when it does not fit the file as it is, Mapsmith moves it onto the file. Shared axes and maps are placed stretch by stretch where their stored point counts and axes fit, or where a map was found in the file; every moved map says how it was placed. Tested on pairs of related files: from under 1 % to about half of the maps with the right name, about 9 in 10 of the placed names right. On the same software with a shifted layout almost all.
- An A2L that does not fit the file, as it is or moved (for example a diesel A2L on a petrol ECU), is refused with a message instead of naming thousands of wrong places.
- A2L, XDF and CSV files in Windows-1252 show their umlauts correctly.
- Maps found from the code: axes that rise only when read as signed (for example temperatures from -40) are found too and shown signed.
- Maps found from the code win over pattern-search maps that overlap them in a wrong place, and a bigger map from the code wins over a small one that starts inside it. Siemens curves with a 16-bit count and 8-bit or float32 points are read too. Measured: Siemens MSD / MSV with program code 73-80 % of their maps (was 72 %), all test pairs 61 % (was 60 %) at the same precision.
- C167 code (Bosch ME7 and other 16-bit ECUs): the code view and the connector's `disassemble` read it, with data addresses through the data page pointers and `extp` / `exts`, calls and callers. A read without addresses gets base 0x800000. Maps are not yet taken from ME7 lookup calls.

## 1.1.0 (2026-12-03)

- Fault codes: when a label pack lists the fault codes of a software (field `dtcs`), the list menu shows them with their stock code, and entries that differ from stock can be restored. Codes of emission controls are shown and restored, never switched off. Connector: `list_fault_codes`, `restore_fault_codes`.
- After an update the page shows the new version on the next load (it no longer comes from the browser's cache).
- `tools/serve.py`: start Mapsmith on your own computer with `python tools/serve.py`.
- The connector for Claude Desktop comes as a ready file (`mapsmith.mcpb`) with each release.

## 1.0.1 (2026-12-03)

- Try the demo also works when the page is opened as a file, without a server (for example from the downloaded ZIP).

## 1.0.0 (2026-12-03)

First public release.
