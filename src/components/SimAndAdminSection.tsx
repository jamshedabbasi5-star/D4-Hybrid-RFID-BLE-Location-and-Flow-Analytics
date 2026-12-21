import { deviceLabel } from '../services/deviceLabels';
import { PercentageBadge } from "./PercentageBadge";
import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, FileSpreadsheet, Play, RotateCcw, Square } from 'lucide-react';
import { apiFetch } from '../services/api';
import type { Asset, BleGateway, InventoryItem, RfidReader, WarehouseZone } from '../types/platform';

const SCENARIOS = {
  MOVE_CART: { label: 'Move cart to zone', targets: ['asset', 'zone'] },
  TRANSFER_CARTON: { label: 'Observe a shelf pickup and handoff', targets: ['asset', 'item'] },
  MISPLACE_ITEM: { label: 'Misplace item in wrong storage zone', targets: ['item', 'zone'] },
  DWELL_ANOMALY: { label: 'Trigger dwell anomaly', targets: ['asset'] },
  AISLE_CONGESTION: { label: 'Introduce aisle congestion', targets: [] },
  TOGGLE_GATEWAY: { label: 'Toggle BLE gateway outage', targets: ['gateway'] },
  TOGGLE_READER: { label: 'Toggle RFID reader outage', targets: ['reader'] },
  OCCLUDE_TAG: { label: 'Occlude RFID tag', targets: ['item'] },
} as const;

type Scenario = keyof typeof SCENARIOS;
type ScenarioTarget = typeof SCENARIOS[Scenario]['targets'][number];

export const SimulationLabView: React.FC<{
  assets: Asset[];
  zones: WarehouseZone[];
  inventory: InventoryItem[];
  readers: RfidReader[];
  gateways: BleGateway[];
  simRunning: boolean;
  onRefresh: () => void;
}> = ({ assets, zones, inventory, readers, gateways, simRunning, onRefresh }) => {
  const [scenario, setScenario] = useState<Scenario>('MOVE_CART');
  const [selection, setSelection] = useState<Partial<Record<ScenarioTarget, string>>>({});
  const [actionLog, setActionLog] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const options = {
    asset: assets.map((asset) => ({ id: asset.id, label: asset.code + ' · ' + asset.name })),
    zone: zones.map((zone) => ({ id: zone.id, label: zone.code + ' · ' + zone.name })),
    item: inventory.map((item) => ({ id: item.id, label: item.id + ' · ' + item.sku_code })),
    reader: readers.map((reader) => ({ id: reader.id, label: deviceLabel('reader', reader, zones, true) + ' · ' + reader.status })),
    gateway: gateways.map((gateway) => ({ id: gateway.id, label: deviceLabel('gateway', gateway, zones, true) + ' · ' + gateway.status })),
  };
  const labels = { asset: 'Target cart or tote', zone: 'Target zone', item: 'Target RFID item', reader: 'Target RFID reader', gateway: 'Target BLE gateway' };
  const getTarget = (target: ScenarioTarget) => {
    const value = selection[target];
    return options[target].find((option) => option.id === value)?.id ?? options[target][0]?.id;
  };

  const run = async (endpoint: string, body?: object, fallback?: string) => {
    setPending(true);
    setError('');
    try {
      const result = await apiFetch<{ message?: string; ok?: boolean }>(endpoint, { method: 'POST', body: body && JSON.stringify(body) });
      if (result.ok === false) throw new Error(result.message || 'Could not complete the simulator action.');
      const message = result.message ?? fallback;
      if (message) setActionLog((prev) => [new Date().toLocaleTimeString() + ' · ' + message, ...prev].slice(0, 8));
      onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not complete the simulator action.');
    } finally {
      setPending(false);
    }
  };

  const runScenario = () => {
    const targets: readonly ScenarioTarget[] = SCENARIOS[scenario].targets;
    const reader = readers.find((device) => device.id === getTarget('reader'));
    const gateway = gateways.find((device) => device.id === getTarget('gateway'));
    const device = scenario === 'TOGGLE_READER' ? reader : scenario === 'TOGGLE_GATEWAY' ? gateway : undefined;
    void run('/simulator/scenario', {
      scenario,
      assetId: targets.includes('asset') ? getTarget('asset') : undefined,
      zoneId: targets.includes('zone') ? getTarget('zone') : undefined,
      itemId: targets.includes('item') ? getTarget('item') : undefined,
      deviceId: device?.id,
      online: device ? device.status !== 'ONLINE' : scenario === 'OCCLUDE_TAG' ? true : undefined,
    }, 'Scenario completed.');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4">
        <div>
          <h2 className="font-display text-base font-bold">Warehouse simulation</h2>
          <p className="mt-1 text-sm text-slate-600">Simulator {simRunning ? 'running' : 'paused'}. Scenarios can change warehouse simulation records.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pending}
            onClick={() => simRunning ? run('/simulator/stop', undefined, 'Simulation stopped.') : run('/simulator/start', { intervalMs: 2500 }, 'Simulation started.')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm font-semibold text-sky-800 disabled:opacity-50">
            {simRunning ? <Square className="size-3.5" /> : <Play className="size-3.5" />} {simRunning ? 'Stop simulation' : 'Start simulation'}
          </button>
          <button type="button" disabled={pending} onClick={() => run('/simulator/reset', undefined, 'Warehouse restored to its baseline.')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50">
            <RotateCcw className="size-3.5" /> Reset warehouse
          </button>
        </div>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); runScenario(); }} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-display text-base font-bold">Run a scenario</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-0 gap-1 text-sm font-medium">
            Scenario
            <select value={scenario} onChange={(event) => setScenario(event.target.value as Scenario)} className="max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
              {Object.entries(SCENARIOS).map(([key, config]) => <option key={key} value={key}>{config.label}</option>)}
            </select>
          </label>
          {SCENARIOS[scenario].targets.map((target) => (
            <label key={target} className="grid min-w-0 gap-1 text-sm font-medium">
              {labels[target]}
              <select value={getTarget(target) ?? ''} onChange={(event) => setSelection({ ...selection, [target]: event.target.value })}
                className="max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                {options[target].length === 0 && <option value="">No targets available</option>}
                {options[target].map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          ))}
        </div>
        <button type="submit" disabled={pending || SCENARIOS[scenario].targets.some((target) => !getTarget(target))}
          className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50">
          {pending ? 'Working…' : 'Run scenario'}
        </button>
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      </form>
      {actionLog.length > 0 && <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-display text-base font-bold">Scenario activity</h2>
        <ul role="log" className="mt-2 space-y-1 text-sm text-slate-600">
          {actionLog.map((line, index) => <li key={line + index}>{line}</li>)}
        </ul>
      </section>}
    </div>
  );
};

