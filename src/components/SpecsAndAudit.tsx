import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import type { DatasetAuditReport } from '../../server/ifisStore.ts';
import {
  buildCppSnippet,
  buildCurlAndDeploySnippet,
  buildKotlinSnippet,
  buildNodeSnippet,
  buildPythonSnippet,
} from '../lib/snippets.ts';

type SnippetLang = 'python' | 'nodejs' | 'cpp' | 'kotlin' | 'curl';

interface CodeBlockProps {
  title: string;
  subtitle: string;
  code: string;
}

function CodeBlock({ title, subtitle, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in some iframe contexts
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-5 overflow-x-auto text-xs leading-5 font-mono text-slate-800 dark:text-slate-200 bg-slate-50/60 dark:bg-slate-950/70">
        {code}
      </pre>
    </div>
  );
}

export function FormatSpecsView({
  onTryRoute,
}: {
  onTryRoute: (scope: 'perennial' | 'month' | 'day', format: 'bin' | 'csv' | 'json') => void;
}) {
  const headerRows = [
    ['0..3', 'char[4]', 'ASCII "SWPT" (0x53 0x57 0x50 0x54)', 'Neutral format magic signature'],
    ['4', 'uint8', '2', 'Perennial schema version (yearless CET)'],
    ['5', 'uint8', '0, 1..12, or 255', 'Scope: 0 = 366-day perennial, 1..12 = month, 255 = single day'],
    ['6..7', 'int16 LE', '+60', 'Base standard UTC offset in minutes (CET = UTC+1)'],
    ['8..9', 'uint16 LE', '366 / 29..31 / 1', 'Exact number of day records following header (Feb always has 29)'],
    ['10..11', 'uint16 LE', '0x0003', 'Bit 0: add +60 min in DST · Bit 1: Feb 29 included'],
    ['12..15', 'uint32 LE', 'CRC-32', 'IEEE 802.3 CRC-32 computed over bytes 16..end'],
    ['16..N', 'uint16[6] LE', '12 bytes / day', 'fajr, sunrise, dhuhr, asr, maghrib, isha in CET (59..1358 min)'],
  ];

  const routeRows: Array<{
    path: string;
    target: string;
    size: string;
    action: () => void;
  }> = [
    {
      path: 'GET /v1/{city}.bin',
      target: 'Embedded MCUs & native clients (fetch once forever)',
      size: '4,408 B (366 days)',
      action: () => onTryRoute('perennial', 'bin'),
    },
    {
      path: 'GET /v1/{city}/{mm}.bin',
      target: 'Ultra-low flash MCUs (Feb has 29 days)',
      size: '364–388 B / month',
      action: () => onTryRoute('month', 'bin'),
    },
    {
      path: 'GET /v1/{city}.csv',
      target: 'MicroPython / scripts (36 B/line, O(1) seekable)',
      size: '13,176 B (366 days)',
      action: () => onTryRoute('perennial', 'csv'),
    },
    {
      path: 'GET /v1/{city}/{mm}.csv',
      target: 'Line-buffered embedded clients',
      size: '1,044–1,116 B / month',
      action: () => onTryRoute('month', 'csv'),
    },
    {
      path: 'GET /v1/{city}.json',
      target: 'Mobile & web clients (1-request perennial table)',
      size: '~18.5 KB raw (~4 KB gz)',
      action: () => onTryRoute('perennial', 'json'),
    },
    {
      path: 'GET /v1/{city}/{mm}.json',
      target: 'Monthly JSON slice',
      size: '~3.2 KB / month',
      action: () => onTryRoute('month', 'json'),
    },
    {
      path: 'GET /v1/{city}/{mm}/{dd}.{bin|csv|json}',
      target: 'Single-day spot queries',
      size: '28 B / 36 B / ~155 B',
      action: () => onTryRoute('day', 'bin'),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Perennial SWPT v2 Binary Layout (.bin)
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            Yearless 366-day table normalized to fixed <strong className="text-slate-900 dark:text-slate-100">CET (UTC+1)</strong>. Index any date in O(1) across leap and non-leap years via{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1.5 py-0.5 rounded">
              idx = MONTH_OFFSETS[month - 1] + (day - 1)
            </code>{' '}
            and add{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1.5 py-0.5 rounded">
              +60 min
            </code>{' '}
            whenever{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1.5 py-0.5 rounded">
              Europe/Stockholm
            </code>{' '}
            is in DST.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-5 font-medium">Bytes</th>
                <th className="py-2.5 px-5 font-medium">Type</th>
                <th className="py-2.5 px-5 font-medium">Value</th>
                <th className="py-2.5 px-5 font-medium">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {headerRows.map(([bytes, type, val, desc]) => (
                <tr key={bytes} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-5 font-mono text-xs text-slate-900 dark:text-slate-100 tabular-nums">
                    {bytes}
                  </td>
                  <td className="py-2.5 px-5 font-mono text-xs text-sky-800 dark:text-sky-400">{type}</td>
                  <td className="py-2.5 px-5 font-mono text-xs text-slate-700 dark:text-slate-300">{val}</td>
                  <td className="py-2.5 px-5 text-slate-600 dark:text-slate-300">{desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Yearless API Route Matrix
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            Every route emits strong SHA-256{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1 py-0.5 rounded">
              ETag
            </code>
            ,{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1 py-0.5 rounded">
              304 Not Modified
            </code>
            , and long-lived{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1 py-0.5 rounded">
              Cache-Control
            </code>{' '}
            headers, matching{' '}
            <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-1 py-0.5 rounded">
              npm run export-static
            </code>{' '}
            byte-for-byte.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-5 font-medium">Route</th>
                <th className="py-2.5 px-5 font-medium">Intended Client</th>
                <th className="py-2.5 px-5 font-medium text-right">Payload Size</th>
                <th className="py-2.5 px-5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {routeRows.map((row) => (
                <tr key={row.path} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-5 font-mono text-xs text-slate-900 dark:text-slate-100">
                    {row.path}
                  </td>
                  <td className="py-2.5 px-5 text-slate-600 dark:text-slate-300">{row.target}</td>
                  <td className="py-2.5 px-5 text-right font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                    {row.size}
                  </td>
                  <td className="py-2.5 px-5 text-right">
                    <button
                      type="button"
                      onClick={row.action}
                      className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-300 hover:underline whitespace-nowrap"
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function ClientSnippetsView({
  origin,
  cityId,
  activePath,
  etag,
}: {
  origin: string;
  cityId: string;
  activePath: string;
  etag: string | null;
}) {
  const [lang, setLang] = useState<SnippetLang>('python');

  const snippets: Record<SnippetLang, { title: string; subtitle: string; code: string }> = {
    python: {
      title: 'Python 3 Client (stdlib only)',
      subtitle: 'Fetches perennial SWPT v2 binary once, validates CRC-32, applies Europe/Stockholm DST automatically',
      code: buildPythonSnippet(origin, cityId),
    },
    nodejs: {
      title: 'Node.js 20+ Client (built-in fetch + zlib)',
      subtitle: 'Zero-dependency binary parser with IEEE CRC-32 check, leap-safe month offsets, and Intl DST detection',
      code: buildNodeSnippet(origin, cityId),
    },
    cpp: {
      title: 'C / C++ Embedded Reader (ESP32 / STM32 / POSIX)',
      subtitle: 'Zero-allocation packed struct reader with CRC-32 check, MONTH_OFFSETS lookup, and tm_isdst +60m shift',
      code: buildCppSnippet(origin, cityId),
    },
    kotlin: {
      title: 'Kotlin Client (Android / JVM)',
      subtitle: 'Ktor perennial binary sync with CRC-32 validation, atomic write, and ZoneId("Europe/Stockholm") DST shift',
      code: buildKotlinSnippet(origin, cityId),
    },
    curl: {
      title: 'cURL Testing & Zero-Egress Static CDN Export',
      subtitle: 'Verify 304 ETag caching locally, then export the entire yearless dataset for Cloudflare R2 or Pages',
      code: buildCurlAndDeploySnippet(origin, activePath, etag),
    },
  };

  const active = snippets[lang];

  return (
    <div className="space-y-4">
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-md">
        {(
          [
            ['python', 'Python'],
            ['nodejs', 'Node.js'],
            ['cpp', 'C / C++'],
            ['kotlin', 'Kotlin'],
            ['curl', 'cURL & Static Export'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setLang(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              lang === id
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <CodeBlock title={active.title} subtitle={active.subtitle} code={active.code} />
    </div>
  );
}

export function DatasetAuditView({ audit }: { audit: DatasetAuditReport | null }) {
  if (!audit) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-sm text-slate-600 dark:text-slate-300">
        Loading dataset audit...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Perennial 366-Day CET Integrity Audit
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
              Unofficial scraped cache · Fixed {audit.standardTimezone} · SHA-256: {audit.datasetSha256}
            </p>
          </div>
          <span
            className={`text-xs font-medium ${
              audit.issueCount === 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            {audit.issueCount === 0 ? 'All Checks Passed' : `${audit.issueCount} Issue(s) Found`}
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="px-5 py-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Swedish Cities</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
              {audit.cityCount}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Perennial Daily Records</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
              {audit.totalDailyRecords.toLocaleString()}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Global CET Bounds</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
              {audit.earliestFajrCet?.time ?? '—'} – {audit.latestIshaCet?.time ?? '—'}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Total Static Export Files</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
              {audit.sizeSummary.estimatedStaticFiles.toLocaleString()}
            </p>
          </div>
        </div>
      </div>

      {audit.continuityCheck && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                DST-Stripped Continuity & Leap Day Check ({audit.continuityCheck.cityName})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Verifies 1-hour DST jumps are completely removed in CET (UTC+1) and Feb 29 is smoothly synthesized
              </p>
            </div>
            <span
              className={`text-xs font-medium ${
                audit.continuityCheck.verified
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {audit.continuityCheck.verified ? 'Smooth Continuity Verified' : 'Review Required'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-5 font-medium">Boundary</th>
                  <th className="py-2.5 px-5 font-medium">Perennial Date</th>
                  <th className="py-2.5 px-5 font-medium text-right">Maghrib (CET)</th>
                  <th className="py-2.5 px-5 font-medium text-right">Isha / Fajr (CET)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono text-xs tabular-nums">
                {audit.continuityCheck.feb28 && (
                  <tr>
                    <td className="py-2.5 px-5 font-sans text-slate-600 dark:text-slate-300">Before Leap Day</td>
                    <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">02-28</td>
                    <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                      {audit.continuityCheck.feb28.maghrib}
                    </td>
                    <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                      Fajr {audit.continuityCheck.feb28.fajr}
                    </td>
                  </tr>
                )}
                {audit.continuityCheck.feb29Synthesized && (
                  <tr className="bg-sky-50/40 dark:bg-sky-950/40">
                    <td className="py-2.5 px-5 font-sans font-medium text-slate-900 dark:text-slate-100">
                      Synthesized Leap Day (midpoint)
                    </td>
                    <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">02-29</td>
                    <td className="py-2.5 px-5 text-right font-semibold text-sky-800 dark:text-sky-400">
                      {audit.continuityCheck.feb29Synthesized.maghrib}
                    </td>
                    <td className="py-2.5 px-5 text-right font-semibold text-sky-800 dark:text-sky-400">
                      Fajr {audit.continuityCheck.feb29Synthesized.fajr}
                    </td>
                  </tr>
                )}
                {audit.continuityCheck.mar01 && (
                  <tr>
                    <td className="py-2.5 px-5 font-sans text-slate-600 dark:text-slate-300">After Leap Day</td>
                    <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">03-01</td>
                    <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                      {audit.continuityCheck.mar01.maghrib}
                    </td>
                    <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                      Fajr {audit.continuityCheck.mar01.fajr}
                    </td>
                  </tr>
                )}
                {audit.continuityCheck.springBefore && audit.continuityCheck.springAfter && (
                  <>
                    <tr>
                      <td className="py-2.5 px-5 font-sans text-slate-600 dark:text-slate-300">
                        Spring Boundary (before normalized DST)
                      </td>
                      <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">
                        {audit.continuityCheck.springBefore.date}
                      </td>
                      <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                        {audit.continuityCheck.springBefore.maghribCet}
                      </td>
                      <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                        Isha {audit.continuityCheck.springBefore.ishaCet}
                      </td>
                    </tr>
                    <tr className="bg-emerald-50/40 dark:bg-emerald-950/30">
                      <td className="py-2.5 px-5 font-sans font-medium text-slate-900 dark:text-slate-100">
                        Spring Boundary (DST stripped → continuous)
                      </td>
                      <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">
                        {audit.continuityCheck.springAfter.date}
                      </td>
                      <td className="py-2.5 px-5 text-right font-semibold text-emerald-800 dark:text-emerald-400">
                        {audit.continuityCheck.springAfter.maghribCet}
                      </td>
                      <td className="py-2.5 px-5 text-right font-semibold text-emerald-800 dark:text-emerald-400">
                        Isha {audit.continuityCheck.springAfter.ishaCet}
                      </td>
                    </tr>
                  </>
                )}
                {audit.continuityCheck.autumnBefore && audit.continuityCheck.autumnAfter && (
                  <>
                    <tr>
                      <td className="py-2.5 px-5 font-sans text-slate-600 dark:text-slate-300">
                        Autumn Boundary (DST stripped)
                      </td>
                      <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">
                        {audit.continuityCheck.autumnBefore.date}
                      </td>
                      <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                        {audit.continuityCheck.autumnBefore.maghribCet}
                      </td>
                      <td className="py-2.5 px-5 text-right text-slate-900 dark:text-slate-100">
                        Isha {audit.continuityCheck.autumnBefore.ishaCet}
                      </td>
                    </tr>
                    <tr className="bg-emerald-50/40 dark:bg-emerald-950/30">
                      <td className="py-2.5 px-5 font-sans font-medium text-slate-900 dark:text-slate-100">
                        Autumn Boundary (continuous CET)
                      </td>
                      <td className="py-2.5 px-5 text-slate-900 dark:text-slate-100">
                        {audit.continuityCheck.autumnAfter.date}
                      </td>
                      <td className="py-2.5 px-5 text-right font-semibold text-emerald-800 dark:text-emerald-400">
                        {audit.continuityCheck.autumnAfter.maghribCet}
                      </td>
                      <td className="py-2.5 px-5 text-right font-semibold text-emerald-800 dark:text-emerald-400">
                        Isha {audit.continuityCheck.autumnAfter.ishaCet}
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Nordic Summer Solstice Spot Check (06-21)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Stored values stay strictly within 00:59–22:38 CET across all 111 cities (zero midnight underflow or rollover).
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-5 font-medium">City</th>
                <th className="py-2.5 px-5 font-medium text-right">Fajr (CET)</th>
                <th className="py-2.5 px-5 font-medium text-right">Fajr (+60m CEST)</th>
                <th className="py-2.5 px-5 font-medium text-right">Isha (CET)</th>
                <th className="py-2.5 px-5 font-medium text-right">Isha (+60m CEST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {audit.summerExtremes.map((row) => (
                <tr key={row.cityId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2 px-5 font-medium text-slate-900 dark:text-slate-100">
                    {row.cityName}{' '}
                    <span className="font-mono text-xs font-normal text-slate-400 dark:text-slate-500">
                      /{row.cityId}
                    </span>
                  </td>
                  <td className="py-2 px-5 text-right font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                    {row.fajrCet}
                  </td>
                  <td className="py-2 px-5 text-right font-mono text-xs font-medium text-sky-800 dark:text-sky-400 tabular-nums">
                    {row.fajrCest}
                  </td>
                  <td className="py-2 px-5 text-right font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                    {row.ishaCet}
                  </td>
                  <td className="py-2 px-5 text-right font-mono text-xs font-medium text-sky-800 dark:text-sky-400 tabular-nums">
                    {row.ishaCest}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
