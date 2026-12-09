// Own only the Vite instance started by this demo. Existing servers are untouched.
import { fileURLToPath } from "node:url";
import { localOrigin } from "../../../packages/demo-director/src/contract.ts";
import { acquireApplication } from "../../../packages/demo-director/src/runtime.ts";

const UI_ROOT = fileURLToPath(new URL(".", import.meta.url));
const CONFIG = fileURLToPath(new URL("./vite.config.js", import.meta.url));

export const localDemoUrl = localOrigin;

export async function probeUi(url, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(new URL("/api/runs", url), {
      signal: AbortSignal.timeout(3000), redirect: "error", cache: "no-store",
      headers: { Connection: "close" }, // avoid reusing a stale socket after owned-server shutdown
    });
  } catch (error) {
    // Refusal means no listener. Timeouts, TLS errors, and other failures do
    // not authorize starting a second server or replacing an existing one.
    if (error.cause?.code === "ECONNREFUSED") return null;
    throw Error("Cannot reach benchmark UI at " + url.origin + ": " + error.message, { cause: error });
  }
  if (!response.ok) throw Error("Port already in use, but benchmark API returned HTTP " + response.status);
  let payload;
  try { payload = await response.json(); }
  catch { throw Error("Port already in use by a service without the benchmark API"); }
  if (!Array.isArray(payload?.runs)) throw Error("Port already in use by a service without the benchmark API");
  return payload;
}

export async function acquireDemoUi(value, {
  fetcher = fetch,
  createVite = async options => (await import("vite")).createServer(options),
  log = console.log,
} = {}) {
  const acquired = await acquireApplication(value, {
    probe: url => probeUi(url, fetcher),
    start: async url => {
      log("Starting temporary benchmark UI:", url.origin);
      return createVite({
        root: UI_ROOT, configFile: CONFIG, logLevel: "warn",
        server: { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80), strictPort: true, open: false, watch: null },
      });
    },
  });
  if(!acquired.owned)log("Reusing benchmark UI:",acquired.url.origin);
  return {url:acquired.url,runs:acquired.data,owned:acquired.owned,close:acquired.close};
}