export const ReportsAndAdminView: React.FC = () => {
  const [reportType, setReportType] = useState('asset_tracking');
  const [view, setView] = useState<'reports' | 'users'>('reports');
  const [reportStatus, setReportStatus] = useState('Loading report…');
  const [userStatus, setUserStatus] = useState('Loading users…');
  const [reportRows, setReportRows] = useState<Array<Record<string, unknown>>>([]);
  const [users, setUsers] = useState<Array<{ id: string; email: string; full_name: string; role: string; is_active: number }>>([]);
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState('Operator');

  useEffect(() => {
    let current = true;
    apiFetch<{ rows: Array<Record<string, unknown>> }>('/reports?type=' + encodeURIComponent(reportType))
      .then(({ rows }) => { if (current) { setReportRows(rows); setReportStatus(rows.length ? '' : 'This report has no records.'); } })
      .catch(() => { if (current) setReportStatus('Could not load the report.'); });
    return () => { current = false; };
  }, [reportType]);

  const loadUsers = () => {
    apiFetch<{ users: typeof users }>('/users')
      .then((result) => { setUsers(result.users); setUserStatus(result.users.length ? '' : 'No users found.'); })
      .catch((error) => setUserStatus(error instanceof Error ? error.message : 'Could not load users.'));
  };

  useEffect(() => {
    if (view === 'users') loadUsers();
  }, [view]);

  const exportCsv = () => {
    if (reportRows.length === 0) return;
    const keys = Object.keys(reportRows[0]);
    const csv = [keys.join(','), ...reportRows.map((r) => keys.map((k) => JSON.stringify(r[k] ?? '')).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reportType}_report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportExcel = () => {
    if (reportRows.length === 0) return;
    const ws = XLSX.utils.json_to_sheet(reportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, reportType.slice(0, 30));
    XLSX.writeFile(wb, `${reportType}_report.xlsx`);
  };

  const cols = reportRows[0] ? Object.keys(reportRows[0]).filter((column) => column !== 'location_confidence') : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white p-3" role="group" aria-label="Reports and users">
        {(['reports', 'users'] as const).map((tab) => (
          <button type="button" key={tab} aria-pressed={view === tab} onClick={() => setView(tab)}
            className={'rounded-lg px-3 py-1.5 text-sm font-semibold ' + (view === tab ? 'bg-sky-100 text-sky-900' : 'hover:bg-slate-100')}>
            {tab === 'reports' ? 'Reports' : 'User management'}
          </button>
        ))}
      </div>
      {view === 'reports' && <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="font-display text-lg font-semibold text-black">Operational Reports</h3>
            <select
              aria-label="Report type"
              value={reportType}
              onChange={(e) => {
                setReportRows([]);
                setReportStatus('Loading report…');
                setReportType(e.target.value);
              }}
              className="border border-slate-300 rounded-md px-3 py-1.5 text-sm"
            >
              <option value="asset_tracking">Asset Tracking</option>
              <option value="inventory_location">Inventory Location</option>
              <option value="movement_history">Movement History</option>
              <option value="misplacement">Misplaced Inventory</option>
              <option value="device_health">Device Health</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            {reportRows.length > 0 && <span className="text-black">{reportRows.length} records</span>}
            <button
              type="button"
              disabled={!reportRows.length}
              onClick={exportCsv}
              className="px-3 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 font-medium"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              disabled={!reportRows.length}
              onClick={exportExcel}
              className="px-3 py-1.5 bg-sky-600 text-white rounded-lg hover:bg-sky-700 inline-flex items-center gap-1.5 font-medium"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Excel (.xlsx)
            </button>
          </div>
        </div>

        {reportStatus && <p role="status" className="px-4 py-3 text-base text-black">{reportStatus}</p>}
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-base text-left text-black">
            <thead className="bg-slate-50 border-b border-slate-200 text-black sticky top-0">
              <tr>
                {cols.map((c) => (
                  <th key={c} className="py-2 px-3 font-medium">
                    {c.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase())}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reportRows.slice(0, 30).map((row, idx) => (
                <tr key={idx}>
                  {cols.map((c) => (
                    <td key={c} title={String(row[c] ?? '')} className="py-2.5 px-3 text-black truncate max-w-[280px]">
                      {c === 'congestion_probability' && typeof row[c] === 'number' ? <PercentageBadge value={Number(row[c]) * 100} metric="risk" blackText /> : String(row[c] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>}

      {view === 'users' && <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
        <h3 className="font-display text-sm font-semibold text-slate-900">User Management & Access Roles</h3>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newUserEmail || !newUserName) return;
            await apiFetch('/users', {
              method: 'POST',
              body: JSON.stringify({ email: newUserEmail, full_name: newUserName, password: 'DemoPass2026!', role: newUserRole }),
            });
            setNewUserEmail('');
            setNewUserName('');
            loadUsers();
          }}
          className="flex flex-wrap items-end gap-2 text-xs"
        >
          <input
            type="email"
            required
            aria-label="User email"
            placeholder="Email"
            value={newUserEmail}
            onChange={(e) => setNewUserEmail(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md w-48"
          />
          <input
            required
            aria-label="Full name"
            placeholder="Full name"
            value={newUserName}
            onChange={(e) => setNewUserName(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md w-44"
          />
          <select
            aria-label="Access role"
            value={newUserRole}
            onChange={(e) => setNewUserRole(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="Admin">Admin</option>
            <option value="Supervisor">Supervisor</option>
            <option value="Operator">Operator</option>
            <option value="Viewer">Viewer</option>
          </select>
          <button type="submit" className="px-3 py-1.5 bg-sky-700 text-white rounded-md font-medium">
            Add User
          </button>
        </form>

        <div className="overflow-x-auto"><table className="w-full text-xs text-left border-t border-slate-200">
          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
            <tr>
              <th className="py-2 px-3 font-medium">Name</th>
              <th className="py-2 px-3 font-medium">Email</th>
              <th className="py-2 px-3 font-medium">Role</th>
              <th className="py-2 px-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="py-2 px-3 font-medium text-slate-900">{u.full_name}</td>
                <td className="py-2 px-3 font-mono text-slate-600">{u.email}</td>
                <td className="py-2 px-3 font-medium">{u.role}</td>
                <td className="py-2 px-3 text-emerald-700">{u.is_active ? 'Active' : 'Disabled'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {userStatus && <p role="status" className="text-sm text-slate-600">{userStatus}</p>}
      </div>}
    </div>
  );
};
