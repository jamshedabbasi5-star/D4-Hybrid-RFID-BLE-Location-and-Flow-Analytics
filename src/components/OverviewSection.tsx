import React from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, ArrowUpRight, Radio } from 'lucide-react';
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
  onNavigate: (tab: string) => void;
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
}) => {
  const openAlerts = alerts.filter((a) => ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED'].includes(a.status));

  const positioningLabel =
    warehouse.positioning_mode === 'BLE_AOA'
      ? 'BLE AoA Positioning Mode · Sub-meter azimuth/elevation triangulation active'
      : warehouse.positioning_mode === 'BLE_RSSI_ZONE'
        ? 'BLE RSSI Zone Estimation Mode · Zone-level probability estimation only'
        : 'Simulated Positioning Mode · Simulated RFID, BLE, and AoA telemetry active';

  return (
    <div className="space-y-6">
      {/* Positioning Mode Banner */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-sm">
          <Radio className="w-4 h-4 text-sky-700 shrink-0" />
          <span className="font-medium text-slate-900">{positioningLabel}</span>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('devices')}
          className="text-xs font-medium text-sky-700 hover:text-sky-800 inline-flex items-center gap-1 whitespace-nowrap"
        >
          <span>Configure Mode</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Core KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">RFID Tags</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">{kpis.totalRfidTags}</div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">{kpis.misplacedCount} misplaced</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">BLE Assets</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">{kpis.totalAssets}</div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            {kpis.movingAssets} moving · {kpis.stationaryAssets} idle
          </div>
        </div>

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

      {/* Interactive Facility Map + Active Alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8">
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

        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <h3 className="font-display text-sm font-semibold text-slate-900">Actionable Alerts</h3>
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
                No active alerts. Warehouse operations nominal.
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
                  <div className="text-[11px] text-slate-500 mt-1">{al.location_label}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Inventory Breakdown by Zone */}
      <div className="bg-white border border-slate-200 rounded-lg p-4">
        <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">RFID Inventory by Warehouse Zone</h3>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={inventoryByZone} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="zone_name" tick={{ fontSize: 11, fill: '#475569' }} />
              <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
              <Tooltip />
              <Bar dataKey="item_count" name="Tagged Items" fill="#0f766e" radius={[4, 4, 0, 0]} />
              <Bar dataKey="misplaced_count" name="Misplaced" fill="#dc2626" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
};
