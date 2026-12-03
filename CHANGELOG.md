# Changelog

## 1.1.0 (2026-12-03)

- Fault codes: when a label pack lists the fault codes of a software (field `dtcs`), the list menu shows them with their stock code, and entries that differ from stock can be restored. Codes of emission controls are shown and restored, never switched off. Connector: `list_fault_codes`, `restore_fault_codes`.
- After an update the page shows the new version on the next load (it no longer comes from the browser's cache).
- `tools/serve.py`: start Mapsmith on your own computer with `python tools/serve.py`.
- The connector for Claude Desktop comes as a ready file (`mapsmith.mcpb`) with each release.

## 1.0.1 (2026-12-03)

- Try the demo also works when the page is opened as a file, without a server (for example from the downloaded ZIP).

## 1.0.0 (2026-12-03)

First public release.
