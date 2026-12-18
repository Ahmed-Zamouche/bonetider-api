/**
 * Copy-ready client integration snippets for Python, Node.js, C/C++, Kotlin, and cURL/static deploy.
 * Uses the yearless SWPT v2 366-day perennial format stored in fixed CET (UTC+1).
 * Clients add +60 minutes automatically whenever Europe/Stockholm is in summer time (CEST).
 */

export function buildPythonSnippet(origin: string, cityId: string): string {
  return `# Python 3.9+ (stdlib only — zero third-party packages)
# Fetches perennial 366-day SWPT v2 binary (4,408 B, fixed CET UTC+1) once.
# Automatically applies +60 min whenever Europe/Stockholm is in CEST for ANY year.

import struct
import urllib.request
import zlib
from datetime import datetime
from zoneinfo import ZoneInfo

URL = "${origin}/v1/${cityId}.bin"
PRAYERS = ("fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha")
MONTH_OFFSETS = (0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335)
SWEDEN_TZ = ZoneInfo("Europe/Stockholm")


def fetch_timetable(url: str = URL, etag: str | None = None) -> tuple[bytes | None, str | None]:
    headers = {"If-None-Match": etag} if etag else {}
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.read(), res.headers.get("ETag")
    except urllib.error.HTTPError as err:
        if err.code == 304:
            return None, etag
        raise


def validate_header(buf: bytes) -> tuple[int, int]:
    magic, version, scope, utc_off, day_count, _flags, crc = struct.unpack_from("<4sBBhHHI", buf, 0)
    if magic != b"SWPT" or version != 2:
        raise ValueError(f"Unsupported binary header: {magic!r} v{version}")
    if len(buf) != 16 + day_count * 12:
        raise ValueError("Payload size mismatch")
    if (zlib.crc32(buf[16:]) & 0xFFFFFFFF) != crc:
        raise ValueError("CRC-32 integrity check failed")
    return utc_off, day_count


def get_local_times(buf: bytes, dt: datetime) -> dict[str, str]:
    local_dt = dt.astimezone(SWEDEN_TZ)
    dst_add = 60 if local_dt.dst() else 0
    day_index = MONTH_OFFSETS[local_dt.month - 1] + (local_dt.day - 1)
    mins = struct.unpack_from("<6H", buf, 16 + day_index * 12)
    return {
        name: f"{((m + dst_add) % 1440) // 60:02d}:{(m + dst_add) % 60:02d}"
        for name, m in zip(PRAYERS, mins)
    }


if __name__ == "__main__":
    data, new_etag = fetch_timetable()
    if data:
        validate_header(data)
        now = datetime.now(SWEDEN_TZ)
        print(f"ETag={new_etag} | {now.date()}:", get_local_times(data, now))
`;
}

export function buildNodeSnippet(origin: string, cityId: string): string {
  return `// Node.js 20+ (built-in fetch + node:zlib — zero dependencies)
// Fetches perennial 366-day SWPT v2 binary (4,408 B, fixed CET UTC+1) once.
// Works for every year (including leap years) by indexing via MONTH_OFFSETS + DST check.

import { crc32 } from 'node:zlib';

const URL = '${origin}/v1/${cityId}.bin';
const PRAYERS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
const MONTH_OFFSETS = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];

export async function fetchTimetable(url = URL, etag = null) {
  const headers = etag ? { 'If-None-Match': etag } : {};
  const res = await fetch(url, { headers });
  if (res.status === 304) return { unchanged: true, etag, buffer: null };
  if (!res.ok) throw new Error(\`HTTP \${res.status} fetching \${url}\`);

  const buffer = Buffer.from(await res.arrayBuffer());
  validateBinary(buffer);
  return { unchanged: false, etag: res.headers.get('etag'), buffer };
}

export function validateBinary(buf) {
  if (buf.byteLength < 16) throw new Error('Payload too short');
  const magic = buf.subarray(0, 4).toString('ascii');
  const version = buf.readUInt8(4);
  const dayCount = buf.readUInt16LE(8);
  const expectedCrc = buf.readUInt32LE(12);

  if (magic !== 'SWPT' || version !== 2) throw new Error('Invalid SWPT v2 header');
  if (buf.byteLength !== 16 + dayCount * 12) throw new Error('Length mismatch');
  if ((crc32(buf.subarray(16)) >>> 0) !== expectedCrc) throw new Error('CRC-32 mismatch');
}

function isSwedenDst(date) {
  const tzName = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Stockholm',
    timeZoneName: 'shortOffset',
  }).format(date);
  return tzName.includes('GMT+2');
}

export function getLocalTimes(buf, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Stockholm',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const month = Number(parts.find((p) => p.type === 'month').value);
  const day = Number(parts.find((p) => p.type === 'day').value);

  const dstAdd = isSwedenDst(date) ? 60 : 0;
  const offset = 16 + (MONTH_OFFSETS[month - 1] + (day - 1)) * 12;
  const out = {};
  for (let i = 0; i < 6; i++) {
    const m = (buf.readUInt16LE(offset + i * 2) + dstAdd) % 1440;
    out[PRAYERS[i]] = \`\${String(Math.floor(m / 60)).padStart(2, '0')}:\${String(m % 60).padStart(2, '0')}\`;
  }
  return out;
}

const { buffer, etag } = await fetchTimetable();
console.log({ etag, today: getLocalTimes(buffer) });
`;
}

