import {
  BIN_UTC_OFFSET_CET,
  PERENNIAL_MONTH_DAYS,
  computeCrc32,
  encodeBinary,
  encodeFixedCsv,
  type PrayerDay,
} from '../../../../src/lib/ifisFormat';

interface AssetsFetcher {
  fetch(input: Request | string): Promise<Response>;
}

interface PagesContext {
  request: Request;
  env: {
    ASSETS: AssetsFetcher;
  };
  params: {
    city?: string | string[];
    month?: string | string[];
    day?: string | string[];
  };
}

interface MonthlyJsonAsset {
  month: number;
  days: PrayerDay[];
}

const API_VERSION = '1.0.0';
const CACHE_CONTROL = 'public, max-age=604800, s-maxage=31536000';
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'If-None-Match',
  'Access-Control-Expose-Headers': 'ETag, Cache-Control, Content-Length, X-API-Version',
  'X-API-Version': API_VERSION,
  'X-Content-Type-Options': 'nosniff',
};

function paramString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function jsonError(status: number, error: string, hint?: string): Response {
  return new Response(
    JSON.stringify(hint ? { error, hint } : { error }),
    {
      status,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

function notFound(): Response {
  return jsonError(
    404,
    'Not found',
    'Check /v1/manifest.json for available cities and perennial route formats.',
  );
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env, params } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: CORS_HEADERS,
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonError(405, 'Method not allowed');
  }

  const city = paramString(params.city);
  const rawMonth = paramString(params.month);
  const rawDayFile = paramString(params.day);

  if (!/^[a-z0-9-]+$/.test(city) || !/^\d{1,2}$/.test(rawMonth)) {
    return notFound();
  }

  const monthNum = Number(rawMonth);
  if (monthNum < 1 || monthNum > 12) {
    return notFound();
  }

  const dayMatch = /^(\d{1,2})\.(json|bin|csv)$/.exec(rawDayFile);
  if (!dayMatch) {
    return notFound();
  }

  const dayNum = Number(dayMatch[1]);
  const format = dayMatch[2] as 'json' | 'bin' | 'csv';
  const maxDay = PERENNIAL_MONTH_DAYS[monthNum] ?? 0;
  if (dayNum < 1 || dayNum > maxDay) {
    return notFound();
  }

  // Fetch the pre-built static monthly JSON asset directly from Cloudflare Pages storage
  const mm = String(monthNum).padStart(2, '0');
  const assetUrl = new URL(`/v1/${city}/${mm}.json`, request.url);
  const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString()));

  // Guard against Cloudflare Pages SPA fallback (which serves index.html with 200 for unknown cities)
  const assetType = assetRes.headers.get('content-type') ?? '';
  if (!assetRes.ok || !assetType.includes('application/json')) {
    return notFound();
  }

  let monthData: MonthlyJsonAsset;
  try {
    monthData = (await assetRes.json()) as MonthlyJsonAsset;
  } catch {
    return notFound();
  }

  const dayEntry = Array.isArray(monthData.days)
    ? monthData.days.find((d) => d.day === dayNum)
    : undefined;
  if (!dayEntry) {
    return notFound();
  }

  const reqUrl = new URL(request.url);
  const csvHeader = reqUrl.searchParams.get('header') === '1';

  let bodyBytes: Uint8Array;
  let contentType: string;

  if (format === 'json') {
    const jsonText = JSON.stringify({
      standardTimezone: 'CET (UTC+1)',
      utcOffsetMinutes: BIN_UTC_OFFSET_CET,
      month: monthNum,
      ...dayEntry,
    });
    bodyBytes = new TextEncoder().encode(jsonText);
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'bin') {
    bodyBytes = encodeBinary(255, [dayEntry]);
    contentType = 'application/octet-stream';
  } else {
    const csvText = encodeFixedCsv([dayEntry], csvHeader);
    bodyBytes = new TextEncoder().encode(csvText);
    contentType = 'text/csv; charset=utf-8';
  }

  const crcHex = computeCrc32(bodyBytes).toString(16).padStart(8, '0');
  const etag = `"swpt-${bodyBytes.byteLength}-${crcHex}"`;

  const responseHeaders: Record<string, string> = {
    ...CORS_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': CACHE_CONTROL,
    ETag: etag,
  };

  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.trim() === etag) {
    return new Response(null, { status: 304, headers: responseHeaders });
  }

  responseHeaders['Content-Length'] = String(bodyBytes.byteLength);

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: responseHeaders });
  }

  return new Response(new Uint8Array(bodyBytes), { status: 200, headers: responseHeaders });
}
