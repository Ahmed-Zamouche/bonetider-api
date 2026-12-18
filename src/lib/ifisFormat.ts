/**
 * Pure TypeScript encoders, decoders, and specs for perennial (yearless) Swedish prayer timetables.
 * All times are stored in fixed Standard Time (CET, UTC+1) across a 366-day leap-safe calendar
 * (including Feb 29) so a single file works for every year forever.
 * Clients simply add +60 minutes when Europe/Stockholm is in daylight saving time (CEST).
 */

export interface CityEntry {
  id: string;
  name: string;
}

export interface PrayerDay {
  day: number;
  fajr: string;
  sunrise: string;
  dhuhr: string;
  asr: string;
  maghrib: string;
  isha: string;
}

export interface PrayerMonth {
  month: number;
  days: PrayerDay[];
}

export interface PerennialJsonPayload {
  schemaVersion: number;
  city: string;
  name: string;
  standardTimezone: string;
  utcOffsetMinutes: number;
  dstRule: string;
  daysInTable: number;
  /** 12 months (Feb always has 29 entries), each day is [fajr, sunrise, dhuhr, asr, maghrib, isha] in CET (UTC+1) */
  months: string[][][];
}

export interface DecodedBinaryHeader {
  magic: string;
  version: number;
  scope: number; // 0 = full 366-day year, 1..12 = month, 255 = single day
  utcOffsetMinutes: number; // +60 for CET (UTC+1)
  dayCount: number;
  flags: number;
  crc32: number;
  computedCrc32: number;
  crcValid: boolean;
  byteLength: number;
}

export interface DecodedBinaryDay {
  index: number;
  minutes: [number, number, number, number, number, number];
  formattedCet: [string, string, string, string, string, string];
  formattedCest: [string, string, string, string, string, string];
}

export const BIN_MAGIC = 'SWPT';
export const BIN_VERSION = 2;
export const BIN_HEADER_BYTES = 16;
export const BIN_BYTES_PER_DAY = 12; // 6 prayers * uint16 LE
export const BIN_UTC_OFFSET_CET = 60; // Standard Swedish time (UTC+1)
export const BIN_FLAG_ADD_60_FOR_DST = 0x0001;
export const BIN_FLAG_INCLUDES_FEB29 = 0x0002;
export const BIN_FLAGS_DEFAULT = BIN_FLAG_ADD_60_FOR_DST | BIN_FLAG_INCLUDES_FEB29;
export const CSV_BYTES_PER_DAY = 36; // "HH:MM,HH:MM,HH:MM,HH:MM,HH:MM,HH:MM\n"

/** Fixed 366-day perennial month lengths (Feb always has 29 days). */
export const PERENNIAL_MONTH_DAYS = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** O(1) day-of-table base offset for each month (1..12 -> index 0..11) in the 366-day perennial table. */
export const PERENNIAL_MONTH_OFFSETS = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335] as const;

export const PRAYER_NAMES = [
  'fajr',
  'sunrise',
  'dhuhr',
  'asr',
  'maghrib',
  'isha',
] as const;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Standard IEEE 802.3 CRC-32 matching zlib / ESP-IDF esp_rom_crc32_le. */
export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function perennialDaysInMonth(month: number): number {
  return PERENNIAL_MONTH_DAYS[month] ?? 0;
}

/** Converts (month 1..12, day 1..31) to a deterministic 0..365 index in the 366-day table. */
export function perennialDayIndex(month: number, day: number): number {
  return (PERENNIAL_MONTH_OFFSETS[month - 1] ?? 0) + (day - 1);
}

