import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TimetableStore, type CachedPayload } from './server/ifisStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = path.resolve(__dirname, 'data');

const store = new TimetableStore(DATA_DIR);

function sendCached(req: Request, res: Response, payload: CachedPayload | null): void {
  if (!payload) {
    res.status(404).json({
      error: 'Not found',
      hint: 'Check /v1/manifest.json for available cities and perennial route formats.',
    });
    return;
  }

  res.setHeader('Content-Type', payload.contentType);
  res.setHeader('Cache-Control', payload.cacheControl);
  res.setHeader('ETag', payload.etag);
  res.setHeader('X-API-Version', store.manifest.version);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'ETag, Cache-Control, Content-Length, X-API-Version');

  const ifNoneMatch = req.header('if-none-match');
  if (ifNoneMatch && ifNoneMatch.trim() === payload.etag) {
    res.status(304).end();
    return;
  }

  res.setHeader('Content-Length', String(payload.body.byteLength));
  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }
  res.status(200).send(payload.body);
}

function parseStrictCity(raw: string): string | null {
  if (!/^[a-z0-9-]+$/.test(raw)) return null;
  return store.cityMap.has(raw) ? raw : null;
}

function parseStrictInt(raw: string, min: number, max: number): number | null {
  if (!/^\d{1,2}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

function parseFormat(raw: string): 'json' | 'bin' | 'csv' | null {
  if (raw === 'json' || raw === 'bin' || raw === 'csv') return raw;
  return null;
}

function buildApiRouter(): express.Router {
  const router = express.Router();

  // CORS preflight for public read-only timetable endpoints
  router.use((req, res, next) => {
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'If-None-Match');
      res.status(204).end();
      return;
    }
    next();
  });

  // Dataset integrity audit (both /v1/audit.json for static parity and /api/validation)
  const sendAudit = (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(store.audit);
  };
  router.get('/api/validation', sendAudit);
  router.get('/v1/audit.json', sendAudit);

  // Metadata endpoints (must come before /v1/:cityFile)
  router.get('/v1/cities.json', (req, res) => {
    sendCached(req, res, store.getCitiesPayload());
  });

  router.get('/v1/manifest.json', (req, res) => {
    sendCached(req, res, store.getManifestPayload());
  });

  // Perennial full 366-day table: /v1/:city.(bin|csv|json)
  router.get('/v1/:cityFile', (req, res) => {
    const dotIdx = req.params.cityFile.lastIndexOf('.');
    if (dotIdx <= 0) {
      sendCached(req, res, null);
      return;
    }
    const city = parseStrictCity(req.params.cityFile.slice(0, dotIdx));
    const format = parseFormat(req.params.cityFile.slice(dotIdx + 1));
    if (city === null || format === null) {
      sendCached(req, res, null);
      return;
    }
    const csvHeader = req.query.header === '1';
    sendCached(req, res, store.getPerennialPayload(city, format, csvHeader));
  });

  // Perennial monthly slice: /v1/:city/:month.(bin|csv|json) (Feb has 29 days)
  router.get('/v1/:city/:monthFile', (req, res) => {
    const city = parseStrictCity(req.params.city);
    const dotIdx = req.params.monthFile.lastIndexOf('.');
    if (city === null || dotIdx <= 0) {
      sendCached(req, res, null);
      return;
    }
    const month = parseStrictInt(req.params.monthFile.slice(0, dotIdx), 1, 12);
    const format = parseFormat(req.params.monthFile.slice(dotIdx + 1));
    if (month === null || format === null) {
      sendCached(req, res, null);
      return;
    }
    const csvHeader = req.query.header === '1';
    sendCached(req, res, store.getMonthlyPayload(city, month, format, csvHeader));
  });

  // Perennial single-day slice: /v1/:city/:month/:day.(bin|csv|json)
  router.get('/v1/:city/:month/:dayFile', (req, res) => {
    const city = parseStrictCity(req.params.city);
    const month = parseStrictInt(req.params.month, 1, 12);
    const dotIdx = req.params.dayFile.lastIndexOf('.');
    if (city === null || month === null || dotIdx <= 0) {
      sendCached(req, res, null);
      return;
    }
    const day = parseStrictInt(req.params.dayFile.slice(0, dotIdx), 1, 31);
    const format = parseFormat(req.params.dayFile.slice(dotIdx + 1));
    if (day === null || format === null) {
      sendCached(req, res, null);
      return;
    }
    const csvHeader = req.query.header === '1';
    sendCached(req, res, store.getDailyPayload(city, month, day, format, csvHeader));
  });

  return router;
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(buildApiRouter());
  return app;
}

async function startServer(): Promise<void> {
  const app = createApiApp();

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Bönetider API listening on http://0.0.0.0:${PORT} (${store.cities.length} cities, perennial 366-day CET)`,
    );
  });
}

const isMainModule =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  startServer().catch((err) => {
    console.error('Failed to start Bönetider API server:', err);
    process.exit(1);
  });
}
