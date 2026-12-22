#!/usr/bin/env python3
"""IAMF Player local server: http://localhost:8360 on this computer, https on port 8443 for phones on the same network.

  --local       only this computer: no access from the network or from phones
  --no-browser  do not open the browser

If media/iamf.mp4 exists it is unpacked first (needs FFmpeg).
"""
import http.server, os, re, shutil, socket, ssl, subprocess, sys, threading, webbrowser

import unpack

BASE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(BASE, "web")
HTTP_PORT, HTTPS_PORT = 8360, 8443
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mp4": "video/mp4",
         ".wav": "audio/wav", ".bin": "application/octet-stream"}


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def log_message(self, *a): pass

    def do_HEAD(self): self.serve(False)
    def do_GET(self): self.serve(True)

    def fail(self, code):
        self.send_response(code); self.send_header("Content-Length", "0"); self.end_headers()

    def serve(self, body):
        name = self.path.split("?")[0].lstrip("/") or "index.html"
        # Only plain names inside web/ and media/: nothing else on this computer is reachable.
        if not re.fullmatch(r"(media/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*", name) or os.path.splitext(name)[1] not in TYPES:
            return self.fail(404)
        try: f = open(os.path.join(BASE if name.startswith("media/") else WEB, name), "rb")
        except OSError: return self.fail(404)
        with f:
            size = os.fstat(f.fileno()).st_size
            a, b, code = 0, size - 1, 200
            m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if m and (m[1] or m[2]):
                if m[1]: a = int(m[1]); b = min(int(m[2]), b) if m[2] else b
                else: a = max(0, size - int(m[2]))
                if a > b:
                    self.send_response(416); self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0"); return self.end_headers()
                code = 206
            self.send_response(code)
            self.send_header("Content-Type", TYPES[os.path.splitext(name)[1]])
            self.send_header("Content-Length", str(b - a + 1))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-cache")
            if code == 206: self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
            self.end_headers()
            if not body: return
            f.seek(a); left = b - a + 1
            while left:
                d = f.read(min(1 << 18, left))
                if not d: self.close_connection = True; return
                self.wfile.write(d); left -= len(d)


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64
    def handle_error(self, request, addr):
        if not isinstance(sys.exc_info()[1], (OSError, ssl.SSLError)): super().handle_error(request, addr)


def lan_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try: s.connect(("192.0.2.1", 9)); return s.getsockname()[0]   # sends nothing
        except OSError: return None


def certificate(ip):
    d = os.path.join(BASE, "certs"); os.makedirs(d, exist_ok=True)
    crt, key = os.path.join(d, f"{ip}.crt"), os.path.join(d, f"{ip}.key")
    if not (os.path.exists(crt) and os.path.exists(key)
            and subprocess.run(["openssl", "x509", "-checkend", "86400", "-noout", "-in", crt], capture_output=True).returncode == 0):   # missing or expired
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-subj", "/CN=IAMF Player local",
                        "-addext", f"subjectAltName=IP:{ip},DNS:localhost", "-keyout", key, "-out", crt], check=True, capture_output=True)
        os.chmod(key, 0o600)
    return crt, key


def main():
    args, url = set(sys.argv[1:]), f"http://localhost:{HTTP_PORT}"
    # --lan, --usb and --mobile were needed in older versions: they are now the default.
    if args - {"--local", "--no-browser", "--lan", "--usb", "--mobile"}: sys.exit(__doc__)
    media, phones = os.path.join(BASE, "media"), "--local" not in args

    def browser():
        if "--no-browser" in args: return
        if sys.platform != "darwin" or subprocess.run(["open", "-a", "Google Chrome", url], capture_output=True).returncode: webbrowser.open(url)

    try: local = Server(("127.0.0.1", HTTP_PORT), Handler)
    except OSError:
        print(f"\n  Port {HTTP_PORT} is already in use: the player may already be running.\n"); browser(); sys.exit(1)
    try: unpack.prepare(media)
    except KeyboardInterrupt: sys.exit("\n  Interrupted.")
    threading.Thread(target=local.serve_forever, daemon=True).start()
    print(f"\n  This computer:      {url}")
    if phones:
        ip = lan_ip()
        try:
            if not ip: raise OSError("no network found")
            c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain(*certificate(ip))
            lan = Server((ip, HTTPS_PORT), Handler)
            lan.socket = c.wrap_socket(lan.socket, server_side=True, do_handshake_on_connect=False)
            threading.Thread(target=lan.serve_forever, daemon=True).start()
            print(f"  Phone, same Wi-Fi:  https://{ip}:{HTTPS_PORT}\n"
                  "                      Chrome warns that the connection is not private: Advanced > Proceed.\n"
                  "                      Anyone on this network can open it. To prevent this, start with --local.")
        except (OSError, subprocess.CalledProcessError) as e: print(f"  Phone, same Wi-Fi:  not available ({e})")
        try:
            if shutil.which("adb") and subprocess.run(["adb", "reverse", f"tcp:{HTTP_PORT}", f"tcp:{HTTP_PORT}"], capture_output=True, timeout=8).returncode == 0:
                print(f"  Android on USB:     {url}")
        except (OSError, subprocess.TimeoutExpired): pass
    print("\n  To stop: Ctrl+C or close this window.\n", flush=True)
    if phones: threading.Thread(target=unpack.prepare_mobile, args=(media,), daemon=True).start()
    browser()
    try: threading.Event().wait()
    except KeyboardInterrupt: pass


if __name__ == "__main__": main()
