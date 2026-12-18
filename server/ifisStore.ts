import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BIN_BYTES_PER_DAY,
  BIN_HEADER_BYTES,
  BIN_MAGIC,
  BIN_UTC_OFFSET_CET,
  BIN_VERSION,
  CSV_BYTES_PER_DAY,
  PERENNIAL_MONTH_DAYS,
  PERENNIAL_MONTH_OFFSETS,
  buildPerennialJson,
  encodeBinary,
  encodeFixedCsv,
  formatMinutes,
  parseTimeToMinutes,
  type CityEntry,
  type PrayerDay,
  type PrayerMonth,
} from '../src/lib/ifisFormat.ts';

export interface CachedPayload {
  body: Buffer;
  contentType: string;
  etag: string;
  cacheControl: string;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  location: string;
  message: string;
}

export interface ContinuitySpotCheck {
  cityId: string;
  cityName: string;
  springBefore: { date: string; maghribCet: string; ishaCet: string } | null;
  springAfter: { date: string; maghribCet: string; ishaCet: string } | null;
  autumnBefore: { date: string; maghribCet: string; ishaCet: string } | null;
  autumnAfter: { date: string; maghribCet: string; ishaCet: string } | null;
  feb28: { fajr: string; maghrib: string } | null;
  feb29Synthesized: { fajr: string; maghrib: string } | null;
  mar01: { fajr: string; maghrib: string } | null;
  verified: boolean;
}

export interface SummerExtremeCheck {
  cityId: string;
  cityName: string;
  date: string;
  fajrCet: string;
  maghribCet: string;
  ishaCet: string;
  fajrCest: string;
  ishaCest: string;
}

export interface DatasetAuditReport {
  perennial: true;
  standardTimezone: string;
  utcOffsetMinutes: number;
  daysPerCity: number;
  cityCount: number;
  cityFilesVerified: number;
  totalDailyRecords: number;
  earliestFajrCet: { city: string; date: string; time: string } | null;
  latestIshaCet: { city: string; date: string; time: string } | null;
  issueCount: number;
  issues: ValidationIssue[];
  datasetSha256: string;
  continuityCheck: ContinuitySpotCheck | null;
  summerExtremes: SummerExtremeCheck[];
  sizeSummary: {
    perennialBinBytes: number;
    monthlyBin31Bytes: number;
    perennialCsvBytes: number;
    monthlyCsv31Bytes: number;
    samplePerennialJsonBytes: number;
    estimatedStaticFiles: number;
  };
}

export interface ManifestPayload {
  version: string;
  perennial: boolean;
  official: boolean;
  maintainer: string;
  disclaimer: string;
  standardTimezone: string;
  utcOffsetMinutes: number;
  dstRule: string;
  daysInTable: number;
  cityCount: number;
  datasetSha256: string;
  formats: string[];
  binarySpec: {
    magic: string;
    version: number;
    headerBytes: number;
    bytesPerDay: number;
    endianness: 'little';
    checksum: 'crc32-ieee';
    monthOffsets: readonly number[];
    fields: string[];
    dstNote: string;
  };
  csvSpec: {
    headerless: boolean;
    bytesPerDay: number;
    lineFormat: string;
  };
  endpoints: Record<string, string>;
}

interface StoredCityFile {
  city: string;
  name: string;
  standardTimezone: string;
  utcOffsetMinutes: number;
  months: PrayerMonth[];
}

const IMMUTABLE_CACHE = 'public, max-age=604800, s-maxage=31536000';
const METADATA_CACHE = 'public, max-age=3600, s-maxage=86400';
const MANIFEST_CACHE = 'public, max-age=0, must-revalidate';

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makePayload(body: Buffer, contentType: string, cacheControl: string): CachedPayload {
  return {
    body,
    contentType,
    etag: `"${sha256Hex(body).slice(0, 20)}"`,
    cacheControl,
  };
}

