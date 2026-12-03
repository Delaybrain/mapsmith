"""pack_mcpb.py: build the Claude Desktop extension (.mcpb) of Mapsmith MCP server.

Usage:  python pack_mcpb.py [--include-local-labels] [--out path/to/file.mcpb]

A .mcpb file is a zip with manifest.json at the root. It holds the same core.js, ppc.js and label packs as
the browser page, so the extension is always on the same state as the explorer. The tool list in the
manifest is read from the server itself (it is started once with node). Claude Desktop brings its own
Node runtime on Windows and macOS, so users only double-click the file.
"""
import json, os, subprocess, sys, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
EXPLORER = os.path.dirname(HERE)
# label packs shipped by default; others in labels/ may hold names that are not meant to be shared
PUBLIC_LABELS = []   # label packs stay with their owners; --local adds the ones in labels/


def server_info():
    p = subprocess.Popen(['node', os.path.join(HERE, 'server.js')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8')
    msgs = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'pack', 'version': '1'}}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}]
    out, _ = p.communicate(''.join(json.dumps(m) + '\n' for m in msgs), timeout=30)
    res = {}
    for line in out.splitlines():
        m = json.loads(line)
        res[m.get('id')] = m.get('result')
    return res[1]['serverInfo'], res[2]['tools']


def main():
    args = sys.argv[1:]
    local = '--include-local-labels' in args
    out = args[args.index('--out') + 1] if '--out' in args else os.path.join(HERE, 'dist', 'mapsmith.mcpb')
    info, tools = server_info()
    version = info['version'].split('-')[0]          # manifest wants plain semver
    labels = sorted(f for f in os.listdir(os.path.join(EXPLORER, 'labels')) if f.endswith('.js') and (local or f in PUBLIC_LABELS))
    manifest = {
        'manifest_version': '0.3',
        'name': 'mapsmith',
        'display_name': 'Mapsmith',
        'version': version,
        'description': 'Open ECU files, read and compare maps, put drive logs on maps, find active limiters, edit a working copy. Files stay on your computer.',
        'long_description': 'Gives Claude the tools of Mapsmith: map detection for Ford Delphi, Bosch EDC16/EDC17/MED17 and Ford EEC files, label packs, file comparison, FORScan and CSV logs, a limiter finder, a PowerPC disassembler and reference search, checks before flashing, and saving edits to a new file (existing files are never overwritten).',
        'author': {'name': 'Delaybrain'},
        'homepage': 'https://github.com/Delaybrain/mapsmith',
        'license': 'GPL-3.0-or-later',
        'icon': 'icon.png',
        'keywords': ['ecu', 'tuning', 'calibration', 'forscan', 'diesel', 'maps'],
        'server': {
            'type': 'node',
            'entry_point': 'mcp/server.js',
            'mcp_config': {'command': 'node', 'args': ['${__dirname}/mcp/server.js'], 'env': {}},
        },
        'tools': [{'name': t['name'], 'description': t['description'].split('. ')[0].rstrip('.') + '.'} for t in tools],
        'compatibility': {'platforms': ['win32', 'darwin', 'linux'], 'runtimes': {'node': '>=18.0.0'}},
    }
    files = {
        'manifest.json': json.dumps(manifest, indent=2, ensure_ascii=False),
        'core.js': None, 'ppc.js': None, 'tricore.js': None, 'c167.js': None, 'vle.js': None, 'LICENSE': os.path.join(EXPLORER, '..', '..', 'LICENSE'),
        'mcp/server.js': None, 'mcp/README.md': None,
    }
    for f in labels:
        files['labels/' + f] = None
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, text in files.items():
            if text is not None and os.path.isfile(text):
                z.write(text, name)
            elif text is not None:
                z.writestr(name, text)
            else:
                z.write(os.path.join(EXPLORER, *name.split('/')), name)
        z.write(os.path.join(EXPLORER, 'icon-512.png'), 'icon.png')
    print('built', out, '-', os.path.getsize(out), 'bytes,', len(tools), 'tools, label packs:', ', '.join(labels))


if __name__ == '__main__':
    main()