export function buildCppSnippet(origin: string, cityId: string): string {
  return `// C / C++ (ESP32 / STM32 / POSIX) — Perennial SWPT v2 Binary Reader
// Fetch ONCE (4,408 B, 366 days in fixed CET UTC+1) -> works every year forever.
// Automatically applies +60 min whenever tm_isdst > 0 under SWEDEN_TZ.

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include <string.h>
#include <time.h>

static const char* SWPT_URL  = "${origin}/v1/${cityId}.bin";
static const char* SWEDEN_TZ = "CET-1CEST,M3.5.0,M10.5.0/3";

// Leap-safe 366-day perennial month base offsets (Feb always has 29 slots)
static const uint16_t SWPT_MONTH_OFFSETS[12] = {
  0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335
};

typedef struct __attribute__((packed)) {
  char     magic[4];         // "SWPT"
  uint8_t  version;          // 2 (perennial 366-day CET)
  uint8_t  scope;            // 0 = full 366-day table, 1..12 = month, 255 = single day
  int16_t  utc_offset_min;   // +60 (CET, UTC+1)
  uint16_t day_count;        // 366 for perennial table
  uint16_t flags;            // bit 0: +60 min in DST, bit 1: includes Feb 29
  uint32_t crc32;            // IEEE 802.3 CRC-32 over bytes 16..end
} swpt_header_t;

typedef struct __attribute__((packed)) {
  uint16_t fajr;
  uint16_t sunrise;
  uint16_t dhuhr;
  uint16_t asr;
  uint16_t maghrib;
  uint16_t isha;
} swpt_day_t;

static uint32_t swpt_crc32(const uint8_t* data, size_t len) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < len; i++) {
    crc ^= data[i];
    for (int b = 0; b < 8; b++) {
      crc = (crc & 1u) ? (crc >> 1) ^ 0xEDB88320u : (crc >> 1);
    }
  }
  return ~crc;
}

bool swpt_validate(const uint8_t* buf, size_t len) {
  if (len < sizeof(swpt_header_t)) return false;
  const swpt_header_t* hdr = (const swpt_header_t*)buf;
  if (memcmp(hdr->magic, "SWPT", 4) != 0 || hdr->version != 2) return false;
  if (len != sizeof(swpt_header_t) + (size_t)hdr->day_count * sizeof(swpt_day_t)) return false;
  return swpt_crc32(buf + sizeof(swpt_header_t), len - sizeof(swpt_header_t)) == hdr->crc32;
}

// O(1) lookup for any calendar date in local Swedish time (handles leap years & DST)
bool swpt_get_local_day(const uint8_t* buf, const struct tm* local_now, swpt_day_t* out) {
  const swpt_header_t* hdr = (const swpt_header_t*)buf;
  if (local_now->tm_mon < 0 || local_now->tm_mon > 11 || local_now->tm_mday < 1) return false;

  uint16_t idx = SWPT_MONTH_OFFSETS[local_now->tm_mon] + (uint16_t)(local_now->tm_mday - 1);
  if (idx >= hdr->day_count) return false;

  memcpy(out, buf + sizeof(swpt_header_t) + (size_t)idx * sizeof(swpt_day_t), sizeof(swpt_day_t));
  uint16_t dst_add = (local_now->tm_isdst > 0) ? 60u : 0u;
  out->fajr    += dst_add;
  out->sunrise += dst_add;
  out->dhuhr   += dst_add;
  out->asr     += dst_add;
  out->maghrib += dst_add;
  out->isha    += dst_add;
  return true;
}

void swpt_init_sweden_tz(void) {
  setenv("TZ", SWEDEN_TZ, 1);
  tzset();
}
`;
}

