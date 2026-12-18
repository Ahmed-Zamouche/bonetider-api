import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { onRequest } from '../functions/v1/[city]/[month]/[day].ts';
import { TimetableStore } from '../server/ifisStore.ts';
import { decodeBinary } from '../src/lib/ifisFormat.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const store = new TimetableStore(path.resolve(__dirname, '../data'));

/** Simulates Cloudflare Pages env.ASSETS (including SPA HTML fallback for unknown files). */
function createMockAssets() {
  return {
    async fetch(input: Request | string): Promise<Response> {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const match = /^\/v1\/([a-z0-9-]+)\/(\d{2})\.json$/.exec(url.pathname);
      if (match) {
        const payload = store.getMonthlyPayload(match[1], Number(match[2]), 'json');
        if (payload) {
          return new Response(new Uint8Array(payload.body), {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          });
        }
      }
      // Simulate Cloudflare Pages SPA fallback returning index.html with 200 OK
      return new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    },
  };
}

function callSingleDay(
  city: string,
  month: string,
  day: string,
  options?: { method?: string; query?: string; headers?: Record<string, string> },
): Promise<Response> {
  const qs = options?.query ? `?${options.query}` : '';
  const req = new Request(`https://bonetider-api.pages.dev/v1/${city}/${month}/${day}${qs}`, {
    method: options?.method ?? 'GET',
    headers: options?.headers,
  });
  return onRequest({
    request: req,
    env: { ASSETS: createMockAssets() },
    params: { city, month, day },
  });
}

describe('Cloudflare Pages Single-Day Function (/v1/:city/:month/:day.*)', () => {
  it('matches Express server byte-for-byte for .json, .bin, and .csv (including Feb 29)', async () => {
    const cases: Array<[string, string, number, string, number]> = [
      ['stockholm', '06', 6, '21', 21],
      ['stockholm', '6', 6, '21', 21],
      ['kiruna', '02', 2, '29', 29],
    ];

    for (const [city, mmStr, mm, ddStr, dd] of cases) {
      for (const fmt of ['json', 'bin', 'csv'] as const) {
        const res = await callSingleDay(city, mmStr, `${ddStr}.${fmt}`);
        assert.equal(res.status, 200, `Expected 200 for ${city}/${mmStr}/${ddStr}.${fmt}`);

        const actual = Buffer.from(await res.arrayBuffer());
        const expected = store.getDailyPayload(city, mm, dd, fmt, false);
        assert.ok(expected);
        assert.deepEqual(actual, expected.body, `Payload mismatch for ${city}/${mmStr}/${ddStr}.${fmt}`);

        if (fmt === 'bin') {
          assert.equal(actual.byteLength, 28);
          const decoded = decodeBinary(new Uint8Array(actual));
          assert.equal(decoded.header.scope, 255);
          assert.equal(decoded.header.dayCount, 1);
          assert.equal(decoded.header.crcValid, true);
        }
      }
    }

    const csvWithHeader = await callSingleDay('stockholm', '06', '21.csv', { query: 'header=1' });
    assert.equal(csvWithHeader.status, 200);
    const text = await csvWithHeader.text();
    assert.ok(text.startsWith('fajr,sunrise,dhuhr,asr,maghrib,isha\n'));
  });

  it('supports ETag 304 Not Modified, HEAD, and CORS OPTIONS', async () => {
    const first = await callSingleDay('stockholm', '06', '21.json');
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.ok(etag);

    const notModified = await callSingleDay('stockholm', '06', '21.json', {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(notModified.status, 304);

    const head = await callSingleDay('stockholm', '06', '21.bin', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '28');
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    const opt = await callSingleDay('stockholm', '06', '21.json', { method: 'OPTIONS' });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get('access-control-allow-origin'), '*');
  });

  it('returns 404 JSON (never HTML) for unknown cities and invalid dates/formats', async () => {
    const invalidPaths: Array<[string, string, string]> = [
      ['not-a-city', '06', '21.json'],
      ['stockholm', '02', '30.json'],
      ['stockholm', '13', '01.json'],
      ['stockholm', '06', '21.xml'],
      ['../etc', '06', '21.json'],
    ];

    for (const [city, month, day] of invalidPaths) {
      const res = await callSingleDay(city, month, day);
      assert.equal(res.status, 404, `Expected 404 for ${city}/${month}/${day}`);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, 'Not found');
    }
  });
});
