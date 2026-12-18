import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BIN_BYTES_PER_DAY,
  BIN_FLAGS_DEFAULT,
  BIN_HEADER_BYTES,
  BIN_MAGIC,
  BIN_UTC_OFFSET_CET,
  BIN_VERSION,
  CSV_BYTES_PER_DAY,
  computeCrc32,
  decodeBinary,
  encodeBinary,
  encodeFixedCsv,
  formatMinutes,
  indexToPerennialMonthDay,
  parseTimeToMinutes,
  perennialDayIndex,
  perennialDaysInMonth,
  type PrayerDay,
} from '../src/lib/ifisFormat.ts';

describe('SWPT v2 Format Unit Tests', () => {
  it('computes standard IEEE 802.3 CRC-32 test vector', () => {
    const input = new TextEncoder().encode('123456789');
    assert.equal(computeCrc32(input), 0xcbf43926);
  });

  it('parses and formats HH:MM time strings including +1 day rollover', () => {
    assert.equal(parseTimeToMinutes('00:00'), 0);
    assert.equal(parseTimeToMinutes('05:30'), 330);
    assert.equal(parseTimeToMinutes('23:59'), 1439);
    assert.equal(parseTimeToMinutes('24:00'), null);
    assert.equal(parseTimeToMinutes('12:60'), null);
    assert.equal(parseTimeToMinutes('invalid'), null);

    assert.equal(formatMinutes(59), '00:59');
    assert.equal(formatMinutes(1358), '22:38');
    assert.equal(formatMinutes(1465), '00:25+1');
  });

  it('maps perennial 366-day calendar dates bijectively with Feb 29 support', () => {
    assert.equal(perennialDaysInMonth(2), 29);
    assert.equal(perennialDayIndex(1, 1), 0);
    assert.equal(perennialDayIndex(2, 28), 58);
    assert.equal(perennialDayIndex(2, 29), 59);
    assert.equal(perennialDayIndex(3, 1), 60);
    assert.equal(perennialDayIndex(12, 31), 365);

    let total = 0;
    for (let m = 1; m <= 12; m++) {
      const days = perennialDaysInMonth(m);
      for (let d = 1; d <= days; d++) {
        const idx = perennialDayIndex(m, d);
        assert.equal(idx, total);
        assert.deepEqual(indexToPerennialMonthDay(idx), { month: m, day: d });
        total += 1;
      }
    }
    assert.equal(total, 366);
  });

  it('round-trips SWPT v2 binary encoding and detects single-bit corruption', () => {
    const sampleDays: PrayerDay[] = [
      { day: 1, fajr: '05:45', sunrise: '08:44', dhuhr: '12:01', asr: '13:20', maghrib: '15:18', isha: '17:38' },
      { day: 2, fajr: '00:59', sunrise: '02:16', dhuhr: '11:46', asr: '16:37', maghrib: '21:16', isha: '22:10' },
    ];

    const encoded = encodeBinary(0, sampleDays);
    assert.equal(encoded.byteLength, BIN_HEADER_BYTES + sampleDays.length * BIN_BYTES_PER_DAY);

    const decoded = decodeBinary(encoded);
    assert.equal(decoded.header.magic, BIN_MAGIC);
    assert.equal(decoded.header.version, BIN_VERSION);
    assert.equal(decoded.header.scope, 0);
    assert.equal(decoded.header.utcOffsetMinutes, BIN_UTC_OFFSET_CET);
    assert.equal(decoded.header.dayCount, 2);
    assert.equal(decoded.header.flags, BIN_FLAGS_DEFAULT);
    assert.equal(decoded.header.crcValid, true);
    assert.deepEqual(decoded.days[0].formattedCet, ['05:45', '08:44', '12:01', '13:20', '15:18', '17:38']);
    assert.deepEqual(decoded.days[0].formattedCest, ['06:45', '09:44', '13:01', '14:20', '16:18', '18:38']);
    assert.deepEqual(decoded.days[1].formattedCet, ['00:59', '02:16', '11:46', '16:37', '21:16', '22:10']);

    // Flip 1 bit in payload body -> CRC-32 must fail
    const corrupted = new Uint8Array(encoded);
    corrupted[BIN_HEADER_BYTES + 3] ^= 0x01;
    const decodedBad = decodeBinary(corrupted);
    assert.equal(decodedBad.header.crcValid, false);
  });

  it('rejects truncated binary payloads', () => {
    assert.throws(() => decodeBinary(new Uint8Array(8)), /too small/i);
    const valid = encodeBinary(255, [
      { day: 1, fajr: '05:00', sunrise: '06:30', dhuhr: '12:00', asr: '15:00', maghrib: '18:00', isha: '19:30' },
    ]);
    assert.throws(() => decodeBinary(valid.subarray(0, valid.length - 2)), /length mismatch/i);
  });

  it('encodes strictly fixed-width 36-byte CSV rows', () => {
    const days: PrayerDay[] = [
      { day: 1, fajr: '05:45', sunrise: '08:44', dhuhr: '12:01', asr: '13:20', maghrib: '15:18', isha: '17:38' },
      { day: 2, fajr: '05:44', sunrise: '08:43', dhuhr: '12:02', asr: '13:21', maghrib: '15:19', isha: '17:39' },
    ];
    const csv = encodeFixedCsv(days, false);
    assert.equal(Buffer.byteLength(csv, 'utf8'), days.length * CSV_BYTES_PER_DAY);
    assert.equal(csv.slice(CSV_BYTES_PER_DAY, CSV_BYTES_PER_DAY * 2), '05:44,08:43,12:02,13:21,15:19,17:39\n');

    const withHeader = encodeFixedCsv(days, true);
    assert.ok(withHeader.startsWith('fajr,sunrise,dhuhr,asr,maghrib,isha\n'));
  });
});
