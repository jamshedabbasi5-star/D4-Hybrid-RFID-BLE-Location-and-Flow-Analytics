import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, FileSpreadsheet, Play, RotateCcw, Square } from 'lucide-react';
import { apiFetch } from '../services/api';
import type { Asset, BleGateway, InventoryItem, RfidReader, WarehouseZone } from '../types/platform';

export const SimulationLabView: React.FC<{
  assets: Asset[];
  zones: WarehouseZone[];
  inventory: InventoryItem[];
  readers: RfidReader[];
  gateways: BleGateway[];
  simRunning: boolean;
  onRefresh: () => void;
}> = ({ assets, zones, inventory, readers, gateways, simRunning, onRefresh }) => {
  const [selectedAsset, setSelectedAsset] = useState(assets[0]?.id ?? 'ASSET-CART-01');
  const [selectedZone, setSelectedZone] = useState('Z-PACK');
  const [selectedItem, setSelectedItem] = useState(inventory[0]?.id ?? 'INV-001');
  const [selectedReader, setSelectedReader] = useState(readers[0]?.id ?? 'RDR-BAY-A');
  const [selectedGateway, setSelectedGateway] = useState(gateways[0]?.id ?? 'GW-AISLE-02');
  const [actionLog, setActionLog] = useState<string[]>([]);

  const runScenario = async (scenario: string, extra: Record<string, unknown> = {}) => {
    const res = await apiFetch<{ message: string }>('/simulator/scenario', {
      method: 'POST',
      body: JSON.stringify({ scenario, assetId: selectedAsset, zoneId: selectedZone, itemId: selectedItem, ...extra }),
    });
    setActionLog((prev) => [`[${new Date().toLocaleTimeString()}] ${res.message}`, ...prev].slice(0, 8));
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900">Hardware Simulator & Fault Injection</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Simulate cart motion, carton transfers, misplaced inventory, dwell anomalies, congestion, and sensor outages.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!simRunning ? (
            <button
              type="button"
              onClick={async () => {
                await apiFetch('/simulator/start', { method: 'POST', body: JSON.stringify({ intervalMs: 2500 }) });
                onRefresh();
              }}
              className="px-3.5 py-2 bg-emerald-700 text-white text-xs font-medium rounded-md hover:bg-emerald-800 inline-flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" /> Start Simulation
            </button>
          ) : (
            <button
              type="button"
              onClick={async () => {
                await apiFetch('/simulator/stop', { method: 'POST' });
                onRefresh();
              }}
              className="px-3.5 py-2 bg-amber-600 text-white text-xs font-medium rounded-md hover:bg-amber-700 inline-flex items-center gap-1.5"
            >
              <Square className="w-3.5 h-3.5" /> Stop Simulation
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              await apiFetch('/simulator/reset', { method: 'POST' });
              setActionLog(['Warehouse restored to clean baseline state.']);
              onRefresh();
            }}
            className="px-3.5 py-2 bg-white border border-slate-300 text-slate-800 text-xs font-medium rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset Warehouse
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Target Cart / Tote</label>
            <select
              value={selectedAsset}
              onChange={(e) => setSelectedAsset(e.target.value)}
              className="w-full border border-slate-300 rounded-md px-2.5 py-1.5"
            >
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Target Zone</label>
            <select
              value={selectedZone}
              onChange={(e) => setSelectedZone(e.target.value)}
              className="w-full border border-slate-300 rounded-md px-2.5 py-1.5"
            >
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.code} — {z.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Target RFID Item</label>
            <select
              value={selectedItem}
              onChange={(e) => setSelectedItem(e.target.value)}
              className="w-full border border-slate-300 rounded-md px-2.5 py-1.5"
            >
              {inventory.slice(0, 20).map((it) => (
                <option key={it.id} value={it.id}>
                  {it.id} · {it.sku_code}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">BLE Gateway</label>
            <select
              value={selectedGateway}
              onChange={(e) => setSelectedGateway(e.target.value)}
              className="w-full border border-slate-300 rounded-md px-2.5 py-1.5"
            >
              {gateways.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.id} ({g.status})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">RFID Reader</label>
            <select
              value={selectedReader}
              onChange={(e) => setSelectedReader(e.target.value)}
              className="w-full border border-slate-300 rounded-md px-2.5 py-1.5"
            >
              {readers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} ({r.status})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs pt-2">
          <button
            type="button"
            onClick={() => runScenario('MOVE_CART')}
            className="px-3 py-2 bg-slate-900 text-white rounded-md hover:bg-slate-800 text-left font-medium"
          >
            Move Cart to Zone
          </button>
          <button
            type="button"
            onClick={() => runScenario('TRANSFER_CARTON')}
            className="px-3 py-2 bg-sky-700 text-white rounded-md hover:bg-sky-800 text-left font-medium"
          >
            Transfer Carton to Cart
          </button>
          <button
            type="button"
            onClick={() => runScenario('MISPLACE_ITEM')}
            className="px-3 py-2 bg-amber-700 text-white rounded-md hover:bg-amber-800 text-left font-medium"
          >
            Misplace Item in Wrong Bay
          </button>
          <button
            type="button"
            onClick={() => runScenario('DWELL_ANOMALY')}
            className="px-3 py-2 bg-red-700 text-white rounded-md hover:bg-red-800 text-left font-medium"
          >
            Trigger Dwell Anomaly
          </button>
          <button
            type="button"
            onClick={() => runScenario('AISLE_CONGESTION')}
            className="px-3 py-2 bg-red-800 text-white rounded-md hover:bg-red-900 text-left font-medium"
          >
            Introduce Aisle Congestion
          </button>
          <button
            type="button"
            onClick={() => {
              const gw = gateways.find((g) => g.id === selectedGateway);
              runScenario('TOGGLE_GATEWAY', { deviceId: selectedGateway, online: gw?.status !== 'ONLINE' });
            }}
            className="px-3 py-2 border border-slate-300 bg-white text-slate-800 rounded-md hover:bg-slate-50 text-left font-medium"
          >
            Toggle BLE Gateway Outage
          </button>
          <button
            type="button"
            onClick={() => {
              const rdr = readers.find((r) => r.id === selectedReader);
              runScenario('TOGGLE_READER', { deviceId: selectedReader, online: rdr?.status !== 'ONLINE' });
            }}
            className="px-3 py-2 border border-slate-300 bg-white text-slate-800 rounded-md hover:bg-slate-50 text-left font-medium"
          >
            Toggle RFID Reader Outage
          </button>
          <button
            type="button"
            onClick={() => runScenario('OCCLUDE_TAG', { online: true })}
            className="px-3 py-2 border border-slate-300 bg-white text-slate-800 rounded-md hover:bg-slate-50 text-left font-medium"
          >
            Occlude RFID Tag
          </button>
        </div>

        {actionLog.length > 0 && (
          <div className="bg-slate-900 text-slate-200 rounded-md p-3 font-mono text-[11px] space-y-1 max-h-32 overflow-y-auto">
            {actionLog.map((line, idx) => (
              <div key={idx}>{line}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export const ReportsAndAdminView: React.FC = () => {
  const [reportType, setReportType] = useState('asset_tracking');
  const [reportRows, setReportRows] = useState<Array<Record<string, unknown>>>([]);
  const [users, setUsers] = useState<Array<{ id: string; email: string; full_name: string; role: string; is_active: number }>>([]);
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState('Operator');

  const loadReport = (t = reportType) => {
    apiFetch<{ rows: Array<Record<string, unknown>> }>(`/reports?type=${t}`)
      .then((r) => setReportRows(r.rows))
      .catch(() => {});
  };

  const loadUsers = () => {
    apiFetch<{ users: typeof users }>('/users').then((r) => setUsers(r.users)).catch(() => {});
  };

  useEffect(() => {
    loadReport();
    loadUsers();
  }, [reportType]);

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

  const cols = reportRows[0] ? Object.keys(reportRows[0]).slice(0, 8) : [];

  return (
    <div className="space-y-6">
      {/* Operational Reports */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="font-display text-sm font-semibold text-slate-900">Operational Reports</h3>
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="border border-slate-300 rounded-md px-3 py-1.5 text-xs"
            >
              <option value="asset_tracking">Asset Tracking</option>
              <option value="inventory_location">Inventory Location</option>
              <option value="movement_history">Movement History</option>
              <option value="misplacement">Misplaced Inventory</option>
              <option value="device_health">Device Health</option>
            </select>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={exportCsv}
              className="px-3 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 font-medium"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={exportExcel}
              className="px-3 py-1.5 bg-slate-900 text-white rounded-md hover:bg-slate-800 inline-flex items-center gap-1.5 font-medium"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Excel (.xlsx)
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
              <tr>
                {cols.map((c) => (
                  <th key={c} className="py-2 px-3 font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reportRows.slice(0, 30).map((row, idx) => (
                <tr key={idx}>
                  {cols.map((c) => (
                    <td key={c} className="py-2 px-3 font-mono text-slate-700 truncate max-w-[180px]">
                      {String(row[c] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* User Management & RBAC */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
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
            placeholder="Email"
            value={newUserEmail}
            onChange={(e) => setNewUserEmail(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md w-48"
          />
          <input
            placeholder="Full Name"
            value={newUserName}
            onChange={(e) => setNewUserName(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md w-44"
          />
          <select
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

        <table className="w-full text-xs text-left border-t border-slate-200">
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
    </div>
  );
};
