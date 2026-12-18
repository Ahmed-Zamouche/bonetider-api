import { useMemo, useState } from 'react';
import {
  BIN_BYTES_PER_DAY,
  BIN_HEADER_BYTES,
  CSV_BYTES_PER_DAY,
  PRAYER_NAMES,
  decodeBinary,
  indexToPerennialMonthDay,
} from '../lib/ifisFormat.ts';

interface PayloadInspectorProps {
  format: 'bin' | 'csv' | 'json';
  rawBytes: Uint8Array | null;
  rawText: string | null;
  loading: boolean;
  error: string | null;
}

function toHexByte(b: number): string {
  return b.toString(16).padStart(2, '0');
}

function buildHexLines(bytes: Uint8Array, startOffset: number, maxBytes: number): string[] {
  const slice = bytes.subarray(startOffset, Math.min(bytes.length, startOffset + maxBytes));
  const lines: string[] = [];
  for (let i = 0; i < slice.length; i += 16) {
    const addr = (startOffset + i).toString(16).padStart(4, '0');
    const chunk = slice.subarray(i, Math.min(slice.length, i + 16));
    const hexParts: string[] = [];
    let ascii = '';
    for (let j = 0; j < 16; j++) {
      if (j < chunk.length) {
        const b = chunk[j];
        hexParts.push(toHexByte(b));
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
        ascii += ' ';
      }
    }
    const left = hexParts.slice(0, 8).join(' ');
    const right = hexParts.slice(8).join(' ');
    lines.push(`0x${addr}  ${left}  ${right}  |${ascii}|`);
  }
  return lines;
}

