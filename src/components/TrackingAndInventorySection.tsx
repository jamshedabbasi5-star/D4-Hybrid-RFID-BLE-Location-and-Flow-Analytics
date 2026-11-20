import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { PackagePlus, Search, X } from 'lucide-react';
import { apiFetch } from '../services/api';
import type { Asset, InventoryItem, StorageBin } from '../types/platform';

interface AssetDrawerProps {
  assetId: string | null;
  onClose: () => void;
}

export const AssetHistoryDrawer: React.FC<AssetDrawerProps> = ({ assetId, onClose }) => {
  const [data, setData] = useState<{
    asset: Asset;
    positions: Array<{ id: string; zone_id: string; x: number; y: number; uncertainty_m: number; speed_mps: number; recorded_at: string }>;
    transitions: Array<{ id: string; from_zone_id: string; to_zone_id: string; dwell_before_sec: number; transition_ts: string }>;
    fusion: Array<{ id: string; zone_probabilities_json: string; evidence_json: string; inference_mode: string; model_version: string; computed_at: string }>;
    items: Array<{ id: string; epc: string; sku_code: string; sku_name: string }>;
  } | null>(null);

  useEffect(() => {
    if (!assetId) {
      setData(null);
      return;
    }
    apiFetch<typeof data>(`/assets/${assetId}/history`)
      .then(setData)
      .catch(() => setData(null));
  }, [assetId]);

  if (!assetId || !data) return null;

  const latestFusion = data.fusion[0];
  const zoneProbs = latestFusion ? (JSON.parse(latestFusion.zone_probabilities_json) as Record<string, number>) : {};
  const evidence = latestFusion ? (JSON.parse(latestFusion.evidence_json) as string[]) : [];

  return (
    <div className="fixed inset-y-0 right-0 z-40 w-full max-w-md bg-white border-l border-slate-200 shadow-2xl flex flex-col">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white">
        <div>
          <div className="text-xs text-slate-400 font-mono">{data.asset.code} · {data.asset.asset_type}</div>
          <h3 className="font-display text-base font-semibold">{data.asset.name}</h3>
        </div>
        <button type="button" onClick={onClose} className="p-1.5 text-slate-300 hover:text-white">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 overflow-y-auto space-y-5 flex-1 text-xs">
        <div className="grid grid-cols-2 gap-3 pb-4 border-b border-slate-200">
          <div>
            <div className="text-slate-500">Current Zone</div>
            <div className="font-semibold text-slate-900 mt-0.5">{data.asset.current_zone_id}</div>
          </div>
          <div>
            <div className="text-slate-500">Movement State</div>
            <div className="font-semibold text-slate-900 mt-0.5">{data.asset.movement_state}</div>
          </div>
          <div>
            <div className="text-slate-500">Confidence / Uncertainty</div>
            <div className="font-mono tabular-nums text-slate-900 mt-0.5">
              {(data.asset.location_confidence * 100).toFixed(1)}% · ±{data.asset.position_uncertainty_m}m
            </div>
          </div>
          <div>
            <div className="text-slate-500">Sensor Reliability</div>
            <div className="font-mono tabular-nums text-slate-900 mt-0.5">
              {(data.asset.sensor_reliability * 100).toFixed(1)}%
            </div>
          </div>
        </div>

        <div>
          <h4 className="font-semibold text-slate-900 mb-2">Zone Probability Posterior</h4>
          <div className="space-y-1.5">
            {Object.entries(zoneProbs)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 4)
              .map(([z, prob]) => (
                <div key={z} className="flex items-center gap-2">
                  <span className="w-20 font-mono text-slate-700">{z}</span>
                  <div className="flex-1 h-2 bg-slate-100 rounded overflow-hidden">
                    <div className="h-full bg-sky-700" style={{ width: `${Math.round(prob * 100)}%` }} />
                  </div>
                  <span className="w-12 text-right font-mono tabular-nums text-slate-700">{(prob * 100).toFixed(1)}%</span>
                </div>
              ))}
          </div>
          {evidence.length > 0 && (
            <ul className="mt-2.5 space-y-1 text-slate-600 list-disc pl-4">
              {evidence.map((ev, i) => (
                <li key={i}>{ev}</li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h4 className="font-semibold text-slate-900 mb-2">Associated RFID Inventory ({data.items.length})</h4>
          {data.items.length === 0 ? (
            <p className="text-slate-500">No RFID items currently paired with this cart.</p>
          ) : (
            <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
              {data.items.map((it) => (
                <div key={it.id} className="px-3 py-2 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-slate-900">{it.sku_code}</div>
                    <div className="text-slate-500">{it.sku_name}</div>
                  </div>
                  <span className="font-mono text-slate-600">{it.epc.slice(-8)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <h4 className="font-semibold text-slate-900 mb-2">Recent Zone Transitions</h4>
          <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
            {data.transitions.slice(0, 8).map((tr) => (
              <div key={tr.id} className="px-3 py-2 flex items-center justify-between">
                <span className="font-mono text-slate-800">
                  {tr.from_zone_id} → {tr.to_zone_id}
                </span>
                <span className="font-mono tabular-nums text-slate-500">
                  dwell {tr.dwell_before_sec}s · {new Date(tr.transition_ts).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export const LiveTrackingView: React.FC<{
  assets: Asset[];
  onSelectAsset: (id: string) => void;
  onRunFusion: () => void;
}> = ({ assets, onSelectAsset, onRunFusion }) => {
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState('ALL');

  const filtered = assets.filter((a) => {
    const matchesText =
      a.code.toLowerCase().includes(search.toLowerCase()) ||
      a.name.toLowerCase().includes(search.toLowerCase()) ||
      (a.beacon_id ?? '').toLowerCase().includes(search.toLowerCase());
    const matchesState = stateFilter === 'ALL' || a.movement_state === stateFilter;
    return matchesText && matchesState;
  });

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              placeholder="Search asset, beacon ID..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-60"
            />
          </div>

          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md text-xs">
            {['ALL', 'MOVING', 'STATIONARY', 'DWELL_ANOMALY', 'SIGNAL_LOST'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStateFilter(st)}
                className={`px-2.5 py-1 rounded whitespace-nowrap ${
                  stateFilter === st ? 'bg-white text-slate-900 font-medium shadow-xs' : 'text-slate-600'
                }`}
              >
                {st === 'ALL' ? 'All States' : st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={onRunFusion}
          className="px-3.5 py-1.5 bg-slate-900 text-white text-xs font-medium rounded-md hover:bg-slate-800 whitespace-nowrap"
        >
          Run Sensor Fusion
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-medium">Asset ID</th>
                <th className="py-2.5 px-4 font-medium">Name</th>
                <th className="py-2.5 px-4 font-medium">BLE Beacon</th>
                <th className="py-2.5 px-4 font-medium">Current Zone</th>
                <th className="py-2.5 px-4 font-medium text-right">Position (m)</th>
                <th className="py-2.5 px-4 font-medium text-right">Confidence</th>
                <th className="py-2.5 px-4 font-medium text-right">Speed</th>
                <th className="py-2.5 px-4 font-medium text-right">Dwell</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Last Seen</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((a) => (
                <tr
                  key={a.id}
                  onClick={() => onSelectAsset(a.id)}
                  className="hover:bg-slate-50 cursor-pointer transition-colors"
                >
                  <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{a.code}</td>
                  <td className="py-2.5 px-4 text-slate-800">{a.name}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">
                    {a.beacon_id ?? '—'} {a.battery_pct !== undefined ? `· ${a.battery_pct}%` : ''}
                  </td>
                  <td className="py-2.5 px-4 text-slate-800">{a.zone_name ?? a.current_zone_id}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                    {a.positioning_mode === 'BLE_RSSI_ZONE'
                      ? `Zone (±${a.position_uncertainty_m}m)`
                      : a.est_x !== null && a.est_y !== null
                        ? `${a.est_x.toFixed(1)}, ${a.est_y.toFixed(1)}`
                        : '—'}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                    {(a.location_confidence * 100).toFixed(0)}%
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                    {a.speed_mps.toFixed(2)} m/s
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">{a.dwell_seconds}s</td>
                  <td className="py-2.5 px-4">
                    <span
                      className={`font-medium ${
                        a.movement_state === 'DWELL_ANOMALY' || a.movement_state === 'SIGNAL_LOST'
                          ? 'text-red-700'
                          : a.movement_state === 'MOVING'
                            ? 'text-blue-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {a.movement_state}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                    {new Date(a.last_seen).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export const InventoryAnalyticsView: React.FC<{
  inventory: InventoryItem[];
  inventoryByZone: Array<{ zone_name: string; item_count: number; misplaced_count: number }>;
  skus: Array<{ id: string; sku_code: string; name: string }>;
  bins: StorageBin[];
  onRefresh: () => void;
}> = ({ inventory, inventoryByZone, skus, bins, onRefresh }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [newEpc, setNewEpc] = useState('');
  const [newSkuId, setNewSkuId] = useState(skus[0]?.id ?? 'SKU-101');
  const [newBinId, setNewBinId] = useState(bins[0]?.id ?? 'BIN-A1-01');
  const [regMsg, setRegMsg] = useState('');

  const filtered = inventory.filter((it) => {
    const matchText =
      it.epc.toLowerCase().includes(search.toLowerCase()) ||
      it.sku_code.toLowerCase().includes(search.toLowerCase()) ||
      it.sku_name.toLowerCase().includes(search.toLowerCase());
    const matchStatus = statusFilter === 'ALL' || it.status === statusFilter;
    return matchText && matchStatus;
  });

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegMsg('');
    try {
      await apiFetch('/inventory', {
        method: 'POST',
        body: JSON.stringify({ epc: newEpc, sku_id: newSkuId, expected_bin_id: newBinId }),
      });
      setNewEpc('');
      setRegMsg('RFID EPC registered and assigned to storage bin.');
      onRefresh();
    } catch (err) {
      setRegMsg(err instanceof Error ? err.message : 'Registration failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4">
        <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">Inventory Distribution by Zone</h3>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={inventoryByZone} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="zone_name" tick={{ fontSize: 11, fill: '#475569' }} />
              <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
              <Tooltip />
              <Bar dataKey="item_count" name="Observed Items" fill="#0284c7" radius={[4, 4, 0, 0]} />
              <Bar dataKey="misplaced_count" name="Misplaced" fill="#dc2626" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Register RFID Item Form */}
      <form onSubmit={handleRegister} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">EPC-96 Hex Identifier</label>
          <input
            required
            placeholder="3034257BF468D48000000099"
            value={newEpc}
            onChange={(e) => setNewEpc(e.target.value)}
            className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-60"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">SKU</label>
          <select
            value={newSkuId}
            onChange={(e) => setNewSkuId(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
          >
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.sku_code} — {s.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Expected Storage Bin</label>
          <select
            value={newBinId}
            onChange={(e) => setNewBinId(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
          >
            {bins.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} ({b.zone_id})
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="px-3.5 py-1.5 bg-slate-900 text-white text-xs font-medium rounded-md hover:bg-slate-800 inline-flex items-center gap-1.5"
        >
          <PackagePlus className="w-3.5 h-3.5" />
          <span>Register EPC</span>
        </button>
        {regMsg && <span className="text-xs text-emerald-700 font-medium">{regMsg}</span>}
      </form>

      {/* Inventory Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              placeholder="Search EPC or SKU..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-64"
            />
          </div>
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md text-xs">
            {['ALL', 'IN_EXPECTED_BIN', 'MISPLACED', 'IN_TRANSIT', 'MISSING'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded whitespace-nowrap ${
                  statusFilter === st ? 'bg-white text-slate-900 font-medium shadow-xs' : 'text-slate-600'
                }`}
              >
                {st === 'ALL' ? 'All Items' : st.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto max-h-[440px] overflow-y-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
              <tr>
                <th className="py-2.5 px-3 font-medium">EPC</th>
                <th className="py-2.5 px-3 font-medium">SKU</th>
                <th className="py-2.5 px-3 font-medium">Expected Bin</th>
                <th className="py-2.5 px-3 font-medium">Observed Zone</th>
                <th className="py-2.5 px-3 font-medium">Associated Cart</th>
                <th className="py-2.5 px-3 font-medium text-right">RSSI</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Last Seen</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((it) => (
                <tr key={it.id} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-mono text-slate-800">{it.epc}</td>
                  <td className="py-2 px-3">
                    <div className="font-medium text-slate-900">{it.sku_code}</div>
                    <div className="text-slate-500 truncate max-w-[200px]">{it.sku_name}</div>
                  </td>
                  <td className="py-2 px-3 font-mono text-slate-700">{it.expected_bin_code}</td>
                  <td className="py-2 px-3 text-slate-700">{it.observed_zone_name ?? it.observed_zone_id ?? '—'}</td>
                  <td className="py-2 px-3 font-mono text-slate-700">{it.associated_asset_code ?? '—'}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700">
                    {it.last_rssi !== null ? `${it.last_rssi} dBm` : '—'}
                  </td>
                  <td className="py-2 px-3">
                    <span
                      className={`font-semibold ${
                        it.status === 'MISPLACED' || it.status === 'MISSING'
                          ? 'text-red-700'
                          : it.status === 'IN_TRANSIT'
                            ? 'text-blue-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {it.status}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500">
                    {new Date(it.last_seen).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
