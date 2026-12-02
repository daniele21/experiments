// Own only the Vite instance started by this demo. Existing servers are untouched.
import { fileURLToPath } from "node:url";

const UI_ROOT = fileURLToPath(new URL(".", import.meta.url));
const CONFIG = fileURLToPath(new URL("./vite.config.js", import.meta.url));

export function localDemoUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)
      || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw Error("Use a loopback UI origin, for example http://127.0.0.1:5173");
  }
  return url;
}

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
  const url = localDemoUrl(value);
  const existing = await probeUi(url, fetcher);
  if (existing !== null) {
    log("Reusing benchmark UI:", url.origin);
    return { url, runs: existing, owned: false, close: async () => {} };
  }
  if (url.protocol !== "http:") throw Error("Automatic Vite startup supports HTTP only");
  const port = Number(url.port || 80);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  log("Starting temporary benchmark UI:", url.origin);
  const server = await createVite({
    root: UI_ROOT, configFile: CONFIG, logLevel: "warn",
    server: { host, port, strictPort: true, open: false, watch: null },
  });
  let closing;
  const close = () => closing ??= Promise.resolve().then(() => server.close());
  try {
    await server.listen();
    const runs = await probeUi(url, fetcher);
    if (runs === null) throw Error("Temporary benchmark UI did not become reachable");
    return { url, runs, owned: true, close };
  } catch (error) {
    await close();
    throw error;
  }
}
