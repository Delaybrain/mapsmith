# Tools

Python 3, no extra packages.

| Script | Purpose | Usage |
|---|---|---|
| `fsl.py` | Read FORScan live logs (`.fsl`, version 3). Values are raw protocol values (for example engine speed × 4). | `from fsl import read; rows, ids = read('log.fsl')` |

Everything else (finding maps, comparing files, reading code) is in Mapsmith itself and its connector.
