import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  FileText,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Radio,
  Route,
  Server,
} from 'lucide-react';
import { apiFetch, clearAuth, getStoredToken, getStoredUser, useLiveWebSocket } from './services/api';
import { LoginView } from './components/LoginView';
import { OverviewSection } from './components/OverviewSection';
import { WarehouseLeafletMap } from './components/WarehouseLeafletMap';
import { AssetHistoryDrawer, InventoryAnalyticsView, LiveTrackingView } from './components/TrackingAndInventorySection';
import { FlowAndCongestionView } from './components/AnalyticsAndOptimizationSection';
import { AlertsCenterView, DevicesAndRegistryView } from './components/OperationsSection';
import { ReportsAndAdminView, SimulationLabView } from './components/SimAndAdminSection';
import { LiveGatewaySection } from './components/LiveGatewaySection';
import type {
  AlertItem,
  AoaAnchor,
  Asset,
  AuthUser,
  BleGateway,
  InventoryItem,
  Rack,
  RfidReader,
  StorageBin,
  Warehouse,
  WarehouseZone,
} from './types/platform';

type NavTab =
  | 'overview'
  | 'map'
  | 'tracking'
  | 'inventory'
  | 'flow'
  | 'alerts'
  | 'devices'
  | 'gateway'
  | 'simulator'
  | 'reports';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'map', label: 'Warehouse Map', icon: MapIcon },
  { id: 'tracking', label: 'Live Tracking', icon: Activity },
  { id: 'inventory', label: 'RFID Inventory', icon: Box },
  { id: 'flow', label: 'Flow & Congestion', icon: Route },
  { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
  { id: 'devices', label: 'Devices', icon: Radio },
  { id: 'gateway', label: 'Live Gateway', icon: Server },
  { id: 'simulator', label: 'Simulator', icon: FlaskConical },
  { id: 'reports', label: 'Reports & Users', icon: FileText },
];

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(() => (getStoredToken() ? getStoredUser() : null));
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);

  const [warehouse, setWarehouse] = useState<Warehouse | null>(null);
  const [zones, setZones] = useState<WarehouseZone[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [bins, setBins] = useState<StorageBin[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [skus, setSkus] = useState<Array<{ id: string; sku_code: string; name: string }>>([]);
  const [readers, setReaders] = useState<RfidReader[]>([]);
  const [gateways, setGateways] = useState<BleGateway[]>([]);
  const [beacons, setBeacons] = useState<
    Array<{ id: string; mac_address: string; asset_id: string | null; adv_interval_ms: number; battery_pct: number; last_rssi: number | null; status: string }>
  >([]);
  const [anchors, setAnchors] = useState<AoaAnchor[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [congestionMap, setCongestionMap] = useState<Record<string, number>>({});
  const [simRunning, setSimRunning] = useState(false);
  const [gatewayActive, setGatewayActive] = useState(false);
  const [gatewayDispatchRev, setGatewayDispatchRev] = useState(0);

  const [kpis, setKpis] = useState({
    totalRfidTags: 0,
    misplacedCount: 0,
    totalAssets: 0,
    movingAssets: 0,
    stationaryAssets: 0,
    dwellAlertCount: 0,
    congestionAlertCount: 0,
    activeReaders: 0,
    totalReaders: 0,
    activeGateways: 0,
    totalGateways: 0,
    activeAnchors: 0,
    totalAnchors: 0,
  });
  const [inventoryByZone, setInventoryByZone] = useState<Array<{ zone_name: string; item_count: number; misplaced_count: number }>>([]);
  const [avgDwellByZone, setAvgDwellByZone] = useState<Array<{ zone_name: string; avg_dwell_sec: number; transitions: number }>>([]);

  const refreshAll = useCallback(async () => {
    if (!getStoredToken()) return;
    try {
      const [ov, zn, rk, bn, asRes, invRes, devRes, alRes, congRes, simRes, gwRes] = await Promise.all([
        apiFetch<{
          warehouse: Warehouse;
          kpis: typeof kpis;
          inventoryByZone: typeof inventoryByZone;
          avgDwellByZone: typeof avgDwellByZone;
        }>('/analytics/overview'),
        apiFetch<{ zones: WarehouseZone[] }>('/zones'),
        apiFetch<{ racks: Rack[] }>('/racks'),
        apiFetch<{ bins: StorageBin[] }>('/bins'),
        apiFetch<{ assets: Asset[] }>('/assets'),
        apiFetch<{ items: InventoryItem[]; skus: typeof skus }>('/inventory'),
        apiFetch<{ readers: RfidReader[]; gateways: BleGateway[]; beacons: typeof beacons; anchors: AoaAnchor[] }>('/devices'),
        apiFetch<{ alerts: AlertItem[] }>('/alerts'),
        apiFetch<{ forecasts: Array<{ zone_id: string; congestion_probability: number }> }>('/congestion'),
        apiFetch<{ running: boolean }>('/simulator/status'),
        apiFetch<{ pollingEnabled: boolean }>('/gateway/live/status'),
      ]);

      setWarehouse(ov.warehouse);
      setKpis(ov.kpis);
      setInventoryByZone(ov.inventoryByZone);
      setAvgDwellByZone(ov.avgDwellByZone);
      setZones(zn.zones);
      setRacks(rk.racks);
      setBins(bn.bins);
      setAssets(asRes.assets);
      setInventory(invRes.items);
      setSkus(invRes.skus);
      setReaders(devRes.readers);
      setGateways(devRes.gateways);
      setBeacons(devRes.beacons);
      setAnchors(devRes.anchors);
      setAlerts(alRes.alerts);
      setSimRunning(simRes.running);
      setGatewayActive(gwRes.pollingEnabled);

      const cMap: Record<string, number> = {};
      for (const f of congRes.forecasts) cMap[f.zone_id] = f.congestion_probability;
      setCongestionMap(cMap);
    } catch {
      // handled by unauthorized listener if 401
    }
  }, []);

  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('aiot:unauthorized', onUnauthorized);
    return () => window.removeEventListener('aiot:unauthorized', onUnauthorized);
  }, []);

  useEffect(() => {
    if (user) {
      refreshAll();
    }
  }, [user, refreshAll]);

  const { connected: wsConnected } = useLiveWebSocket(
    useCallback(
      (event) => {
        if (event === 'gateway:dispatch') {
          setGatewayDispatchRev((prev) => prev + 1);
          refreshAll();
          return;
        }
        if (
          event === 'telemetry:tick' ||
          event === 'fusion:update' ||
          event === 'alert:updated' ||
          event === 'device:status' ||
          event === 'simulator:state' ||
          event === 'simulator:reset' ||
          event === 'warehouse:updated'
        ) {
          refreshAll();
        }
      },
      [refreshAll]
    ),
    Boolean(user)
  );

  if (!user) {
    return (
      <LoginView
        onSuccess={(u) => {
          setUser(u);
        }}
      />
    );
  }

  const openAlertCount = alerts.filter((a) => ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED'].includes(a.status)).length;
  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab);

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Dark Navy Enterprise Sidebar */}
      <aside className="w-60 shrink-0 bg-slate-900 text-slate-200 flex flex-col border-r border-slate-800">
        <div className="px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2 text-sky-400">
            <Radio className="w-4 h-4 shrink-0" />
            <span className="font-display font-bold text-sm tracking-tight text-white">Hybrid RFID/BLE</span>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  active ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'alerts' && openAlertCount > 0 && (
                  <span className="font-mono text-[11px] font-semibold text-amber-300 tabular-nums">{openAlertCount}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs">
          <div className="font-medium text-white truncate">{user.full_name}</div>
          <div className="text-slate-400 mt-0.5 truncate">{user.role}</div>
          <button
            type="button"
            onClick={() => {
              clearAuth();
              setUser(null);
            }}
            className="mt-3 w-full px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md flex items-center justify-center gap-1.5 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-2 text-sm whitespace-nowrap shrink-0">
            <span className="text-slate-500">{warehouse?.name ?? 'Facility'}</span>
            <span className="text-slate-300">/</span>
            <span className="font-display font-semibold text-slate-900">{activeNav?.label}</span>
          </div>

          <div className="flex items-center gap-3 text-xs whitespace-nowrap shrink-0">
            <span className="flex items-center gap-1.5 text-slate-600">
              <span className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-600' : 'bg-slate-400'}`} />
              <span>{wsConnected ? 'Live' : 'Reconnecting'}</span>
            </span>
            <span className="text-slate-300">|</span>
            <button
              type="button"
              onClick={() => setActiveTab('gateway')}
              className="text-slate-700 hover:text-sky-700 font-medium transition-colors"
            >
              Gateway API: {gatewayActive ? 'Polling' : 'Manual'}
            </button>
            <span className="text-slate-300">|</span>
            <span className="text-slate-700 font-medium">
              Simulator: {simRunning ? 'Running' : 'Paused'}
            </span>
          </div>
        </header>

        <main className="flex-1 p-6 overflow-y-auto">
          {!warehouse ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading...</div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewSection
                  warehouse={warehouse}
                  kpis={kpis}
                  zones={zones}
                  racks={racks}
                  assets={assets}
                  readers={readers}
                  gateways={gateways}
                  anchors={anchors}
                  inventory={inventory}
                  alerts={alerts}
                  inventoryByZone={inventoryByZone}
                  congestionMap={congestionMap}
                  selectedAssetId={selectedAssetId}
                  onSelectAsset={setSelectedAssetId}
                  onNavigate={(t) => setActiveTab(t as NavTab)}
                />
              )}

              {activeTab === 'map' && (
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
                  onSelectAsset={setSelectedAssetId}
                  onWarehouseUpdated={refreshAll}
                />
              )}

              {activeTab === 'tracking' && (
                <LiveTrackingView
                  assets={assets}
                  onSelectAsset={setSelectedAssetId}
                  onRunFusion={async () => {
                    await apiFetch('/fusion/run', { method: 'POST' });
                    refreshAll();
                  }}
                />
              )}

              {activeTab === 'inventory' && (
                <InventoryAnalyticsView
                  inventory={inventory}
                  inventoryByZone={inventoryByZone}
                  skus={skus}
                  bins={bins}
                  onRefresh={refreshAll}
                />
              )}

              {activeTab === 'flow' && <FlowAndCongestionView avgDwellByZone={avgDwellByZone} />}

              {activeTab === 'alerts' && <AlertsCenterView alerts={alerts} onRefresh={refreshAll} />}

              {activeTab === 'devices' && (
                <DevicesAndRegistryView
                  warehouse={warehouse}
                  readers={readers}
                  gateways={gateways}
                  anchors={anchors}
                  beacons={beacons}
                  assets={assets}
                  onRefresh={refreshAll}
                />
              )}

              {activeTab === 'gateway' && (
                <LiveGatewaySection dispatchRevision={gatewayDispatchRev} onDataSynced={refreshAll} />
              )}

              {activeTab === 'simulator' && (
                <SimulationLabView
                  assets={assets}
                  zones={zones}
                  inventory={inventory}
                  readers={readers}
                  gateways={gateways}
                  simRunning={simRunning}
                  onRefresh={refreshAll}
                />
              )}

              {activeTab === 'reports' && <ReportsAndAdminView />}
            </>
          )}
        </main>
      </div>

      <AssetHistoryDrawer assetId={selectedAssetId} onClose={() => setSelectedAssetId(null)} />
    </div>
  );
}
