# Label packs

Label packs give maps names, units and scaling for one software version. They are not part of the repository:
they belong to whoever made them. Put yours here as `local.js`; the page and the connector load it when it is there.

```js
(window.ECU_LABEL_PACKS = window.ECU_LABEL_PACKS || []).push({
  "name": "My car, software XYZ123",
  "match": { "ascii": ["XYZ123"] },        // the pack applies by address when the file contains this text
  "src": "inline",                          // which detected maps it names when it is matched by shape
  "labels": {
    "0x12340": { "n": "Boost target", "u": "kPa", "s": 1, "nx": 12, "ny": 12, "x": [800, 1000], "y": [10, 20], "xu": "rpm" }
  }
});
```

| Field | Meaning |
|---|---|
| key (`"0x12340"`) | address of the map's directory entry (directory ECUs) or of its header (maps with axes in front) |
| `n`, `u`, `d` | name, unit, note |
| `s`, `o` | displayed value = raw ÷ `s` + `o`; `sg: 1` for signed values |
| `nx`, `ny`, `x`, `y` | size and axes; used to carry names to other software versions by shape |
| `xu`, `yu`, `xs`, `ys` | axis units and divisors |
| `c` | known copies `[address, first cell, last cell]` |
| `checksums` | `sum32be` checksums Mapsmith may correct on save; only add one after checking it against a file the ECU accepted |
| `values`, `functions`, `inputs`, `templates` | single values, function names, RAM inputs and ready-made changes for this exact software |
| `dtcs` | the fault code list: `at` (file offset), `n` (entries), `cb` (2), `stock` (the stock code of every entry), `names` (`"P0335": "meaning"`), `note`. Mapsmith shows it under the list menu › Fault codes and restores entries; emission-related codes are never switched off. Without this field Mapsmith searches the file for the list (found by pattern, view only); its *Copy as pack entry* gives a start for this field |

The easiest way to make one: name maps in Mapsmith and export them (Save & export → My labels).
