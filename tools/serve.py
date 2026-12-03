"""Start Mapsmith on this computer: a small web server on 127.0.0.1 that serves docs/explorer and opens the browser.
Nothing leaves the computer. Unlike `python -m http.server` it tells the browser to check for a newer file on
every load, so an update shows without a forced reload.

    python tools/serve.py [port]        (default port 8765; stop with Ctrl+C)
"""
import functools, http.server, os, sys, webbrowser

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'docs', 'explorer')
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, fmt, *args):   # quiet: only errors
        if args and str(args[1])[:1] in '45':
            super().log_message(fmt, *args)


if __name__ == '__main__':
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Handler, directory=ROOT))
    url = 'http://127.0.0.1:%d/index.html' % PORT
    print('Mapsmith runs at', url, '- leave this window open, stop with Ctrl+C')
    webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