export function PayloadInspector({
  format,
  rawBytes,
  rawText,
  loading,
  error,
}: PayloadInspectorProps) {
  const [inspectDayIdx, setInspectDayIdx] = useState<number>(172); // June 21 in 366-day table

  const decodedBin = useMemo(() => {
    if (format !== 'bin' || !rawBytes) return null;
    try {
      return { ok: true as const, data: decodeBinary(rawBytes) };
    } catch (err) {
      return { ok: false as const, message: err instanceof Error ? err.message : 'Decode failed' };
    }
  }, [format, rawBytes]);

  if (loading) {
    return (
      <div
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-3"
        aria-busy="true"
      >
        <div className="h-4 w-48 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
        <div className="h-4 w-full bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
        <div className="h-4 w-5/6 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
        <div className="h-32 w-full bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/70 rounded-lg p-6">
        <p className="text-sm font-semibold text-red-700 dark:text-red-400">Request failed</p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{error}</p>
      </div>
    );
  }

  if (format === 'bin' && rawBytes && decodedBin) {
    if (!decodedBin.ok) {
      return (
        <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/70 rounded-lg p-6">
          <p className="text-sm font-semibold text-red-700 dark:text-red-400">Binary decode error</p>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{decodedBin.message}</p>
        </div>
      );
    }

    const { header, days } = decodedBin.data;
    const safeDayIdx = Math.min(inspectDayIdx, Math.max(0, days.length - 1));
    const activeDay = days[safeDayIdx];
    const dayByteOffset = BIN_HEADER_BYTES + safeDayIdx * BIN_BYTES_PER_DAY;
    const scopeLabel =
      header.scope === 0
        ? '0 (Perennial 366d)'
        : header.scope === 255
          ? '255 (Single Day)'
          : `${header.scope} (Month ${header.scope})`;

    const perennialDate = header.scope === 0 ? indexToPerennialMonthDay(safeDayIdx) : null;
    const dateLabel = perennialDate
      ? `${String(perennialDate.month).padStart(2, '0')}-${String(perennialDate.day).padStart(2, '0')}`
      : `Day ${safeDayIdx + 1}`;

    const headerHex = buildHexLines(rawBytes, 0, 16);
    const bodyHex = buildHexLines(rawBytes, dayByteOffset, Math.min(192, rawBytes.length - dayByteOffset));

    return (
      <div className="space-y-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Decoded 16-Byte SWPT v2 Header
            </h3>
            <span
              className={`text-xs font-mono font-medium ${
                header.crcValid
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {header.crcValid ? 'CRC-32 Verified' : 'CRC-32 Mismatch'}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Magic & Version</p>
              <p className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                {header.magic} / v{header.version}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Scope & Base TZ</p>
              <p className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                {scopeLabel} · UTC+{header.utcOffsetMinutes / 60}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Records & Size</p>
              <p className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                {header.dayCount} days · {header.byteLength.toLocaleString()} B
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">IEEE CRC-32</p>
              <p className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                0x{header.crc32.toString(16).padStart(8, '0')}
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                O(1) Record Seek Preview — {dateLabel}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                offset = 16 + ({safeDayIdx} × 12) = {dayByteOffset} (0x
                {dayByteOffset.toString(16).padStart(4, '0')})
              </p>
            </div>
            {days.length > 1 && (
              <label className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                <span className="whitespace-nowrap">Index (0–{days.length - 1})</span>
                <input
                  type="range"
                  min={0}
                  max={days.length - 1}
                  value={safeDayIdx}
                  onChange={(e) => setInspectDayIdx(Number(e.target.value))}
                  className="w-32 accent-sky-700 dark:accent-sky-400"
                />
                <input
                  type="number"
                  min={0}
                  max={days.length - 1}
                  value={safeDayIdx}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isNaN(v)) {
                      setInspectDayIdx(Math.max(0, Math.min(days.length - 1, v)));
                    }
                  }}
                  className="w-16 px-2 py-1 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded font-mono text-xs text-right text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </label>
            )}
          </div>

          {activeDay && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-5 font-medium">Prayer</th>
                    <th className="py-2.5 px-5 font-medium text-right">Byte Offset</th>
                    <th className="py-2.5 px-5 font-medium text-right">uint16 (LE)</th>
                    <th className="py-2.5 px-5 font-medium text-right">Raw Bytes</th>
                    <th className="py-2.5 px-5 font-medium text-right">Stored CET (UTC+1)</th>
                    <th className="py-2.5 px-5 font-medium text-right">If DST (+60m CEST)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                  {PRAYER_NAMES.map((name, idx) => {
                    const mins = activeDay.minutes[idx];
                    const off = dayByteOffset + idx * 2;
                    const lo = rawBytes[off];
                    const hi = rawBytes[off + 1];
                    return (
                      <tr key={name} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-5 font-medium text-slate-800 dark:text-slate-200 capitalize">
                          {name}
                        </td>
                        <td className="py-2 px-5 text-right font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          +{off}
                        </td>
                        <td className="py-2 px-5 text-right font-mono text-xs text-slate-900 dark:text-slate-200 tabular-nums">
                          {mins} min
                        </td>
                        <td className="py-2 px-5 text-right font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          {toHexByte(lo)} {toHexByte(hi)}
                        </td>
                        <td className="py-2 px-5 text-right font-mono text-sm font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                          {activeDay.formattedCet[idx]}
                        </td>
                        <td className="py-2 px-5 text-right font-mono text-sm font-medium text-sky-800 dark:text-sky-400 tabular-nums">
                          {activeDay.formattedCest[idx]}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Raw Hex Dump</h3>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Header (0x0000) + Window from 0x{dayByteOffset.toString(16).padStart(4, '0')}
            </span>
          </div>
          <pre className="p-5 overflow-x-auto text-xs leading-6 font-mono text-slate-800 dark:text-slate-200 bg-slate-50/60 dark:bg-slate-950/70 tabular-nums">
            {[...headerHex, '---', ...bodyHex].join('\n')}
          </pre>
        </div>
      </div>
    );
  }

  if (format === 'csv' && rawText !== null) {
    const lines = rawText.trimEnd().split('\n');
    const previewLines = lines.slice(0, 40);
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Fixed-Width CSV Response ({CSV_BYTES_PER_DAY} bytes/line · CET UTC+1)
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Showing {previewLines.length} of {lines.length} lines
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2 px-5 font-medium w-20">Index</th>
                <th className="py-2 px-5 font-medium w-28">Byte Offset</th>
                <th className="py-2 px-5 font-medium">Raw Line (fajr,sunrise,dhuhr,asr,maghrib,isha)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono text-xs tabular-nums">
              {previewLines.map((line, i) => (
                <tr key={i} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="py-1.5 px-5 text-slate-500 dark:text-slate-400">{i}</td>
                  <td className="py-1.5 px-5 text-slate-500 dark:text-slate-400">
                    0x{(i * CSV_BYTES_PER_DAY).toString(16).padStart(4, '0')}
                  </td>
                  <td className="py-1.5 px-5 text-slate-900 dark:text-slate-200">{line}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {lines.length > previewLines.length && (
          <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
            Remaining {lines.length - previewLines.length} lines omitted from preview. Use Download Payload for the complete file.
          </div>
        )}
      </div>
    );
  }

  if (format === 'json' && rawText !== null) {
    let pretty = rawText;
    try {
      pretty = JSON.stringify(JSON.parse(rawText), null, 2);
    } catch {
      // Keep raw text
    }
    const maxChars = 14000;
    const truncated = pretty.length > maxChars;
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            JSON Response Payload (CET UTC+1)
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {rawText.length.toLocaleString()} chars minified
          </span>
        </div>
        <pre className="p-5 overflow-x-auto text-xs leading-5 font-mono text-slate-800 dark:text-slate-200 bg-slate-50/60 dark:bg-slate-950/70 max-h-[540px] overflow-y-auto tabular-nums">
          {truncated
            ? `${pretty.slice(0, maxChars)}\n\n... truncated for preview (use Download Payload for full JSON)`
            : pretty}
        </pre>
      </div>
    );
  }

  return null;
}
