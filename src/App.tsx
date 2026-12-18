import { Check, Copy, Download, Moon, RefreshCw, Search, Sun } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DatasetAuditReport } from '../server/ifisStore.ts';
import { PayloadInspector } from './components/PayloadInspector.tsx';
import {
  ClientSnippetsView,
  DatasetAuditView,
  FormatSpecsView,
} from './components/SpecsAndAudit.tsx';
import { perennialDaysInMonth, type CityEntry } from './lib/ifisFormat.ts';

type ActiveSection = 'explorer' | 'specs' | 'snippets' | 'audit';
type ScopeMode = 'perennial' | 'month' | 'day';
type FormatMode = 'bin' | 'csv' | 'json';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

interface ResponseMeta {
  status: number;
  contentType: string;
  etag: string | null;
  cacheControl: string | null;
  byteLength: number;
  durationMs: number;
}

function readInitialDark(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

export default function App() {
  const [dark, setDark] = useState<boolean>(readInitialDark);
  const [section, setSection] = useState<ActiveSection>('explorer');
  const [cities, setCities] = useState<CityEntry[]>([]);
  const [cityQuery, setCityQuery] = useState('');
  const [selectedCityId, setSelectedCityId] = useState('stockholm');
  const [scope, setScope] = useState<ScopeMode>('perennial');
  const [format, setFormat] = useState<FormatMode>('bin');
  const [month, setMonth] = useState(6);
  const [day, setDay] = useState(21);
  const [csvHeader, setCsvHeader] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null);
  const [rawText, setRawText] = useState<string | null>(null);
  const [meta, setMeta] = useState<ResponseMeta | null>(null);
  const [conditionalStatus, setConditionalStatus] = useState<string | null>(null);
  const [audit, setAudit] = useState<DatasetAuditReport | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('bonetider-theme', dark ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [dark]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/v1/cities.json').then((r) => r.json() as Promise<CityEntry[]>),
      fetch('/api/validation').then((r) => r.json() as Promise<DatasetAuditReport>),
    ])
      .then(([cityList, auditReport]) => {
        if (cancelled) return;
        setCities(cityList);
        setAudit(auditReport);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load timetable metadata');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const maxDay = useMemo(() => perennialDaysInMonth(month), [month]);
  const clampedDay = Math.min(day, maxDay);

  const activePath = useMemo(() => {
    const mm = String(month).padStart(2, '0');
    const dd = String(clampedDay).padStart(2, '0');
    const headerSuffix = format === 'csv' && csvHeader ? '?header=1' : '';
    if (scope === 'perennial') {
      return `/v1/${selectedCityId}.${format}${headerSuffix}`;
    }
    if (scope === 'month') {
      return `/v1/${selectedCityId}/${mm}.${format}${headerSuffix}`;
    }
    return `/v1/${selectedCityId}/${mm}/${dd}.${format}${headerSuffix}`;
  }, [selectedCityId, scope, format, month, clampedDay, csvHeader]);

  const fetchEndpoint = useCallback(async () => {
    setLoading(true);
    setError(null);
    setConditionalStatus(null);
    const t0 = performance.now();
    try {
      const res = await fetch(activePath, { cache: 'no-store' });
      const durationMs = Math.max(1, Math.round(performance.now() - t0));
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${activePath}`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      setRawBytes(buf);
      if (format === 'bin') {
        setRawText(null);
      } else {
        setRawText(new TextDecoder().decode(buf));
      }
      setMeta({
        status: res.status,
        contentType: res.headers.get('content-type') ?? 'unknown',
        etag: res.headers.get('etag'),
        cacheControl: res.headers.get('cache-control'),
        byteLength: buf.byteLength,
        durationMs,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      setRawBytes(null);
      setRawText(null);
      setMeta(null);
    } finally {
      setLoading(false);
    }
  }, [activePath, format]);

  useEffect(() => {
    void fetchEndpoint();
  }, [fetchEndpoint]);

  const handleTestConditional = async () => {
    if (!meta?.etag) return;
    try {
      const res = await fetch(activePath, {
        cache: 'no-store',
        headers: { 'If-None-Match': meta.etag },
      });
      setConditionalStatus(
        res.status === 304
          ? '304 Not Modified (0 payload bytes transferred)'
          : `HTTP ${res.status}`,
      );
    } catch {
      setConditionalStatus('Conditional check failed');
    }
  };

  const handleDownload = () => {
    if (!rawBytes) return;
    const filename =
      scope === 'perennial'
        ? `${selectedCityId}.${format}`
        : scope === 'month'
          ? `${selectedCityId}_${String(month).padStart(2, '0')}.${format}`
          : `${selectedCityId}_${String(month).padStart(2, '0')}_${String(clampedDay).padStart(2, '0')}.${format}`;

    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(rawBytes);
    const blob = new Blob([copy.buffer], {
      type: meta?.contentType ?? 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(`${origin}${activePath}`);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1600);
    } catch {
      // Ignore if clipboard unavailable
    }
  };

  const filteredCities = useMemo(() => {
    const q = cityQuery.trim().toLowerCase();
    if (!q) return cities;
    return cities.filter(
      (c) => c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q),
    );
  }, [cities, cityQuery]);

  const selectedCity = useMemo(
    () => cities.find((c) => c.id === selectedCityId) ?? { id: selectedCityId, name: selectedCityId },
    [cities, selectedCityId],
  );

  const tlsSharePct = meta ? Math.round((meta.byteLength / (meta.byteLength + 5000)) * 100) : 0;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 h-14 flex items-center justify-between gap-8">
        <a
          href="#explorer"
          onClick={(e) => {
            e.preventDefault();
            setSection('explorer');
          }}
          className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
        >
          Bönetider API
        </a>

        <nav className="flex items-center gap-6 overflow-x-auto" aria-label="Primary navigation">
          {(
            [
              ['explorer', 'Endpoint Explorer'],
              ['specs', 'Format Specs'],
              ['snippets', 'Client Code'],
              ['audit', 'Dataset Audit'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`h-14 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                section === id
                  ? 'border-sky-700 dark:border-sky-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex items-center justify-center w-9 h-9 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors shrink-0"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={!rawBytes}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Download Payload
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row max-w-[1440px] w-full mx-auto">
        {/* Left Sidebar: 111 Swedish Cities */}
        <aside className="w-full lg:w-[264px] shrink-0 bg-white dark:bg-slate-900 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 flex flex-col lg:h-[calc(100vh-3.5rem)] lg:sticky lg:top-14">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span className="font-medium text-slate-700 dark:text-slate-200">Swedish Cities</span>
              <span className="font-mono tabular-nums">
                {filteredCities.length} / {cities.length}
              </span>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={cityQuery}
                onChange={(e) => setCityQuery(e.target.value)}
                placeholder="Filter city..."
                aria-label="Filter Swedish cities"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-sky-600 dark:focus:border-sky-400 focus:bg-white dark:focus:bg-slate-950"
              />
            </div>
          </div>

          <div className="overflow-y-auto max-h-56 lg:max-h-none flex-1 divide-y divide-slate-100 dark:divide-slate-800/70">
            {filteredCities.length === 0 ? (
              <p className="p-4 text-xs text-slate-500 dark:text-slate-400">No matching city found.</p>
            ) : (
              filteredCities.map((city) => {
                const active = city.id === selectedCityId;
                return (
                  <button
                    key={city.id}
                    type="button"
                    onClick={() => setSelectedCityId(city.id)}
                    className={`w-full text-left px-4 py-2 text-xs flex items-center justify-between gap-2 transition-colors ${
                      active
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 font-semibold'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <span className="truncate">{city.name}</span>
                    <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500 shrink-0">
                      {city.id}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="flex-1 min-w-0 p-6 lg:p-8 space-y-6">
          <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
                {section === 'explorer' && `${selectedCity.name} — Perennial Timetable`}
                {section === 'specs' && 'Perennial Binary, CSV, and JSON Specifications'}
                {section === 'snippets' && `Client Code — ${selectedCity.name}`}
                {section === 'audit' && 'Perennial Dataset Validation Report'}
              </h1>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                <span>Unofficial scraped cache (not affiliated with any organization)</span>
                <span aria-hidden="true"> · </span>
                <span className="font-mono tabular-nums">v1.0.0</span>
                <span aria-hidden="true"> · </span>
                <span>Fixed CET (UTC+1)</span>
                <span aria-hidden="true"> · </span>
                <span className="font-mono tabular-nums">366 days</span>
                <span aria-hidden="true"> · </span>
                <span className="font-mono tabular-nums">{cities.length} cities</span>
                <span aria-hidden="true"> · </span>
                <a
                  href="/v1/manifest.json"
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-700 dark:text-sky-400 hover:underline font-mono"
                >
                  /v1/manifest.json
                </a>
              </p>
            </div>
          </div>

          {section === 'explorer' && (
            <div className="space-y-6">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                      Output Format
                    </span>
                    <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                      {(
                        [
                          ['bin', 'Binary uint16'],
                          ['csv', 'Fixed CSV'],
                          ['json', 'Compact JSON'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setFormat(mode)}
                          className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                            format === mode
                              ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                      Slice Scope
                    </span>
                    <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                      {(
                        [
                          ['perennial', 'Perennial (366d)'],
                          ['month', 'Monthly'],
                          ['day', 'Single Day'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setScope(mode)}
                          className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                            scope === mode
                              ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end gap-3">
                    {(scope === 'month' || scope === 'day') && (
                      <label className="space-y-1.5">
                        <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                          Month
                        </span>
                        <select
                          value={month}
                          onChange={(e) => setMonth(Number(e.target.value))}
                          className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                        >
                          {MONTH_NAMES.map((mName, idx) => (
                            <option key={mName} value={idx + 1}>
                              {String(idx + 1).padStart(2, '0')} — {mName}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {scope === 'day' && (
                      <label className="space-y-1.5">
                        <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                          Day
                        </span>
                        <select
                          value={clampedDay}
                          onChange={(e) => setDay(Number(e.target.value))}
                          className="px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 tabular-nums"
                        >
                          {Array.from({ length: maxDay }, (_, i) => i + 1).map((d) => (
                            <option key={d} value={d}>
                              {String(d).padStart(2, '0')}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {format === 'csv' && (
                      <label className="inline-flex items-center gap-2 py-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={csvHeader}
                          onChange={(e) => setCsvHeader(e.target.checked)}
                          className="rounded border-slate-300 dark:border-slate-600 accent-sky-700 dark:accent-sky-400"
                        />
                        <span>Include CSV header</span>
                      </label>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex-1 min-w-[240px] flex items-center gap-2 px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md font-mono text-xs text-slate-800 dark:text-slate-200 overflow-x-auto">
                    <span className="font-semibold text-sky-700 dark:text-sky-400 shrink-0">GET</span>
                    <a
                      href={activePath}
                      target="_blank"
                      rel="noreferrer"
                      className="truncate hover:underline"
                    >
                      {activePath}
                    </a>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedUrl ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedUrl ? 'Copied URL' : 'Copy URL'}
                  </button>
                  <button
                    type="button"
                    onClick={handleTestConditional}
                    disabled={!meta?.etag}
                    className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    Test 304 ETag
                  </button>
                  <button
                    type="button"
                    onClick={() => void fetchEndpoint()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Refetch
                  </button>
                </div>

                {meta && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                      HTTP {meta.status}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-900 dark:text-slate-100 font-medium">
                      {meta.byteLength.toLocaleString()} bytes ({(meta.byteLength / 1024).toFixed(2)} KB)
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{meta.contentType}</span>
                    <span aria-hidden="true">·</span>
                    <span>ETag {meta.etag ?? 'none'}</span>
                    <span aria-hidden="true">·</span>
                    <span>Payload efficiency vs 5 KB TLS: {tlsSharePct}%</span>
                    {conditionalStatus && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-sky-800 dark:text-sky-400 font-medium">
                          {conditionalStatus}
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <PayloadInspector
                format={format}
                rawBytes={rawBytes}
                rawText={rawText}
                loading={loading}
                error={error}
              />
            </div>
          )}

          {section === 'specs' && (
            <FormatSpecsView
              onTryRoute={(nextScope, nextFormat) => {
                setScope(nextScope);
                setFormat(nextFormat);
                setSection('explorer');
              }}
            />
          )}

          {section === 'snippets' && (
            <ClientSnippetsView
              origin={origin}
              cityId={selectedCityId}
              activePath={activePath}
              etag={meta?.etag ?? null}
            />
          )}

          {section === 'audit' && <DatasetAuditView audit={audit} />}
        </main>
      </div>
    </div>
  );
}
