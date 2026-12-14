"""Loopback-only read-only dashboard. Never executes workloads."""
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
from pathlib import Path
import re

ROOT=Path(__file__).resolve().parent
LIMIT=2_000_000
ASSETS={"/":("index.html","text/html; charset=utf-8"),"/app.js":("app.js","text/javascript; charset=utf-8"),
        "/style.css":("style.css","text/css; charset=utf-8"),"/history.json":("history.json","application/json")}

def reports(root=ROOT):
    directory=root/"results/raw"
    if directory.is_symlink() or directory.parent.is_symlink():
        return []
    out=[]
    for path in sorted(directory.glob("*.json"),reverse=True)[:500]:
        try:
            if path.is_symlink() or not re.fullmatch(r"[a-f0-9]{32}\.json",path.name) or path.stat().st_size>LIMIT:
                continue
            data=json.loads(path.read_text())
            if (isinstance(data,dict) and data.get("schema")=="inference-efficiency-run/v1"
                and data.get("run_id")==path.stem and data.get("status") in ("observed","blocked","failed")
                and isinstance(data.get("metrics"),dict)):
                # Only fields defined by the lab report contract. No file paths or arbitrary payloads.
                out.append({k:data[k] for k in ("schema","run_id","created_at","campaign","variant","runtime",
                    "workload","scope","identity_verified","comparable","status","host","memory_before",
                    "memory_after","metrics","reason","identity","timeline","allocations","phases","pending_request","cleanup_complete","inference_exercised","serving_authorized","generation","native_stages","native_exit","native_diagnostics","requested_prompt_tokens","effective_config","prefill_strategy","prefill_chunks","experiment_profile","mapping_warning_recovery","preflight_memory","memory_policy","reclaim_observation","headroom_observation","sweep_id","sweep_trial","qualification","qualification_reason","bundle_verification") if k in data})
        except (OSError,ValueError,TypeError):
            continue
    return out

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") not in ("127.0.0.1:8765","localhost:8765"):
            self.send_error(403)
            return
        if self.path=="/api/runs":
            body=json.dumps(reports(),allow_nan=False).encode()
            kind="application/json"
        elif self.path=="/api/cross-hardware":
            from cross_hardware_view import reports as cross_reports
            body=json.dumps(cross_reports(),allow_nan=False).encode()
            kind="application/json"
        elif self.path=="/api/campaign":
            body=(ROOT/"campaign.json").read_bytes()
            kind="application/json"
        elif self.path in ASSETS:
            name,kind=ASSETS[self.path]
            body=(ROOT/"ui"/name).read_bytes()
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type",kind)
        self.send_header("Content-Length",str(len(body)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'")
        self.end_headers()
        self.wfile.write(body)

def main():
    with ThreadingHTTPServer(("127.0.0.1",8765),Handler) as server:
        print("Read-only dashboard: http://127.0.0.1:8765",flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

if __name__=="__main__":
    main()
