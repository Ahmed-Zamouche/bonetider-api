/**
 * Static bundle exporter for Cloudflare Pages, Cloudflare R2, or static Firebase Hosting.
 * Emits the exact same yearless perennial URL tree as server.ts.
 *
 * Usage:
 *   npm run export-static                    -> API files only in ./dist-static
 *   npm run build:pages                      -> Web console + API files merged in ./dist
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TimetableStore } from '../server/ifisStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');

function parseArgs(argv: string[]): { outDir: string; merge: boolean } {
  let outRel = 'dist-static';
  let merge = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outRel = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--merge') {
      merge = true;
    }
  }
  const resolved = path.resolve(ROOT, outRel);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) {
    throw new Error(`Refusing to export outside project root: ${resolved}`);
  }
  return { outDir: resolved, merge };
}

const { outDir: OUT_DIR, merge: MERGE_MODE } = parseArgs(process.argv.slice(2));
const store = new TimetableStore(DATA_DIR);

if (store.audit.issueCount > 0) {
  console.error(`Refusing to export static bundle: ${store.audit.issueCount} validation issue(s) detected.`);
  for (const issue of store.audit.issues) {
    console.error(`  [${issue.severity}] ${issue.location}: ${issue.message}`);
  }
  process.exit(1);
}

if (!MERGE_MODE) {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
} else {
  // In merge mode (e.g. dist/ after vite build), only refresh dist/v1 before writing
  fs.rmSync(path.join(OUT_DIR, 'v1'), { recursive: true, force: true });
}
fs.mkdirSync(OUT_DIR, { recursive: true });

let fileCount = 0;
let totalBytes = 0;

function writeFile(relPath: string, body: Buffer): void {
  const target = path.resolve(OUT_DIR, relPath);
  if (!target.startsWith(OUT_DIR + path.sep)) {
    throw new Error(`Refusing to write outside ${OUT_DIR}: ${target}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body);
  fileCount += 1;
  totalBytes += body.byteLength;
}

writeFile('v1/cities.json', store.getCitiesPayload().body);
writeFile('v1/manifest.json', store.getManifestPayload().body);
writeFile('v1/audit.json', Buffer.from(JSON.stringify(store.audit, null, 2), 'utf8'));

const cfHeaders = `/v1/manifest.json
  Cache-Control: public, max-age=0, must-revalidate
  Access-Control-Allow-Origin: *
  X-API-Version: ${store.manifest.version}

/v1/audit.json
  Cache-Control: public, max-age=0, must-revalidate
  Access-Control-Allow-Origin: *

/v1/cities.json
  Cache-Control: public, max-age=3600, s-maxage=86400
  Access-Control-Allow-Origin: *
  X-API-Version: ${store.manifest.version}

/v1/*
  Cache-Control: public, max-age=604800, s-maxage=31536000
  Access-Control-Allow-Origin: *
  X-API-Version: ${store.manifest.version}
  X-Content-Type-Options: nosniff
`;
writeFile('_headers', Buffer.from(cfHeaders, 'utf8'));

for (const city of store.cities) {
  for (const fmt of ['json', 'bin', 'csv'] as const) {
    const perennial = store.getPerennialPayload(city.id, fmt);
    if (perennial) {
      writeFile(`v1/${city.id}.${fmt}`, perennial.body);
    }
    for (let month = 1; month <= 12; month++) {
      const monthly = store.getMonthlyPayload(city.id, month, fmt);
      if (monthly) {
        const mm = String(month).padStart(2, '0');
        writeFile(`v1/${city.id}/${mm}.${fmt}`, monthly.body);
      }
    }
  }
}

const relOut = path.relative(ROOT, OUT_DIR) || '.';
console.log(
  `Exported ${fileCount.toLocaleString()} static API files (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) to ./${relOut}${MERGE_MODE ? ' (merged with web console)' : ''}`,
);
console.log(`Dataset SHA-256: ${store.audit.datasetSha256}`);
