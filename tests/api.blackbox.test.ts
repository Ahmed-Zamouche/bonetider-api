/**
 * Strict Black-Box HTTP API Test Suite for Bönetider API.
 *
 * Interacts ONLY via real HTTP requests (`fetch`) and inspects status codes, headers,
 * and raw payload bytes without importing internal encoders, decoders, or store classes.
 *
 * Can run against an isolated ephemeral HTTP instance (default) OR against any live URL:
 *   TEST_BASE_URL=http://127.0.0.1:3000 npm test
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { crc32 } from 'node:zlib';

const MONTH_OFFSETS = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];

function fmtMin(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

describe('Bönetider API — Black-Box HTTP Contract Tests', () => {
  let server: http.Server | null = null;
  let baseUrl = process.env.TEST_BASE_URL?.replace(/\/$/, '') ?? '';

  before(async () => {
    if (!baseUrl) {
      const { createApiApp } = await import('../server.ts');
      const app = createApiApp();
      server = http.createServer(app);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server!.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('serves honest, versioned metadata on /v1/manifest.json and /v1/cities.json', async () => {
    const mRes = await fetch(`${baseUrl}/v1/manifest.json`);
    assert.equal(mRes.status, 200);
    assert.equal(mRes.headers.get('x-api-version'), '1.0.0');
    assert.equal(mRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(mRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(mRes.headers.get('x-powered-by'), null);
    assert.ok(mRes.headers.get('etag'));

    const manifestText = await mRes.text();
    assert.match(mRes.headers.get('cache-control') ?? '', /must-revalidate/);
    assert.doesNotMatch(manifestText, /islamiska|ifis|2026/i);

    const manifest = JSON.parse(manifestText) as Record<string, unknown>;
    assert.equal(manifest.version, '1.0.0');
    assert.equal(manifest.official, false);
    assert.equal(manifest.perennial, true);
    assert.equal(manifest.daysInTable, 366);
    assert.equal(manifest.utcOffsetMinutes, 60);
    assert.equal(manifest.cityCount, 111);

    const cRes = await fetch(`${baseUrl}/v1/cities.json`);
    assert.equal(cRes.status, 200);
    const cities = (await cRes.json()) as Array<{ id: string; name: string }>;
    assert.equal(cities.length, 111);
    assert.ok(cities.some((c) => c.id === 'stockholm'));
    assert.ok(cities.some((c) => c.id === 'kiruna'));
    assert.ok(cities.some((c) => c.id === 'haparanda'));
  });

  it('serves valid SWPT v2 366-day binary payload with independent CRC-32 verification', async () => {
    const res = await fetch(`${baseUrl}/v1/stockholm.bin`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');

    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.byteLength, 16 + 366 * 12); // 4,408 bytes

    // Independent binary header check
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'SWPT');
    assert.equal(buf.readUInt8(4), 2); // version
    assert.equal(buf.readUInt8(5), 0); // scope = full perennial
    assert.equal(buf.readInt16LE(6), 60); // CET UTC+1
    assert.equal(buf.readUInt16LE(8), 366); // day count
    assert.equal(buf.readUInt16LE(10), 0x0003); // flags: DST+60 & Feb29
    const headerCrc = buf.readUInt32LE(12);
    const computedCrc = crc32(buf.subarray(16)) >>> 0;
    assert.equal(computedCrc, headerCrc);

    // Every day must be strictly monotonic and within 00:00..23:59 CET
    for (let d = 0; d < 366; d++) {
      const off = 16 + d * 12;
      const times = Array.from({ length: 6 }, (_, i) => buf.readUInt16LE(off + i * 2));
      for (let i = 0; i < 6; i++) {
        assert.ok(times[i] >= 0 && times[i] < 1440, `Out of range at day ${d} slot ${i}: ${times[i]}`);
      }
      for (let i = 0; i < 5; i++) {
        assert.ok(times[i] <= times[i + 1], `Non-monotonic at day ${d}: ${times.join(',')}`);
      }
    }

    // Verify DST-stripped continuity across March 28 -> March 29 and October 24 -> October 25
    const mar28Maghrib = buf.readUInt16LE(16 + (MONTH_OFFSETS[2] + 27) * 12 + 8);
    const mar29Maghrib = buf.readUInt16LE(16 + (MONTH_OFFSETS[2] + 28) * 12 + 8);
    assert.ok(
      Math.abs(mar29Maghrib - mar28Maghrib) <= 6,
      `Unexpected spring jump: ${mar28Maghrib} -> ${mar29Maghrib}`,
    );

    const oct24Maghrib = buf.readUInt16LE(16 + (MONTH_OFFSETS[9] + 23) * 12 + 8);
    const oct25Maghrib = buf.readUInt16LE(16 + (MONTH_OFFSETS[9] + 24) * 12 + 8);
    assert.ok(
      Math.abs(oct25Maghrib - oct24Maghrib) <= 6,
      `Unexpected autumn jump: ${oct24Maghrib} -> ${oct25Maghrib}`,
    );

    // Verify Feb 29 lies between Feb 28 and Mar 01
    const feb28Fajr = buf.readUInt16LE(16 + (MONTH_OFFSETS[1] + 27) * 12);
    const feb29Fajr = buf.readUInt16LE(16 + (MONTH_OFFSETS[1] + 28) * 12);
    const mar01Fajr = buf.readUInt16LE(16 + MONTH_OFFSETS[2] * 12);
    assert.ok(
      feb29Fajr >= Math.min(feb28Fajr, mar01Fajr) && feb29Fajr <= Math.max(feb28Fajr, mar01Fajr),
    );
  });

  it('guarantees 100% cross-format consistency across .bin, .csv, and .json for all 366 days', async () => {
    const [binRes, csvRes, jsonRes] = await Promise.all([
      fetch(`${baseUrl}/v1/stockholm.bin`),
      fetch(`${baseUrl}/v1/stockholm.csv`),
      fetch(`${baseUrl}/v1/stockholm.json`),
    ]);

    assert.equal(binRes.status, 200);
    assert.equal(csvRes.status, 200);
    assert.equal(jsonRes.status, 200);

    const binBuf = Buffer.from(await binRes.arrayBuffer());
    const csvText = await csvRes.text();
    const json = (await jsonRes.json()) as { months: string[][][] };

    assert.equal(Buffer.byteLength(csvText, 'utf8'), 366 * 36);
    const csvLines = csvText.trimEnd().split('\n');
    assert.equal(csvLines.length, 366);

    const jsonFlat = json.months.flat();
    assert.equal(jsonFlat.length, 366);

    for (let d = 0; d < 366; d++) {
      const off = 16 + d * 12;
      const binTimes = Array.from({ length: 6 }, (_, i) => fmtMin(binBuf.readUInt16LE(off + i * 2)));
      const csvTimes = csvLines[d].split(',');
      const jsonTimes = jsonFlat[d];

      assert.deepEqual(binTimes, csvTimes, `BIN vs CSV mismatch at day index ${d}`);
      assert.deepEqual(binTimes, jsonTimes, `BIN vs JSON mismatch at day index ${d}`);
    }
  });

  it('serves accurate monthly and single-day slices (including Feb 29 and CSV header option)', async () => {
    const febBinRes = await fetch(`${baseUrl}/v1/stockholm/02.bin`);
    assert.equal(febBinRes.status, 200);
    const febBuf = Buffer.from(await febBinRes.arrayBuffer());
    assert.equal(febBuf.byteLength, 16 + 29 * 12);
    assert.equal(febBuf.readUInt8(5), 2);
    assert.equal(febBuf.readUInt16LE(8), 29);

    const feb29JsonRes = await fetch(`${baseUrl}/v1/stockholm/02/29.json`);
    assert.equal(feb29JsonRes.status, 200);
    const feb29 = (await feb29JsonRes.json()) as { month: number; day: number; fajr: string };
    assert.equal(feb29.month, 2);
    assert.equal(feb29.day, 29);
    assert.match(feb29.fajr, /^\d{2}:\d{2}$/);

    const dayCsvRes = await fetch(`${baseUrl}/v1/stockholm/06/21.csv`);
    assert.equal(dayCsvRes.status, 200);
    const dayCsv = await dayCsvRes.text();
    assert.equal(Buffer.byteLength(dayCsv, 'utf8'), 36);

    const dayCsvHdrRes = await fetch(`${baseUrl}/v1/stockholm/06/21.csv?header=1`);
    assert.equal(dayCsvHdrRes.status, 200);
    const hdrLines = (await dayCsvHdrRes.text()).trimEnd().split('\n');
    assert.equal(hdrLines.length, 2);
    assert.equal(hdrLines[0], 'fajr,sunrise,dhuhr,asr,maghrib,isha');
    assert.equal(hdrLines[1], dayCsv.trimEnd());
  });

  it('supports conditional ETag 304 Not Modified, HEAD, and CORS OPTIONS', async () => {
    const first = await fetch(`${baseUrl}/v1/kiruna.bin`);
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.ok(etag);

    // Matching ETag -> 304 with empty body
    const notMod = await fetch(`${baseUrl}/v1/kiruna.bin`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(notMod.status, 304);
    assert.equal((await notMod.arrayBuffer()).byteLength, 0);

    // Stale ETag -> 200 with full body
    const stale = await fetch(`${baseUrl}/v1/kiruna.bin`, {
      headers: { 'If-None-Match': '"stale-etag"' },
    });
    assert.equal(stale.status, 200);
    assert.equal((await stale.arrayBuffer()).byteLength, 4408);

    // HEAD -> 200 with Content-Length header and empty body
    const head = await fetch(`${baseUrl}/v1/kiruna.bin`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '4408');
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    // OPTIONS -> 204 CORS preflight
    const opt = await fetch(`${baseUrl}/v1/kiruna.bin`, { method: 'OPTIONS' });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get('access-control-allow-origin'), '*');
  });

  it('rejects invalid cities, out-of-range dates, unsupported formats, and traversal attempts with 404', async () => {
    const invalidPaths = [
      '/v1/atlantis.bin',
      '/v1/STOCKHOLM.bin',
      '/v1/stockholm.xml',
      '/v1/stockholm.proto',
      '/v1/stockholm/00.bin',
      '/v1/stockholm/13.bin',
      '/v1/stockholm/02/30.json',
      '/v1/stockholm/04/31.csv',
      '/v1/..%2F..%2Fetc%2Fpasswd.bin',
      '/v1/..%2Fcities.json',
      '/v1/stockholm%00.bin',
    ];

    for (const p of invalidPaths) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 404, `Expected 404 for ${p}, got ${res.status}`);
      const ct = res.headers.get('content-type') ?? '';
      assert.ok(ct.includes('application/json'), `Expected JSON error body for ${p}`);
    }
  });
});
