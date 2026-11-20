import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { apiFetch } from '../services/api';
import type { AlertItem, AoaAnchor, Asset, BleGateway, PositioningMode, RfidReader, Warehouse } from '../types/platform';

export const AlertsCenterView: React.FC<{
  alerts: AlertItem[];
  onRefresh: () => void;
}> = ({ alerts, onRefresh }) => {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [notesById, setNotesById] = useState<Record<string, string>>({});

  const filtered = alerts.filter((a) => statusFilter === 'ALL' || a.status === statusFilter);

  const handleAction = async (alertId: string, action: string) => {
    await apiFetch(`/alerts/${alertId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, notes: notesById[alertId] || '' }),
    });
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-600" />
          <span className="text-sm font-semibold text-slate-900">Exception & Alert Queue ({filtered.length})</span>
        </div>
        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md text-xs">
          {['ALL', 'OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED', 'RESOLVED', 'DISMISSED'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 font-medium shadow-xs' : 'text-slate-600'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-500">
            No alerts matching filter "{statusFilter}".
          </div>
        ) : (
          filtered.map((al) => (
            <div key={al.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3 text-xs">
                  <span
                    className={`font-bold ${
                      al.severity === 'CRITICAL'
                        ? 'text-red-700'
                        : al.severity === 'HIGH'
                          ? 'text-amber-700'
                          : 'text-slate-700'
                    }`}
                  >
                    {al.severity}
                  </span>
                  <span className="font-semibold text-slate-900">{al.category.replace(/_/g, ' ')}</span>
                  <span className="text-slate-500 font-mono">
                    {al.id} · {al.location_label}
                  </span>
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500">
                  Status: <strong className="text-slate-800">{al.status}</strong> ·{' '}
                  {new Date(al.detected_at).toLocaleString()}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 font-medium mb-0.5">Evidence</div>
                  <p className="text-slate-800">{al.evidence}</p>
                </div>
                <div>
                  <div className="text-slate-500 font-medium mb-0.5">Recommended Action</div>
                  <p className="text-slate-800">{al.recommended_action}</p>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <input
                  placeholder="Operator investigation notes..."
                  value={notesById[al.id] ?? al.operator_notes ?? ''}
                  onChange={(e) => setNotesById({ ...notesById, [al.id]: e.target.value })}
                  className="flex-1 min-w-[220px] px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {['ACKNOWLEDGE', 'INVESTIGATE', 'RESOLVE', 'DISMISS', 'ESCALATE'].map((act) => (
                    <button
                      key={act}
                      type="button"
                      onClick={() => handleAction(al.id, act)}
                      className={`px-2.5 py-1.5 rounded font-medium border transition-colors whitespace-nowrap ${
                        act === 'RESOLVE'
                          ? 'bg-emerald-700 text-white border-emerald-700 hover:bg-emerald-800'
                          : act === 'ESCALATE'
                            ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {act[0] + act.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const DevicesAndRegistryView: React.FC<{
  warehouse: Warehouse;
  readers: RfidReader[];
  gateways: BleGateway[];
  anchors: AoaAnchor[];
  beacons: Array<{ id: string; mac_address: string; asset_id: string | null; adv_interval_ms: number; battery_pct: number; last_rssi: number | null; status: string }>;
  assets: Asset[];
  onRefresh: () => void;
}> = ({ warehouse, readers, gateways, anchors, beacons, assets, onRefresh }) => {
  const [subTab, setSubTab] = useState<'rfid' | 'ble' | 'aoa' | 'identity'>('rfid');
  const [mappings, setMappings] = useState<
    Array<{ id: string; epc: string; asset_code: string; sku_code: string; confidence: number; status: string; evidence_json: string; updated_at: string }>
  >([]);
  const [msg, setMsg] = useState('');

  const [rdrName, setRdrName] = useState('');
  const [rdrIp, setRdrIp] = useState('10.24.10.25');
  const [gwName, setGwName] = useState('');
  const [gwMac, setGwMac] = useState('CC:1B:E0:E2:10:99');

  const loadMappings = () => {
    apiFetch<{ mappings: typeof mappings }>('/identity-mappings')
      .then((r) => setMappings(r.mappings))
      .catch(() => {});
  };

  useEffect(() => {
    loadMappings();
  }, [subTab]);

  const switchPositioningMode = async (mode: PositioningMode) => {
    await apiFetch(`/warehouses/${warehouse.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ positioning_mode: mode }),
    });
    setMsg(`Positioning mode updated to ${mode}`);
    onRefresh();
  };

  const handleRegisterReader = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rdrName) return;
    await apiFetch('/rfid/readers', {
      method: 'POST',
      body: JSON.stringify({ name: rdrName, ip_address: rdrIp, zone_id: 'Z-BAYA' }),
    });
    setRdrName('');
    setMsg('RFID Reader registered.');
    onRefresh();
  };

  const handleRegisterGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gwName) return;
    await apiFetch('/ble/gateways', {
      method: 'POST',
      body: JSON.stringify({ name: gwName, mac_address: gwMac, zone_id: 'Z-AISLE' }),
    });
    setGwName('');
    setMsg('BLE Gateway registered.');
    onRefresh();
  };

  const handlePairBeacon = async (beaconId: string, assetId: string) => {
    await apiFetch(`/ble/beacons/${beaconId}/pair`, {
      method: 'POST',
      body: JSON.stringify({ asset_id: assetId || null }),
    });
    onRefresh();
  };

  const handleVerifyMapping = async (id: string, decision: 'CONFIRM' | 'REJECT') => {
    await apiFetch(`/identity-mappings/${id}/verify`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
    loadMappings();
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 bg-slate-200/70 p-1 rounded-lg text-xs">
          {[
            ['rfid', 'UHF RFID Readers'],
            ['ble', 'BLE Gateways & Beacons'],
            ['aoa', 'Positioning Mode & AoA Anchors'],
            ['identity', 'RFID/BLE Identity Verification'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key as typeof subTab)}
              className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
                subTab === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {msg && <span className="text-xs text-emerald-700 font-medium">{msg}</span>}
      </div>

      {subTab === 'rfid' && (
        <div className="space-y-4">
          <form onSubmit={handleRegisterReader} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reader Name</label>
              <input
                placeholder="Impinj R700 · Bay C"
                value={rdrName}
                onChange={(e) => setRdrName(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">LLRP IP Address</label>
              <input
                value={rdrIp}
                onChange={(e) => setRdrIp(e.target.value)}
                className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-40"
              />
            </div>
            <button type="submit" className="px-3.5 py-1.5 bg-slate-900 text-white text-xs font-medium rounded-md">
              Register UHF Reader
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Reader ID</th>
                  <th className="py-2.5 px-4 font-medium">Name / Vendor</th>
                  <th className="py-2.5 px-4 font-medium">Protocol / IP</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Last Heartbeat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {readers.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{r.id}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{r.name}</div>
                      <div className="text-slate-500">{r.vendor} · Zone {r.zone_id}</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">
                      {r.protocol} · {r.ip_address}:{r.port}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className={r.status === 'ONLINE' ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                        {r.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                      {new Date(r.last_heartbeat).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'ble' && (
        <div className="space-y-6">
          <form onSubmit={handleRegisterGateway} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Gateway Name</label>
              <input
                placeholder="Rigado Cascade · Receiving"
                value={gwName}
                onChange={(e) => setGwName(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">MAC Address</label>
              <input
                value={gwMac}
                onChange={(e) => setGwMac(e.target.value)}
                className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-44"
              />
            </div>
            <button type="submit" className="px-3.5 py-1.5 bg-slate-900 text-white text-xs font-medium rounded-md">
              Register BLE Gateway
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-800">BLE Gateways</div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-4 font-medium">Gateway ID</th>
                  <th className="py-2 px-4 font-medium">Name / Vendor</th>
                  <th className="py-2 px-4 font-medium">Ingest</th>
                  <th className="py-2 px-4 font-medium text-right">Packet Loss</th>
                  <th className="py-2 px-4 font-medium">Status</th>
                  <th className="py-2 px-4 font-medium text-right">Last Seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gateways.map((g) => (
                  <tr key={g.id}>
                    <td className="py-2 px-4 font-mono font-semibold text-slate-900">{g.id}</td>
                    <td className="py-2 px-4">{g.name} ({g.vendor})</td>
                    <td className="py-2 px-4 font-mono">{g.ingest_protocol} · {g.mac_address}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">{(g.packet_loss_rate * 100).toFixed(1)}%</td>
                    <td className="py-2 px-4">
                      <span className={g.status === 'ONLINE' ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                        {g.status}
                      </span>
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-500">
                      {new Date(g.last_seen).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-800">BLE Beacons & Asset Pairing</div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-4 font-medium">Beacon ID</th>
                  <th className="py-2 px-4 font-medium">MAC</th>
                  <th className="py-2 px-4 font-medium text-right">Battery</th>
                  <th className="py-2 px-4 font-medium text-right">Last RSSI</th>
                  <th className="py-2 px-4 font-medium">Paired Asset</th>
                  <th className="py-2 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {beacons.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2 px-4 font-mono font-semibold text-slate-900">{b.id}</td>
                    <td className="py-2 px-4 font-mono text-slate-600">{b.mac_address}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">{b.battery_pct}%</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">{b.last_rssi ?? '—'} dBm</td>
                    <td className="py-2 px-4">
                      <select
                        value={b.asset_id ?? ''}
                        onChange={(e) => handlePairBeacon(b.id, e.target.value)}
                        className="border border-slate-300 rounded px-2 py-1 text-xs"
                      >
                        <option value="">Unpaired</option>
                        {assets.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} — {a.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-4 font-medium text-emerald-700">{b.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'aoa' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">Operating Positioning Mode</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Separates calibrated BLE AoA CTE triangulation from RSSI zone estimation and simulation.
                </p>
              </div>
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs">
                {(
                  [
                    ['BLE_AOA', 'BLE AoA Positioning Mode'],
                    ['BLE_RSSI_ZONE', 'BLE RSSI Zone Estimation Mode'],
                    ['SIMULATED', 'Simulated Positioning Mode'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => switchPositioningMode(mode)}
                    className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
                      warehouse.positioning_mode === mode ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Anchor ID</th>
                  <th className="py-2.5 px-4 font-medium">Name / Network</th>
                  <th className="py-2.5 px-4 font-medium text-right">Coordinates (X, Y, Z)</th>
                  <th className="py-2.5 px-4 font-medium text-right">Calib Error</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {anchors.map((anc) => (
                  <tr key={anc.id}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{anc.id}</td>
                    <td className="py-2.5 px-4">
                      <div>{anc.name}</div>
                      <div className="font-mono text-slate-500">{anc.network_address}</div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {anc.x}m, {anc.y}m, {anc.z}m
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      ±{anc.calibration_error_m ?? '—'}m
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-emerald-700">{anc.status}</td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/aoa/anchors/${anc.id}/calibrate`, { method: 'POST', body: '{}' });
                          onRefresh();
                        }}
                        className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
                      >
                        Calibrate
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'identity' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-slate-900">RFID-to-BLE Identity Association Queue</h3>
            <span className="text-xs text-slate-500">Multi-cart ambiguities require human verification</span>
          </div>
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-medium">EPC / SKU</th>
                <th className="py-2.5 px-4 font-medium">Candidate Cart</th>
                <th className="py-2.5 px-4 font-medium text-right">Confidence</th>
                <th className="py-2.5 px-4 font-medium">Evidence</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Verify</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {mappings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    No active RFID/BLE associations yet.
                  </td>
                </tr>
              ) : (
                mappings.map((m) => {
                  const ev = JSON.parse(m.evidence_json) as string[];
                  return (
                    <tr key={m.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-mono font-semibold text-slate-900">{m.sku_code}</div>
                        <div className="font-mono text-slate-500">{m.epc.slice(-10)}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono font-semibold text-sky-700">{m.asset_code}</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">{(m.confidence * 100).toFixed(0)}%</td>
                      <td className="py-2.5 px-4 text-slate-600 max-w-md">{ev.join(' · ')}</td>
                      <td className="py-2.5 px-4 font-semibold">{m.status}</td>
                      <td className="py-2.5 px-4 text-right space-x-1.5">
                        <button
                          type="button"
                          onClick={() => handleVerifyMapping(m.id, 'CONFIRM')}
                          className="px-2 py-1 bg-emerald-700 text-white rounded hover:bg-emerald-800"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => handleVerifyMapping(m.id, 'REJECT')}
                          className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                        >
                          Reject
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
