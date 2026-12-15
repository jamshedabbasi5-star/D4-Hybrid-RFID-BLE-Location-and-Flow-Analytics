import { GatewayTimestamp } from './GatewayTimestamp';
import { PercentageBadge } from './PercentageBadge';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, ArrowDownToLine, Code2, Play, RefreshCw, Search, Server, Square, Table2 } from 'lucide-react';
import { apiFetch } from '../services/api';

export type GatewayEndpointKey = 'uhfrfid_latest' | 'uhfrfid_history' | 'ble_latest' | 'ble_history';

interface NormalizedLiveUhfItem {
  reader_id: string;
  antenna_id: string;
  serialno: string;
  ant: number;
  epc: string;
  epc_scheme?: string;
  rssi_dbm: number;
  raw_rssi: number;
  signal_quality?: 'Excellent' | 'Good' | 'Fair' | 'Weak';
  count: number;
  customcode: string;
  observed_at: string;
  observed_at_source: 'device' | 'fallback';
  received_at: string | null;
  ingested: boolean;
  deduplicated: boolean;
}

interface NormalizedLiveBleItem {
  gateway_id: string;
  gmac: string;
  beacon_id: string;
  dmac: string;
  frame_type: number;
  frame_label?: string;
  rssi_dbm: number;
  signal_quality?: 'Excellent' | 'Good' | 'Fair' | 'Weak';
  vbatt_mv: number | null;
  battery_pct: number | null;
  temp_c: number | null;
  adv_cnt: number | null;
  major_id: number | null;
  minor_id: number | null;
  uuid: string | null;
  decoded_info?: string;
  refpower: number | null;
  data1: string | null;
  observed_at: string;
  observed_at_source: 'device' | 'fallback';
  received_at: string | null;
  ingested: boolean;
  deduplicated: boolean;
}

interface EndpointSummaryStats {
  batchCount: number;
  uniqueTagsOrBeacons: number;
  sources: string[];
  avgRssiDbm: number | null;
  avgTempC: number | null;
  latestSampleLabel: string | null;
}

interface EndpointDispatchState {
  endpointKey: GatewayEndpointKey;
  label: string;
  kind: 'UHF_RFID' | 'BLE';
  mode: 'LATEST' | 'HISTORY';
  url: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number | null;
  dispatchedAt: string | null;
  receivedAt: string | null;
  lastSuccessfulAt: string | null;
  latestObservedAt: string | null;
  recordsFetched: number;
  recordsIngested: number;
  recordsDeduplicated: number;
  totalDispatches: number;
  totalIngested: number;
  error: string | null;
  summary?: EndpointSummaryStats;
  latestRecords: Array<NormalizedLiveUhfItem | NormalizedLiveBleItem>;
  rawPayload: unknown;
}

interface DispatchLogEntry {
  dispatchId: string;
  endpointKey: GatewayEndpointKey;
  label: string;
  url: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  dispatchedAt: string;
  receivedAt: string | null;
  recordsFetched: number;
  recordsIngested: number;
  recordsDeduplicated: number;
  error: string | null;
}

interface DispatchSnapshot {
  pollingEnabled: boolean;
  pollIntervalMs: number;
  totals: {
    hardwareRfidCount: number;
    hardwareBleCount: number;
    liveReadersCount: number;
    liveGatewaysCount: number;
  };
  endpoints: Record<GatewayEndpointKey, EndpointDispatchState>;
  dispatchLog: DispatchLogEntry[];
}

interface LiveGatewaySectionProps {
  dispatchRevision: number;
  streamConnected: boolean;
  onDataSynced?: () => void;
}

const ENDPOINT_ORDER: GatewayEndpointKey[] = [
  'uhfrfid_latest',
  'ble_latest',
  'uhfrfid_history',
  'ble_history',
];

type ViewerTab = GatewayEndpointKey | 'dispatch_log';
type ViewFormat = 'table' | 'json';

function qualityClass(q?: string): string {
  switch (q) {
    case 'Excellent':
      return 'text-emerald-700';
    case 'Good':
      return 'text-sky-700';
    case 'Fair':
      return 'text-amber-700';
    default:
      return 'text-slate-600';
  }
}

function deriveSignalQuality(rssi: number): 'Excellent' | 'Good' | 'Fair' | 'Weak' {
  if (rssi >= -62) return 'Excellent';
  if (rssi >= -74) return 'Good';
  if (rssi >= -84) return 'Fair';
  return 'Weak';
}

