import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

function devAnalyticsPlugin(): Plugin {
  // MCB_DASHBOARD_SNAPSHOT previews an unpublished local bundle (e.g. calibration runs) without touching results/published.
  const snapshot = path.resolve(process.env.MCB_DASHBOARD_SNAPSHOT ?? path.join(import.meta.dirname, '../results/published/dashboard-data.json'));
  const endpoint = '/__mcb_snapshot.json';
  return {
    name: 'dev-analytics-data',
    apply: 'serve',
    configureServer(server) {
      // Serve only the already-redacted public snapshot, not the raw results tree.
      server.middlewares.use(endpoint, (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        try {
          const content = fs.readFileSync(snapshot);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(req.method === 'HEAD' ? undefined : content);
        } catch {
          res.statusCode = 404;
          res.end('Dashboard snapshot not found');
        }
      });
    },
    transformIndexHtml(html) {
      // Respect explicit snapshot URLs (e.g. a separate historical view).
      if (!fs.existsSync(snapshot) || html.includes('window.__MCB_DATA_URL__')) return html;
      return html.replace('</head>', `<script>window.__MCB_DATA_URL__=${JSON.stringify(endpoint)};</script></head>`);
    },
  };
}

function caseEvidencePlugin(): Plugin {
  // Local-only per-case inputs/outputs (results/analytics is git-ignored). Never bundled.
  const directory = path.resolve(import.meta.dirname, '../results/analytics/case-evidence');
  const prefix = '/__mcb_cases/';
  return {
    name: 'case-evidence',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(prefix, (req, res, next) => {
        if (req.method !== 'GET') return next();
        const name = (req.url ?? '').replace(/^\//, '').split('?')[0];
        if (!/^(index|[0-9a-f]{20})\.json$/.test(name)) { res.statusCode = 400; res.end('Bad request'); return; }
        const file = path.join(directory, name);
        if (!fs.existsSync(file)) { res.statusCode = 404; res.end('Case evidence not built'); return; }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), viteSingleFile(), devAnalyticsPlugin(), caseEvidencePlugin()],
  build: {
    target: 'esnext',
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 100000000,
    cssCodeSplit: false,
    outDir: 'dist',
  },
});