export function buildKotlinSnippet(origin: string, cityId: string): string {
  return `// Kotlin (Android / JVM) — Perennial SWPT v2 Binary Client
// - Fetches 4,408 B once per city (366 days in fixed CET UTC+1)
// - Validates HTTP 2xx + CRC-32 before atomic write (tmp -> rename)
// - Computes local Swedish wall time for ANY year via ZoneId("Europe/Stockholm")

import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.readRawBytes
import io.ktor.http.HttpStatusCode
import io.ktor.http.isSuccess
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.zip.CRC32

private const val PERENNIAL_BIN_URL = "${origin}/v1/${cityId}.bin"
private val MONTH_OFFSETS = intArrayOf(0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335)
private val SWEDEN_ZONE: ZoneId = ZoneId.of("Europe/Stockholm")

data class PrayerMinutes(
    val fajr: Int,
    val sunrise: Int,
    val dhuhr: Int,
    val asr: Int,
    val maghrib: Int,
    val isha: Int,
)

suspend fun syncPerennialBinary(client: HttpClient, cacheFile: File, etag: String?): String? {
    val response = client.get(PERENNIAL_BIN_URL) {
        if (!etag.isNullOrBlank()) header("If-None-Match", etag)
    }
    if (response.status == HttpStatusCode.NotModified) return etag
    if (!response.status.isSuccess()) return null

    val bytes = response.readRawBytes()
    require(validateSwptV2(bytes)) { "Corrupt SWPT v2 binary payload" }

    val tmp = File(cacheFile.parentFile, "\${cacheFile.name}.tmp")
    tmp.writeBytes(bytes)
    tmp.renameTo(cacheFile)
    return response.headers["ETag"]
}

fun validateSwptV2(bytes: ByteArray): Boolean {
    if (bytes.size < 16) return false
    val magic = String(bytes, 0, 4, Charsets.US_ASCII)
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val version = bb.get(4).toInt() and 0xFF
    val dayCount = bb.getShort(8).toInt() and 0xFFFF
    val expectedCrc = bb.getInt(12).toLong() and 0xFFFFFFFFL
    if (magic != "SWPT" || version != 2 || bytes.size != 16 + dayCount * 12) return false

    val crc = CRC32().apply { update(bytes, 16, bytes.size - 16) }.value
    return crc == expectedCrc
}

fun readLocalDay(bytes: ByteArray, date: LocalDate): PrayerMinutes {
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val dayIndex = MONTH_OFFSETS[date.monthValue - 1] + (date.dayOfMonth - 1)
    val off = 16 + dayIndex * 12
    val midday = date.atTime(12, 0).atZone(SWEDEN_ZONE).toInstant()
    val dstAdd = if (SWEDEN_ZONE.rules.isDaylightSavings(midday)) 60 else 0

    return PrayerMinutes(
        fajr = (bb.getShort(off).toInt() and 0xFFFF) + dstAdd,
        sunrise = (bb.getShort(off + 2).toInt() and 0xFFFF) + dstAdd,
        dhuhr = (bb.getShort(off + 4).toInt() and 0xFFFF) + dstAdd,
        asr = (bb.getShort(off + 6).toInt() and 0xFFFF) + dstAdd,
        maghrib = (bb.getShort(off + 8).toInt() and 0xFFFF) + dstAdd,
        isha = (bb.getShort(off + 10).toInt() and 0xFFFF) + dstAdd,
    )
}

fun formatHhMm(totalMinutes: Int): String =
    String.format(Locale.ROOT, "%02d:%02d", (totalMinutes % 1440) / 60, totalMinutes % 60)
`;
}

export function buildCurlAndDeploySnippet(
  origin: string,
  activePath: string,
  etag: string | null,
): string {
  const etagValue = etag ?? '"replace-with-etag"';
  return `# 1. Fetch active perennial endpoint and inspect immutable caching headers
curl -i "${origin}${activePath}"

# 2. Verify 304 Not Modified conditional caching (0 payload bytes on wire)
curl -i -H 'If-None-Match: ${etagValue}' "${origin}${activePath}"

# 3. Build BOTH the dark-mode console UI and all 4,333 static /v1/* API files into ./dist
npm run build:pages

# 4a. Deploy combined UI + API to Cloudflare Pages ($0 egress, no credit card required)
npx wrangler pages deploy dist --project-name bonetider-api

# 4b. Or export API files only (./dist-static) and sync to a Cloudflare R2 bucket
npm run export-static
rclone sync dist-static r2:bonetider-api --transfers 32 --fast-list
`;
}