export const LiveGatewaySection: React.FC<LiveGatewaySectionProps> = ({ dispatchRevision, streamConnected, onDataSynced }) => {
  const [snapshot, setSnapshot] = useState<DispatchSnapshot | null>(null);
  const [activeViewer, setActiveViewer] = useState<ViewerTab>('uhfrfid_latest');
  const [viewFormat, setViewFormat] = useState<ViewFormat>('table');
  const [rawJsonEndpoint, setRawJsonEndpoint] = useState<GatewayEndpointKey>('uhfrfid_latest');
  const [fetchingTarget, setFetchingTarget] = useState<'ALL' | GatewayEndpointKey | null>(null);
  const [togglingPoll, setTogglingPoll] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [lastFetchedResult, setLastFetchedResult] = useState<{
    at: string;
    ok: boolean;
    label: string;
    httpStatus: number | null;
    recordsFetched: number;
    recordsIngested: number;
    latencyMs: number | null;
    sample: string | null;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const snapshotRequest = React.useRef(0);
  const resultPanelRef = React.useRef<HTMLDivElement | null>(null);

  const loadSnapshot = useCallback(async (signal?: AbortSignal) => {
    const revision = ++snapshotRequest.current;
    try {
      const data = await apiFetch<DispatchSnapshot>('/gateway/live/dispatch', { signal });
      if (signal?.aborted || revision !== snapshotRequest.current) return;
      setSnapshot(data);
      setSnapshotError(null);
    } catch (err) {
      if (signal?.aborted || revision !== snapshotRequest.current) return;
      setSnapshotError(err instanceof Error ? err.message : 'Unable to load live gateway state');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void loadSnapshot(controller.signal);
    refresh();
    const fallback = streamConnected ? undefined : window.setInterval(refresh, 10000);
    return () => {
      controller.abort();
      window.clearInterval(fallback);
    };
  }, [loadSnapshot, dispatchRevision, streamConnected]);

  const handleSync = async (endpointKey?: GatewayEndpointKey) => {
    setFetchingTarget(endpointKey ?? 'ALL');
    setErrorMsg(null);
    if (endpointKey) {
      setActiveViewer(endpointKey);
      setRawJsonEndpoint(endpointKey);
    } else if (activeViewer === 'dispatch_log') {
      setActiveViewer('uhfrfid_latest');
    }

    try {
      const res = await apiFetch<{
        ok: boolean;
        dispatchedAt: string;
        results: EndpointDispatchState[];
        snapshot: DispatchSnapshot;
      }>('/gateway/live/sync', {
        method: 'POST',
        body: JSON.stringify(endpointKey ? { endpointKey } : {}),
      });
      ++snapshotRequest.current;
      setSnapshot(res.snapshot);
      setSnapshotError(null);
      void loadSnapshot();

      const primary = res.results[0];
      if (endpointKey && primary) {
        setLastFetchedResult({
          at: res.dispatchedAt,
          ok: res.ok,
          label: primary.label,
          httpStatus: primary.httpStatus,
          recordsFetched: primary.recordsFetched,
          recordsIngested: primary.recordsIngested,
          latencyMs: primary.latencyMs,
          sample: primary.summary?.latestSampleLabel ?? null,
        });
      } else {
        setLastFetchedResult({
          at: res.dispatchedAt,
          ok: res.ok,
          label: 'All 4 Gateway APIs',
          httpStatus: null,
          recordsFetched: res.results.reduce((s, r) => s + r.recordsFetched, 0),
          recordsIngested: res.results.reduce((s, r) => s + r.recordsIngested, 0),
          latencyMs: res.results.reduce((s, r) => s + (r.latencyMs ?? 0), 0),
          sample: primary?.summary?.latestSampleLabel ?? null,
        });
      }

      if (onDataSynced) onDataSynced();
      requestAnimationFrame(() => {
        resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Live gateway sync failed');
    } finally {
      setFetchingTarget(null);
    }
  };

  const handleTogglePolling = async () => {
    if (!snapshot) return;
    setTogglingPoll(true);
    setErrorMsg(null);
    try {
      await apiFetch('/gateway/live/polling', {
        method: 'POST',
        body: JSON.stringify({ enabled: !snapshot.pollingEnabled, intervalMs: 5000 }),
      });
      await loadSnapshot();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to toggle live polling');
    } finally {
      setTogglingPoll(false);
    }
  };

  const activeEndpointState = useMemo(() => {
    if (!snapshot) return null;
    return activeViewer !== 'dispatch_log'
      ? snapshot.endpoints[activeViewer]
      : snapshot.endpoints[rawJsonEndpoint];
  }, [snapshot, activeViewer, rawJsonEndpoint]);

  const filteredRecords = useMemo(() => {
    if (!activeEndpointState) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return activeEndpointState.latestRecords;
    return activeEndpointState.latestRecords.filter((rec) => JSON.stringify(rec).toLowerCase().includes(q));
  }, [activeEndpointState, searchTerm]);

  if (!snapshot || !activeEndpointState) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 text-sm text-slate-600" role={snapshotError ? "alert" : "status"}>
        {snapshotError || "Loading gateway telemetry…"}
        {snapshotError && <button type="button" onClick={() => void loadSnapshot()} className="ml-3 rounded-lg border border-slate-300 px-3 py-1.5 font-semibold">Retry gateway</button>}
      </div>
    );
  }

  const syncing = fetchingTarget !== null;
  const latestActivity = snapshot.dispatchLog[0];

  return (
    <div className="space-y-4">
      {/* Control Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-sm font-semibold text-slate-900 flex items-center gap-2">
          <Server className="w-4 h-4 text-sky-700" />
          <span>Live Hardware Gateway</span>
        </h2>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={togglingPoll}
            onClick={handleTogglePolling}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
              snapshot.pollingEnabled
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
            }`}
          >
            {snapshot.pollingEnabled ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{snapshot.pollingEnabled ? "Pause auto-polling" : "Start auto-polling"}</span>
          </button>

          <button
            type="button"
            disabled={syncing}
            onClick={() => handleSync()}
            className="px-3.5 py-1.5 rounded-md text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${fetchingTarget === 'ALL' ? 'animate-spin' : ''}`} />
            <span>{fetchingTarget === 'ALL' ? 'Fetching...' : 'Fetch All'}</span>
          </button>
        </div>
      </div>

      {snapshotError && <p role="status" className="rounded-lg bg-amber-50 px-4 py-2 text-sm text-amber-900">Gateway update unavailable. Showing the last loaded data.</p>}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-md px-4 py-2.5 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label={activeEndpointState.label + ' freshness'}>
        <div className="rounded-xl border border-slate-200 bg-white p-3"><dt className="text-xs text-slate-600">Polling status</dt>
          <dd className="mt-1 text-sm font-bold">{snapshot.pollingEnabled ? 'Every ' + Math.round(snapshot.pollIntervalMs / 1000) + ' seconds' : 'Manual fetch'}</dd>
          <dd className={streamConnected ? 'text-sm font-medium text-emerald-800' : 'text-sm font-medium text-amber-900'}>{streamConnected ? 'Live updates connected' : 'Reconnecting · refresh every 10 seconds'}</dd></div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <dt className="text-xs text-slate-600">Latest gateway activity</dt>
          <dd className="mt-1 text-sm font-bold"><GatewayTimestamp value={latestActivity?.dispatchedAt ?? null} empty="No activity recorded" /></dd>
          {latestActivity && <dd className={latestActivity.ok ? 'text-sm text-slate-700' : 'text-sm font-semibold text-red-800'}>
            {latestActivity.label} · {latestActivity.ok ? latestActivity.recordsIngested + ' new / ' + latestActivity.recordsFetched + ' fetched' : 'Fetch failed'}
          </dd>}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3"><dt className="text-xs text-slate-600">Last successful sync · selected feed</dt>
          <dd className="mt-1 text-sm font-bold"><GatewayTimestamp value={activeEndpointState.lastSuccessfulAt} empty="No successful sync recorded" /></dd></div>
        <div className="rounded-xl border border-slate-200 bg-white p-3"><dt className="text-xs text-slate-600">Newest observed reading · selected feed</dt>
          <dd className="mt-1 text-sm font-bold"><GatewayTimestamp value={activeEndpointState.latestObservedAt} empty="No reading recorded" /></dd></div>
      </dl>

      {/* 4 Compact API Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {ENDPOINT_ORDER.map((key) => {
          const ep = snapshot.endpoints[key];
          const isSelected = activeViewer === key;
          const isFetchingThis = fetchingTarget === key || fetchingTarget === 'ALL';

          return (
            <div
              key={key}
              className={`bg-white border rounded-lg p-3.5 flex flex-col justify-between gap-2.5 transition-all ${
                isSelected ? 'border-sky-600 ring-1 ring-sky-600' : 'border-slate-200'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900 leading-snug">{ep.label}</div>
                  <span
                    className={`text-[11px] font-mono font-semibold shrink-0 ${
                      ep.error ? 'text-red-700' : ep.ok ? 'text-emerald-700' : 'text-slate-500'
                    }`}
                  >
                    {ep.httpStatus ? `${ep.httpStatus}` : ep.error ? 'ERR' : 'IDLE'}
                  </span>
                </div>

                <div className="mt-2 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px]">
                  {ep.summary?.latestSampleLabel ? (
                    <div className="text-slate-800 font-medium truncate" title={ep.summary.latestSampleLabel}>
                      {ep.summary.latestSampleLabel}
                    </div>
                  ) : (
                    <div className="text-slate-400">No data fetched</div>
                  )}
                </div>

                {ep.error && (
                  <div className="mt-1.5 text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1 truncate">
                    {ep.error}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  {ep.recordsFetched} rec · {ep.latencyMs !== null ? `${ep.latencyMs}ms` : '—'}
                </div>

                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => handleSync(key)}
                  className="px-2.5 py-1 bg-sky-600 hover:bg-sky-700 disabled:opacity-60 rounded text-xs font-medium text-white inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <ArrowDownToLine className={`w-3 h-3 ${isFetchingThis ? 'animate-bounce' : ''}`} />
                  <span>{isFetchingThis ? 'Fetching...' : 'Fetch'}</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Explicit Fetch Result Bar when user triggers Fetch */}
      {lastFetchedResult && (
        <div role="status" className={`border rounded-lg px-4 py-2.5 text-sm flex flex-wrap items-center justify-between gap-3 ${lastFetchedResult.ok ? "bg-emerald-50 border-emerald-200" : "bg-red-50 border-red-200"}`}>
          <div className="flex flex-wrap items-center gap-3 text-black">
            <span className="font-semibold">{lastFetchedResult.label}</span>
            <span className="font-mono text-black tabular-nums">
              {lastFetchedResult.httpStatus ? 'HTTP ' + lastFetchedResult.httpStatus : lastFetchedResult.ok ? 'Completed' : 'Fetch failed'} · {lastFetchedResult.recordsFetched} fetched · {lastFetchedResult.recordsIngested} new · {lastFetchedResult.latencyMs ?? 0}ms
            </span>
            {lastFetchedResult.sample && (
              <span className="text-black font-medium truncate max-w-md">{lastFetchedResult.sample}</span>
            )}
          </div>
          <span className="font-mono text-xs text-black tabular-nums">
            <GatewayTimestamp value={lastFetchedResult.at} />
          </span>
        </div>
      )}

      {/* Dispatched Result Viewer Tabs + Structured/Raw API Data */}
      <div ref={resultPanelRef} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'uhfrfid_latest', label: 'UHF RFID Latest' },
                { id: 'ble_latest', label: 'BLE Latest' },
                { id: 'uhfrfid_history', label: 'UHF RFID History' },
                { id: 'ble_history', label: 'BLE History' },
                { id: 'dispatch_log', label: 'Dispatch Log' },
              ] as Array<{ id: ViewerTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveViewer(tab.id);
                  if (tab.id !== 'dispatch_log') setRawJsonEndpoint(tab.id);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  activeViewer === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeViewer !== 'dispatch_log' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filter tag, MAC, reader..."
                  className="pl-7 pr-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-800 w-44 focus:outline-none focus:border-sky-600"
                />
              </div>

              <div className="inline-flex border border-slate-300 rounded-md overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setViewFormat('table')}
                  className={`px-2.5 py-1 inline-flex items-center gap-1 ${
                    viewFormat === 'table' ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Decoded Data</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewFormat('json')}
                  className={`px-2.5 py-1 inline-flex items-center gap-1 border-l border-slate-300 ${
                    viewFormat === 'json' ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>API JSON</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Active Feed Context Summary Strip */}
        {activeViewer !== 'dispatch_log' && (
          <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-4">
              <strong className="text-slate-900">{activeEndpointState.label}</strong>
              {activeEndpointState.summary && activeEndpointState.summary.sources.length > 0 && (
                <span>{activeEndpointState.summary.sources.join(', ')}</span>
              )}
              <span className="font-mono">{filteredRecords.length} records</span>
            </div>
            <div className="font-mono text-[11px] text-slate-500 tabular-nums">
              Last fetch attempt: {activeEndpointState.dispatchedAt
                ? new Date(activeEndpointState.dispatchedAt).toLocaleTimeString()
                : '—'}
            </div>
          </div>
        )}

        {/* Raw JSON View for the Selected Endpoint */}
        {activeViewer !== 'dispatch_log' && viewFormat === 'json' && (
          <div className="p-4">
            <pre className="p-4 bg-slate-950 text-slate-200 font-mono text-[11px] leading-relaxed rounded-md overflow-auto max-h-[480px]">
              {JSON.stringify(activeEndpointState.rawPayload ?? {}, null, 2)}
            </pre>
          </div>
        )}

        {/* UHF RFID Decoded Table */}
        {(activeViewer === 'uhfrfid_latest' || activeViewer === 'uhfrfid_history') && viewFormat === 'table' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-semibold">EPC Tag</th>
                  <th className="py-2.5 px-4 font-semibold">Format</th>
                  <th className="py-2.5 px-4 font-semibold">Reader / Ant</th>
                  <th className="py-2.5 px-4 font-semibold">Signal</th>
                  <th className="py-2.5 px-4 font-semibold">Reads</th>
                  <th className="py-2.5 px-4 font-semibold">Observed at</th>
                  <th className="py-2.5 px-4 font-semibold">Gateway received at</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(filteredRecords as NormalizedLiveUhfItem[]).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      {searchTerm.trim() ? "No matching readings" : activeEndpointState.error ? "The latest fetch failed" : "No readings received"}
                    </td>
                  </tr>
                ) : (
                  (filteredRecords as NormalizedLiveUhfItem[]).map((row, idx) => {
                    const sigQuality = row.signal_quality ?? deriveSignalQuality(row.rssi_dbm);
                    return (
                      <tr key={`${row.epc}-${row.observed_at}-${idx}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{row.epc}</td>
                        <td className="py-2.5 px-4 text-slate-700 font-medium">{row.epc_scheme || 'RAIN EPC Gen2'}</td>
                        <td className="py-2.5 px-4 text-slate-700">
                          <span className="font-mono">{row.serialno}</span> · Antenna {row.ant}
                        </td>
                        <td className="py-2.5 px-4 tabular-nums">
                          <span className={`font-semibold ${qualityClass(sigQuality)}`}>{sigQuality}</span>{' '}
                          <span className="font-mono text-slate-700">({row.rssi_dbm} dBm)</span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-700 tabular-nums">{row.count}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600 tabular-nums">
                          <GatewayTimestamp value={row.observed_at_source === "device" ? row.observed_at : null} />
                        </td>
                        <td className="py-2.5 px-4 text-slate-600"><GatewayTimestamp value={row.received_at} /></td>
                        <td className="py-2.5 px-4 font-medium">
                          <span className={row.ingested ? 'text-emerald-700' : 'text-slate-500'}>
                            {row.ingested ? 'Ingested (Live)' : 'Recorded'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* BLE Telemetry Decoded Table */}
        {(activeViewer === 'ble_latest' || activeViewer === 'ble_history') && viewFormat === 'table' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-semibold">Beacon MAC</th>
                  <th className="py-2.5 px-4 font-semibold">Frame Kind</th>
                  <th className="py-2.5 px-4 font-semibold">Gateway</th>
                  <th className="py-2.5 px-4 font-semibold">Signal Strength</th>
                  <th className="py-2.5 px-4 font-semibold">Decoded Telemetry Payload</th>
                  <th className="py-2.5 px-4 font-semibold">Observed at</th>
                  <th className="py-2.5 px-4 font-semibold">Gateway received at</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(filteredRecords as NormalizedLiveBleItem[]).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      {searchTerm.trim() ? "No matching readings" : activeEndpointState.error ? "The latest fetch failed" : "No readings received"}
                    </td>
                  </tr>
                ) : (
                  (filteredRecords as NormalizedLiveBleItem[]).map((row, idx) => {
                    const sigQuality = row.signal_quality ?? deriveSignalQuality(row.rssi_dbm);
                    const frameLabel =
                      row.frame_label ??
                      (row.frame_type === 4 ? 'Beacon advertisement' : row.frame_type === 8 ? 'Sensor telemetry' : 'BLE advertisement');
                    const decodedText =
                      row.decoded_info ??
                      (row.major_id !== null
                        ? `Major ${row.major_id} / Minor ${row.minor_id}`
                        : row.vbatt_mv !== null
                          ? `Battery ${row.vbatt_mv} mV · Temp ${row.temp_c ?? '—'}°C`
                          : row.data1 || 'Advertisement Frame');

                    return (
                      <tr key={`${row.beacon_id}-${row.observed_at}-${idx}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{row.dmac}</td>
                        <td className="py-2.5 px-4 font-medium text-slate-800">{frameLabel}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">{row.gmac}</td>
                        <td className="py-2.5 px-4 tabular-nums">
                          <span className={`font-semibold ${qualityClass(sigQuality)}`}>{sigQuality}</span>{' '}
                          <span className="font-mono text-slate-700">({row.rssi_dbm} dBm)</span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-700 max-w-sm">
                          <div className="font-medium text-slate-800">{decodedText}</div>
                          {row.battery_pct != null && <PercentageBadge value={row.battery_pct} metric="battery" />}
                          {row.uuid && (
                            <div className="font-mono text-[11px] text-slate-400 truncate">{row.uuid}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600 tabular-nums">
                          <GatewayTimestamp value={row.observed_at_source === "device" ? row.observed_at : null} />
                        </td>
                        <td className="py-2.5 px-4 text-slate-600"><GatewayTimestamp value={row.received_at} /></td>
                        <td className="py-2.5 px-4 font-medium">
                          <span className={row.ingested ? 'text-emerald-700' : 'text-slate-500'}>
                            {row.ingested ? 'Ingested (Live)' : 'Recorded'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Dispatch Log & Raw Dispatched JSON Response */}
        {activeViewer === 'dispatch_log' && (
          <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6 border border-slate-200 rounded-md overflow-hidden">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-sky-700" />
                <span>API Fetch & WebSocket Dispatch Log</span>
              </div>
              <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                {snapshot.dispatchLog.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">No API dispatches recorded yet.</div>
                ) : (
                  snapshot.dispatchLog.map((entry) => (
                    <button
                      key={entry.dispatchId}
                      type="button"
                      onClick={() => setRawJsonEndpoint(entry.endpointKey)}
                      className={`w-full text-left px-3 py-2.5 text-xs hover:bg-slate-50 transition-colors flex items-center justify-between gap-2 ${
                        rawJsonEndpoint === entry.endpointKey ? 'bg-sky-50/60' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">{entry.label}</div>
                        <div className="font-mono text-[11px] text-slate-500 truncate">
                          {entry.dispatchId} · <GatewayTimestamp value={entry.dispatchedAt} /> · {entry.latencyMs}ms
                        </div>
                      </div>
                      <div className="text-right shrink-0 font-mono tabular-nums">
                        <div className={entry.ok ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                          {entry.ok ? `HTTP ${entry.httpStatus}` : 'FAIL'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          +{entry.recordsIngested} / {entry.recordsFetched}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div className="lg:col-span-6 border border-slate-200 rounded-md overflow-hidden flex flex-col">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">
                  Dispatched API Response ({snapshot.endpoints[rawJsonEndpoint].label})
                </span>
                <select
                  value={rawJsonEndpoint}
                  onChange={(e) => setRawJsonEndpoint(e.target.value as GatewayEndpointKey)}
                  className="text-xs border border-slate-300 rounded px-2 py-1 bg-white text-slate-700"
                >
                  {ENDPOINT_ORDER.map((k) => (
                    <option key={k} value={k}>
                      {snapshot.endpoints[k].label}
                    </option>
                  ))}
                </select>
              </div>
              <pre className="p-3 bg-slate-950 text-slate-200 font-mono text-[11px] leading-relaxed overflow-auto max-h-96 flex-1">
                {JSON.stringify(snapshot.endpoints[rawJsonEndpoint].rawPayload ?? { message: 'No response fetched yet' }, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