function resolveInside(baseDir: string, ...segments: string[]): string {
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, ...segments);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Path traversal blocked: ${resolved}`);
  }
  return resolved;
}

export class TimetableStore {
  readonly dataDir: string;
  readonly cities: CityEntry[];
  readonly cityMap: Map<string, CityEntry>;
  /** cityId -> 12 perennial PrayerMonth entries (366 days total, fixed CET UTC+1) */
  private readonly timetables: Map<string, PrayerMonth[]>;
  private readonly cache = new Map<string, CachedPayload>();
  readonly audit: DatasetAuditReport;
  readonly manifest: ManifestPayload;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.cities = [];
    this.cityMap = new Map();
    this.timetables = new Map();

    const citiesPath = resolveInside(this.dataDir, 'cities.json');
    if (!fs.existsSync(citiesPath)) {
      throw new Error(`Missing cities.json at ${citiesPath}`);
    }

    const rawCities = JSON.parse(fs.readFileSync(citiesPath, 'utf8')) as unknown;
    if (!Array.isArray(rawCities)) {
      throw new Error('cities.json must be an array');
    }

    for (const item of rawCities) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as CityEntry).id === 'string' &&
        typeof (item as CityEntry).name === 'string' &&
        /^[a-z0-9-]+$/.test((item as CityEntry).id)
      ) {
        const entry: CityEntry = {
          id: (item as CityEntry).id,
          name: (item as CityEntry).name,
        };
        this.cities.push(entry);
        this.cityMap.set(entry.id, entry);
      }
    }

    const issues: ValidationIssue[] = [];
    let cityFilesVerified = 0;
    let totalDailyRecords = 0;
    let earliestFajr: { city: string; date: string; time: string; mins: number } | null = null;
    let latestIsha: { city: string; date: string; time: string; mins: number } | null = null;
    const masterHash = crypto.createHash('sha256');
    masterHash.update(JSON.stringify(this.cities));

    for (const city of this.cities) {
      const cityFile = resolveInside(this.dataDir, 'cities', `${city.id}.json`);
      if (!fs.existsSync(cityFile)) {
        issues.push({
          severity: 'error',
          location: city.id,
          message: 'Missing perennial city timetable file',
        });
        continue;
      }

      const rawText = fs.readFileSync(cityFile, 'utf8');
      masterHash.update(rawText);
      const parsed = JSON.parse(rawText) as StoredCityFile;
      cityFilesVerified += 1;

      const months = Array.isArray(parsed.months) ? parsed.months : [];
      if (months.length !== 12) {
        issues.push({
          severity: 'error',
          location: city.id,
          message: `Expected 12 months, got ${months.length}`,
        });
        continue;
      }

      for (const m of months) {
        const expected = PERENNIAL_MONTH_DAYS[m.month];
        if (!Array.isArray(m.days) || m.days.length !== expected) {
          issues.push({
            severity: 'error',
            location: `${city.id}/${m.month}`,
            message: `Expected ${expected} perennial days, got ${m.days?.length ?? 0}`,
          });
          continue;
        }

        for (const d of m.days) {
          totalDailyRecords += 1;
          const times = [d.fajr, d.sunrise, d.dhuhr, d.asr, d.maghrib, d.isha];
          const mins = times.map(parseTimeToMinutes);
          if (mins.some((v) => v === null)) {
            issues.push({
              severity: 'error',
              location: `${city.id}/${m.month}/${d.day}`,
              message: `Invalid CET time in ${JSON.stringify(times)}`,
            });
            continue;
          }
          const numeric = mins as number[];
          for (let i = 0; i < 5; i++) {
            if (numeric[i] > numeric[i + 1]) {
              issues.push({
                severity: 'warning',
                location: `${city.id}/${m.month}/${d.day}`,
                message: `Non-monotonic CET times at slot ${i}`,
              });
            }
          }

          const mmdd = `${String(m.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
          if (!earliestFajr || numeric[0] < earliestFajr.mins) {
            earliestFajr = { city: city.name, date: mmdd, time: d.fajr, mins: numeric[0] };
          }
          if (!latestIsha || numeric[5] > latestIsha.mins) {
            latestIsha = { city: city.name, date: mmdd, time: d.isha, mins: numeric[5] };
          }
        }
      }

      this.timetables.set(city.id, months);
    }

    const datasetSha256 = masterHash.digest('hex');
    const continuityCheck = this.runContinuitySpotCheck('stockholm');
    const summerExtremes = this.collectSummerExtremes();

    const sampleCity = this.cities[0];
    const sampleJson = sampleCity
      ? this.getPerennialPayload(sampleCity.id, 'json')?.body.byteLength ?? 0
      : 0;
    const sampleBin = sampleCity
      ? this.getPerennialPayload(sampleCity.id, 'bin')?.body.byteLength ?? 0
      : 0;
    const sampleCsv = sampleCity
      ? this.getPerennialPayload(sampleCity.id, 'csv')?.body.byteLength ?? 0
      : 0;

    this.audit = {
      perennial: true,
      standardTimezone: 'CET (UTC+1)',
      utcOffsetMinutes: BIN_UTC_OFFSET_CET,
      daysPerCity: 366,
      cityCount: this.cities.length,
      cityFilesVerified,
      totalDailyRecords,
      earliestFajrCet: earliestFajr
        ? { city: earliestFajr.city, date: earliestFajr.date, time: earliestFajr.time }
        : null,
      latestIshaCet: latestIsha
        ? { city: latestIsha.city, date: latestIsha.date, time: latestIsha.time }
        : null,
      issueCount: issues.length,
      issues: issues.slice(0, 50),
      datasetSha256,
      continuityCheck,
      summerExtremes,
      sizeSummary: {
        perennialBinBytes: sampleBin,
        monthlyBin31Bytes: BIN_HEADER_BYTES + 31 * BIN_BYTES_PER_DAY,
        perennialCsvBytes: sampleCsv,
        monthlyCsv31Bytes: 31 * CSV_BYTES_PER_DAY,
        samplePerennialJsonBytes: sampleJson,
        estimatedStaticFiles: this.cities.length * (3 + 36) + 2,
      },
    };

    this.manifest = {
      version: '1.0.0',
      perennial: true,
      official: false,
      maintainer: 'Unofficial community timetable mirror (Bönetider API)',
      disclaimer:
        'Unofficial scraped timetable cache for Swedish cities normalized to fixed CET (UTC+1) across 366 days. Not affiliated with, endorsed by, or maintained by any religious organization.',
      standardTimezone: 'CET (UTC+1)',
      utcOffsetMinutes: BIN_UTC_OFFSET_CET,
      dstRule: 'CET-1CEST,M3.5.0,M10.5.0/3 (add +60 min when local Swedish DST is active)',
      daysInTable: 366,
      cityCount: this.cities.length,
      datasetSha256,
      formats: ['json', 'bin', 'csv'],
      binarySpec: {
        magic: BIN_MAGIC,
        version: BIN_VERSION,
        headerBytes: BIN_HEADER_BYTES,
        bytesPerDay: BIN_BYTES_PER_DAY,
        endianness: 'little',
        checksum: 'crc32-ieee',
        monthOffsets: PERENNIAL_MONTH_OFFSETS,
        fields: ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'],
        dstNote:
          'All uint16 values are fixed CET (UTC+1) minutes since midnight. Add +60 minutes when Europe/Stockholm is in CEST.',
      },
      csvSpec: {
        headerless: true,
        bytesPerDay: CSV_BYTES_PER_DAY,
        lineFormat: 'HH:MM,HH:MM,HH:MM,HH:MM,HH:MM,HH:MM\\n',
      },
      endpoints: {
        cities: '/v1/cities.json',
        manifest: '/v1/manifest.json',
        perennialJson: '/v1/{city}.json',
        perennialBin: '/v1/{city}.bin',
        perennialCsv: '/v1/{city}.csv',
        monthlyJson: '/v1/{city}/{month}.json',
        monthlyBin: '/v1/{city}/{month}.bin',
        monthlyCsv: '/v1/{city}/{month}.csv',
        dailyJson: '/v1/{city}/{month}/{day}.json',
        dailyBin: '/v1/{city}/{month}/{day}.bin',
        dailyCsv: '/v1/{city}/{month}/{day}.csv',
      },
    };
  }

  private runContinuitySpotCheck(cityId: string): ContinuitySpotCheck | null {
    const city = this.cityMap.get(cityId);
    const months = this.timetables.get(cityId);
    if (!city || !months) return null;

    const feb = months[1]?.days ?? [];
    const mar = months[2]?.days ?? [];
    const oct = months[9]?.days ?? [];

    const sb = mar.find((d) => d.day === 28);
    const sa = mar.find((d) => d.day === 29);
    const ab = oct.find((d) => d.day === 24);
    const aa = oct.find((d) => d.day === 25);

    const springDelta =
      sb && sa
        ? Math.abs((parseTimeToMinutes(sa.maghrib) ?? 0) - (parseTimeToMinutes(sb.maghrib) ?? 0))
        : 999;
    const autumnDelta =
      ab && aa
        ? Math.abs((parseTimeToMinutes(aa.maghrib) ?? 0) - (parseTimeToMinutes(ab.maghrib) ?? 0))
        : 999;

    const feb28 = feb.find((d) => d.day === 28);
    const feb29 = feb.find((d) => d.day === 29);
    const mar01 = mar.find((d) => d.day === 1);

    return {
      cityId: city.id,
      cityName: city.name,
      springBefore: sb ? { date: '03-28', maghribCet: sb.maghrib, ishaCet: sb.isha } : null,
      springAfter: sa ? { date: '03-29', maghribCet: sa.maghrib, ishaCet: sa.isha } : null,
      autumnBefore: ab ? { date: '10-24', maghribCet: ab.maghrib, ishaCet: ab.isha } : null,
      autumnAfter: aa ? { date: '10-25', maghribCet: aa.maghrib, ishaCet: aa.isha } : null,
      feb28: feb28 ? { fajr: feb28.fajr, maghrib: feb28.maghrib } : null,
      feb29Synthesized: feb29 ? { fajr: feb29.fajr, maghrib: feb29.maghrib } : null,
      mar01: mar01 ? { fajr: mar01.fajr, maghrib: mar01.maghrib } : null,
      verified: springDelta <= 10 && autumnDelta <= 10 && Boolean(feb29),
    };
  }

  private collectSummerExtremes(): SummerExtremeCheck[] {
    const targets = ['kiruna', 'haparanda', 'boden', 'umea', 'stockholm', 'malmo'];
    const results: SummerExtremeCheck[] = [];

    for (const id of targets) {
      const city = this.cityMap.get(id);
      const months = this.timetables.get(id);
      if (!city || !months) continue;
      const june21 = months[5]?.days.find((d) => d.day === 21);
      if (june21) {
        const fajrCest = formatMinutes((parseTimeToMinutes(june21.fajr) ?? 0) + 60);
        const ishaCest = formatMinutes((parseTimeToMinutes(june21.isha) ?? 0) + 60);
        results.push({
          cityId: city.id,
          cityName: city.name,
          date: '06-21',
          fajrCet: june21.fajr,
          maghribCet: june21.maghrib,
          ishaCet: june21.isha,
          fajrCest,
          ishaCest,
        });
      }
    }
    return results;
  }

  private memoize(key: string, producer: () => CachedPayload | null): CachedPayload | null {
    const hit = this.cache.get(key);
    if (hit) return hit;
    const built = producer();
    if (built) {
      this.cache.set(key, built);
    }
    return built;
  }

  getCitiesPayload(): CachedPayload {
    return this.memoize('cities', () =>
      makePayload(
        Buffer.from(JSON.stringify(this.cities), 'utf8'),
        'application/json; charset=utf-8',
        METADATA_CACHE,
      ),
    )!;
  }

  getManifestPayload(): CachedPayload {
    return this.memoize('manifest', () =>
      makePayload(
        Buffer.from(JSON.stringify(this.manifest, null, 2), 'utf8'),
        'application/json; charset=utf-8',
        MANIFEST_CACHE,
      ),
    )!;
  }

  getMonthData(cityId: string, month: number): PrayerMonth | null {
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    const months = this.timetables.get(cityId);
    if (!months) return null;
    return months[month - 1] ?? null;
  }

  getCityMonths(cityId: string): PrayerMonth[] | null {
    return this.timetables.get(cityId) ?? null;
  }

  getPerennialPayload(
    cityId: string,
    format: 'json' | 'bin' | 'csv',
    csvHeader = false,
  ): CachedPayload | null {
    const cacheKey = `p:${cityId}:${format}:${csvHeader ? 1 : 0}`;
    return this.memoize(cacheKey, () => {
      const city = this.cityMap.get(cityId);
      const months = this.getCityMonths(cityId);
      if (!city || !months) return null;
      const allDays: PrayerDay[] = months.flatMap((m) => m.days);

      if (format === 'json') {
        const json = buildPerennialJson(city, months);
        return makePayload(
          Buffer.from(JSON.stringify(json), 'utf8'),
          'application/json; charset=utf-8',
          IMMUTABLE_CACHE,
        );
      }
      if (format === 'bin') {
        const bytes = encodeBinary(0, allDays);
        return makePayload(
          Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          'application/octet-stream',
          IMMUTABLE_CACHE,
        );
      }
      return makePayload(
        Buffer.from(encodeFixedCsv(allDays, csvHeader), 'utf8'),
        'text/csv; charset=utf-8',
        IMMUTABLE_CACHE,
      );
    });
  }

  getMonthlyPayload(
    cityId: string,
    month: number,
    format: 'json' | 'bin' | 'csv',
    csvHeader = false,
  ): CachedPayload | null {
    const cacheKey = `m:${cityId}:${month}:${format}:${csvHeader ? 1 : 0}`;
    return this.memoize(cacheKey, () => {
      const monthData = this.getMonthData(cityId, month);
      if (!monthData) return null;

      if (format === 'json') {
        return makePayload(
          Buffer.from(
            JSON.stringify({
              standardTimezone: 'CET (UTC+1)',
              utcOffsetMinutes: BIN_UTC_OFFSET_CET,
              ...monthData,
            }),
            'utf8',
          ),
          'application/json; charset=utf-8',
          IMMUTABLE_CACHE,
        );
      }
      if (format === 'bin') {
        const bytes = encodeBinary(month, monthData.days);
        return makePayload(
          Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          'application/octet-stream',
          IMMUTABLE_CACHE,
        );
      }
      return makePayload(
        Buffer.from(encodeFixedCsv(monthData.days, csvHeader), 'utf8'),
        'text/csv; charset=utf-8',
        IMMUTABLE_CACHE,
      );
    });
  }

  getDailyPayload(
    cityId: string,
    month: number,
    day: number,
    format: 'json' | 'bin' | 'csv',
    csvHeader = false,
  ): CachedPayload | null {
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    const cacheKey = `d:${cityId}:${month}:${day}:${format}:${csvHeader ? 1 : 0}`;
    return this.memoize(cacheKey, () => {
      const monthData = this.getMonthData(cityId, month);
      if (!monthData) return null;
      const dayEntry = monthData.days.find((d) => d.day === day);
      if (!dayEntry) return null;

      if (format === 'json') {
        return makePayload(
          Buffer.from(
            JSON.stringify({
              standardTimezone: 'CET (UTC+1)',
              utcOffsetMinutes: BIN_UTC_OFFSET_CET,
              month,
              ...dayEntry,
            }),
            'utf8',
          ),
          'application/json; charset=utf-8',
          IMMUTABLE_CACHE,
        );
      }
      if (format === 'bin') {
        const bytes = encodeBinary(255, [dayEntry]);
        return makePayload(
          Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          'application/octet-stream',
          IMMUTABLE_CACHE,
        );
      }
      return makePayload(
        Buffer.from(encodeFixedCsv([dayEntry], csvHeader), 'utf8'),
        'text/csv; charset=utf-8',
        IMMUTABLE_CACHE,
      );
    });
  }
}
