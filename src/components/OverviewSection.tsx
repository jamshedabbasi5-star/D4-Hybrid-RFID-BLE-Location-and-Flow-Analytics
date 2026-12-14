import { chartColors, chartTick, exceptionColor } from "./metricColors";
import React from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, Radio } from 'lucide-react';
import { WarehouseLeafletMap } from './WarehouseLeafletMap';
import type {
  AlertItem,
  AoaAnchor,
  Asset,
  BleGateway,
  InventoryItem,
  Rack,
  RfidReader,
  Warehouse,
  WarehouseZone,
} from '../types/platform';

interface OverviewKpis {
  totalRfidTags: number;
  misplacedCount: number;
  totalAssets: number;
  movingAssets: number;
  stationaryAssets: number;
  dwellAlertCount: number;
  congestionAlertCount: number;
  activeReaders: number;
  totalReaders: number;
  activeGateways: number;
  totalGateways: number;
  activeAnchors: number;
  totalAnchors: number;
}

interface OverviewSectionProps {
  warehouse: Warehouse;
  kpis: OverviewKpis;
  zones: WarehouseZone[];
  racks: Rack[];
  assets: Asset[];
  readers: RfidReader[];
  gateways: BleGateway[];
  anchors: AoaAnchor[];
  inventory: InventoryItem[];
  alerts: AlertItem[];
  inventoryByZone: Array<{ zone_name: string; item_count: number; misplaced_count: number }>;
  congestionMap: Record<string, number>;
  selectedAssetId: string | null;
  onSelectAsset: (id: string) => void;
  onNavigate: (tab: string, status?: string) => void;
  onOpenAlert: (alert: AlertItem) => void;
}

export const OverviewSection: React.FC<OverviewSectionProps> = ({
  warehouse,
  kpis,
  zones,
  racks,
  assets,
  readers,
  gateways,
  anchors,
  inventory,
  alerts,
  inventoryByZone,
  congestionMap,
  selectedAssetId,
  onSelectAsset,
  onNavigate,
  onOpenAlert,
}) => {
  const openAlerts = alerts.filter((a) => ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED'].includes(a.status));

  const positioningLabel =
    warehouse.positioning_mode === 'BLE_AOA'
      ? 'BLE AoA Mode'
      : warehouse.positioning_mode === 'BLE_RSSI_ZONE'
        ? 'BLE RSSI Zone Mode'
        : 'Simulated Mode';

  return (
    <div className="space-y-6">
      {/* Positioning Mode Banner */}
      <div className="workspace-hero rounded-xl px-5 py-5 flex flex-wrap items-center justify-between gap-4 text-white">
        <div className="flex items-center gap-3">
          <Radio className="size-8 shrink-0" />
          <div>
            <h1 className="font-display text-2xl font-extrabold tracking-tight sm:text-3xl">Warehouse Overview</h1>
            <p className="mt-1 text-sm">{warehouse.name} · {positioningLabel}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('devices')}
          className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-50"
        >
          Configure positioning
        </button>
      </div>

      {/* Core KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        <button type="button" onClick={() => onNavigate('inventory', kpis.misplacedCount ? 'MISPLACED' : 'ALL')}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-sky-400 hover:bg-sky-50">
          <div className="text-xs text-slate-500">RFID Tags</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">{kpis.totalRfidTags}</div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">{kpis.misplacedCount} misplaced</div>
        </button>

        <button type="button" onClick={() => onNavigate('tracking')}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-sky-400 hover:bg-sky-50">
          <div className="text-xs text-slate-500">BLE Assets</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">{kpis.totalAssets}</div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            {kpis.movingAssets} moving · {kpis.stationaryAssets} idle
          </div>
        </button>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">RFID Readers</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
            {kpis.activeReaders}/{kpis.totalReaders}
          </div>
          <div className={`text-xs mt-1 font-medium ${kpis.activeReaders === kpis.totalReaders ? 'text-emerald-700' : 'text-red-700'}`}>
            {kpis.activeReaders === kpis.totalReaders ? 'Online' : 'Degraded'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">BLE Gateways</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
            {kpis.activeGateways}/{kpis.totalGateways}
          </div>
          <div className={`text-xs mt-1 font-medium ${kpis.activeGateways === kpis.totalGateways ? 'text-emerald-700' : 'text-amber-700'}`}>
            {kpis.activeGateways === kpis.totalGateways ? 'Online' : 'Offline'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">AoA Anchors</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
            {kpis.activeAnchors}/{kpis.totalAnchors}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {warehouse.positioning_mode === 'BLE_RSSI_ZONE' ? 'RSSI Only' : 'Calibrated'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Active Alerts</div>
          <div className={`text-2xl font-display font-bold mt-1 tabular-nums ${openAlerts.length > 0 ? 'text-red-700' : 'text-slate-900'}`}>
            {openAlerts.length}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            {kpis.dwellAlertCount} dwell · {kpis.congestionAlertCount} congestion
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      {/* Inventory Breakdown by Zone */}
      <div className="order-2 xl:order-1 min-w-0 bg-white border border-slate-200 rounded-xl p-4">
        <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">RFID Inventory by Warehouse Zone</h3>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={inventoryByZone} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
              <XAxis dataKey="zone_name" tick={chartTick} />
              <YAxis tick={chartTick} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="item_count" name="Observed items" fill={chartColors.volume} radius={[4, 4, 0, 0]} />
              <Bar dataKey="misplaced_count" name="Misplaced" fill={exceptionColor} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
        <div className="order-1 xl:order-2 bg-white border border-slate-200 rounded-lg">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <h2 className="font-display text-base font-bold text-slate-900">Needs attention</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="text-xs font-medium text-sky-700 hover:underline"
            >
              View All ({openAlerts.length})
            </button>
          </div>
          <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto">
            {openAlerts.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No active alerts
              </div>
            ) : (
              openAlerts.slice(0, 6).map((al) => (
                <div key={al.id} className="p-3.5 hover:bg-slate-50 transition-colors">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`font-semibold ${
                        al.severity === 'CRITICAL'
                          ? 'text-red-700'
                          : al.severity === 'HIGH'
                            ? 'text-amber-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {al.severity} · {al.category.replace(/_/g, ' ')}
                    </span>
                    <span className="font-mono text-slate-400 tabular-nums">
                      {new Date(al.detected_at).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 mt-1 leading-relaxed">{al.evidence}</p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-600">{al.location_label}</span>
                    <button type="button" onClick={() => onOpenAlert(al)} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-800">View alert</button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

        <div className="min-w-0">
          <WarehouseLeafletMap
            warehouse={warehouse}
            zones={zones}
            racks={racks}
            assets={assets}
            readers={readers}
            gateways={gateways}
            anchors={anchors}
            inventory={inventory}
            alerts={alerts}
            congestionMap={congestionMap}
            selectedAssetId={selectedAssetId}
            onSelectAsset={onSelectAsset}
            compact
          />
        </div>
    </div>
  );
};
