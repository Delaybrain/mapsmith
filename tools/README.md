# Tools

Python 3, no extra packages.

| Script | Purpose | Usage |
|---|---|---|
| `fsl.py` | Read FORScan live logs (`.fsl`, version 3). Values are raw protocol values (for example engine speed × 4). | `from fsl import read; rows, ids = read('log.fsl')` |

Everything else (finding maps, comparing files, reading code) is in Mapsmith itself and its connector.

## serve.py

Starts Mapsmith on this computer: `python tools/serve.py` (port 8765, or give another one). A small web server on 127.0.0.1 that tells the browser to check for newer files on every load. Opening `docs/explorer/index.html` directly works too; the server is needed only for installing it as an app.
