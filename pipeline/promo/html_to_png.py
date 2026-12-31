"""python html_to_png.py page.html WIDTH HEIGHT out.png     draws a local HTML file in headless Chrome and saves it as an RGB PNG.
It uses cdp.py from the folder above."""
import functools, http.server, pathlib, sys, threading, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1])); sys.dont_write_bytecode = True
from cdp import Chrome, Tab
page, w, h, out = pathlib.Path(sys.argv[1]).resolve(), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(page.parent))); threading.Thread(target=srv.serve_forever, daemon=True).start()
ch = Chrome(); tab = Tab(ch, w, h, False, 1)
try:
    tab.navigate(f"http://127.0.0.1:{srv.server_port}/{page.name}")
    tab.evaluate("document.fonts.ready.then(()=>{document.documentElement.dataset.shotReady='1'}),true"); tab.wait_ready(); time.sleep(.5)
    im = tab.screenshot().convert("RGB")
finally: ch.close(); srv.shutdown()
im.save(out)