/** Converts a 0..365 perennial index back to { month (1..12), day (1..31) }. */
export function indexToPerennialMonthDay(index: number): { month: number; day: number } {
  for (let m = 12; m >= 1; m--) {
    const start = PERENNIAL_MONTH_OFFSETS[m - 1];
    if (index >= start) {
      return { month: m, day: index - start + 1 };
    }
  }
  return { month: 1, day: 1 };
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function formatMinutes(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  return totalMinutes >= 1440 ? `${hh}:${mm}+1` : `${hh}:${mm}`;
}

export function dayToMinutesTuple(day: PrayerDay): [number, number, number, number, number, number] {
  const raw = [
    day.fajr,
    day.sunrise,
    day.dhuhr,
    day.asr,
    day.maghrib,
    day.isha,
  ].map((t) => {
    const mins = parseTimeToMinutes(t);
    if (mins === null) {
      throw new Error(`Invalid prayer time "${t}" on day ${day.day}`);
    }
    return mins;
  });

  if (raw[5] < raw[4]) {
    raw[5] += 1440;
  }

  return raw as [number, number, number, number, number, number];
}

/**
 * Encodes PrayerDay records (in fixed CET UTC+1) into SWPT v2 packed uint16 LE binary.
 * Scope: 0 = full 366-day perennial table, 1..12 = month, 255 = single day.
 */
export function encodeBinary(scope: number, days: PrayerDay[]): Uint8Array {
  const bodyLength = days.length * BIN_BYTES_PER_DAY;
  const buffer = new Uint8Array(BIN_HEADER_BYTES + bodyLength);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  let offset = BIN_HEADER_BYTES;
  for (const day of days) {
    const mins = dayToMinutesTuple(day);
    for (let i = 0; i < 6; i++) {
      view.setUint16(offset, mins[i], true);
      offset += 2;
    }
  }

  const crc = computeCrc32(buffer.subarray(BIN_HEADER_BYTES));

  // 16-byte SWPT v2 header
  buffer[0] = BIN_MAGIC.charCodeAt(0);
  buffer[1] = BIN_MAGIC.charCodeAt(1);
  buffer[2] = BIN_MAGIC.charCodeAt(2);
  buffer[3] = BIN_MAGIC.charCodeAt(3);
  view.setUint8(4, BIN_VERSION);
  view.setUint8(5, scope & 0xff);
  view.setInt16(6, BIN_UTC_OFFSET_CET, true);
  view.setUint16(8, days.length, true);
  view.setUint16(10, BIN_FLAGS_DEFAULT, true);
  view.setUint32(12, crc, true);

  return buffer;
}

/** Decodes an SWPT v2 `.bin` payload and validates magic bytes, length, and CRC-32 checksum. */
export function decodeBinary(bytes: Uint8Array): {
  header: DecodedBinaryHeader;
  days: DecodedBinaryDay[];
} {
  if (bytes.length < BIN_HEADER_BYTES) {
    throw new Error(`Binary payload too small (${bytes.length} bytes)`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const version = view.getUint8(4);
  const scope = view.getUint8(5);
  const utcOffsetMinutes = view.getInt16(6, true);
  const dayCount = view.getUint16(8, true);
  const flags = view.getUint16(10, true);
  const crc32 = view.getUint32(12, true);

  const expectedLength = BIN_HEADER_BYTES + dayCount * BIN_BYTES_PER_DAY;
  if (bytes.length !== expectedLength) {
    throw new Error(`Payload length mismatch: got ${bytes.length} bytes, expected ${expectedLength}`);
  }

  const computedCrc32 = computeCrc32(bytes.subarray(BIN_HEADER_BYTES));
  const days: DecodedBinaryDay[] = [];

  for (let d = 0; d < dayCount; d++) {
    const base = BIN_HEADER_BYTES + d * BIN_BYTES_PER_DAY;
    const mins: [number, number, number, number, number, number] = [
      view.getUint16(base, true),
      view.getUint16(base + 2, true),
      view.getUint16(base + 4, true),
      view.getUint16(base + 6, true),
      view.getUint16(base + 8, true),
      view.getUint16(base + 10, true),
    ];
    days.push({
      index: d,
      minutes: mins,
      formattedCet: [
        formatMinutes(mins[0]),
        formatMinutes(mins[1]),
        formatMinutes(mins[2]),
        formatMinutes(mins[3]),
        formatMinutes(mins[4]),
        formatMinutes(mins[5]),
      ],
      formattedCest: [
        formatMinutes(mins[0] + 60),
        formatMinutes(mins[1] + 60),
        formatMinutes(mins[2] + 60),
        formatMinutes(mins[3] + 60),
        formatMinutes(mins[4] + 60),
        formatMinutes(mins[5] + 60),
      ],
    });
  }

  return {
    header: {
      magic,
      version,
      scope,
      utcOffsetMinutes,
      dayCount,
      flags,
      crc32,
      computedCrc32,
      crcValid: magic === BIN_MAGIC && version === BIN_VERSION && crc32 === computedCrc32,
      byteLength: bytes.length,
    },
    days,
  };
}

/**
 * Encodes PrayerDay records (fixed CET UTC+1) into strictly fixed-width 36-byte CSV lines:
 * "HH:MM,HH:MM,HH:MM,HH:MM,HH:MM,HH:MM\n" (O(1) seekable at dayIndex * 36).
 */
export function encodeFixedCsv(days: PrayerDay[], includeHeader = false): string {
  const lines: string[] = [];
  if (includeHeader) {
    lines.push('fajr,sunrise,dhuhr,asr,maghrib,isha');
  }
  for (const day of days) {
    lines.push(
      `${day.fajr},${day.sunrise},${day.dhuhr},${day.asr},${day.maghrib},${day.isha}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export function buildPerennialJson(
  city: CityEntry,
  months: PrayerMonth[],
): PerennialJsonPayload {
  const daysInTable = months.reduce((sum, m) => sum + m.days.length, 0);
  return {
    schemaVersion: BIN_VERSION,
    city: city.id,
    name: city.name,
    standardTimezone: 'CET (UTC+1)',
    utcOffsetMinutes: BIN_UTC_OFFSET_CET,
    dstRule: 'CET-1CEST,M3.5.0,M10.5.0/3 (+60 min during CEST)',
    daysInTable,
    months: months.map((m) =>
      m.days.map((d) => [d.fajr, d.sunrise, d.dhuhr, d.asr, d.maghrib, d.isha]),
    ),
  };
}
