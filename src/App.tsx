import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  FileText,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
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

const Warehouse3DMap = lazy(() => import('./components/Warehouse3DMap'));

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

const PAGE_DESCRIPTIONS: Record<NavTab, string> = {
  overview: '',
  map: 'Inspect warehouse zones, device coverage and asset movement.',
  tracking: 'Find an asset and inspect its latest estimated location.',
  inventory: 'Compare expected bins with observed locations and review inventory exceptions.',
  flow: 'Compare current occupancy with forecast demand.',
  alerts: 'Investigate exceptions affecting inventory, movement and equipment.',
  devices: 'Review device health, positioning and RFID/BLE identity associations.',
  gateway: 'Compare hardware observation time with gateway sync time.',
  simulator: 'Choose a warehouse scenario and inspect the result.',
  reports: 'Review operational records, export reports and manage workspace access.',
};

function readPage() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  return {
    tab: NAV_ITEMS.find((item) => item.id === params.get('page'))?.id ?? 'overview',
    alert: params.get('alert'),
    asset: params.get('asset'),
    zone: params.get('zone'),
    status: params.get('status') ?? 'ALL',
  };
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(() => (getStoredToken() ? getStoredUser() : null));
  const [page, setPage] = useState(readPage);
  const { tab: activeTab } = page;
  const [menuOpen, setMenuOpen] = useState(false);
  const [mapMode, setMapMode] = useState<'2d' | '3d'>('3d');
  const [mapAssetId, setMapAssetId] = useState<string | null | undefined>(undefined);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [failures, setFailures] = useState<string[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const refreshActive = useRef(false);
  const refreshQueued = useRef(false);

  useEffect(() => {
    const restorePage = () => {
      setPage(readPage());
      setSelectedAssetId(null);
      setMapAssetId(undefined);
    };
    window.addEventListener('hashchange', restorePage);
    return () => window.removeEventListener('hashchange', restorePage);
  }, []);

  const navigate = (tab: NavTab, context: Record<string, string | null | undefined> = {}) => {
    const params = new URLSearchParams({ page: tab });
    for (const [name, value] of Object.entries(context)) if (value) params.set(name, value);
    const hash = '#' + params.toString();
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    setPage(readPage());
    setSelectedAssetId(null);
    setMapAssetId(undefined);
    setMenuOpen(false);
    window.scrollTo(0, 0);
  };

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
  const [simRunning, setSimRunning] = useState<boolean | null>(null);
  const [gatewayActive, setGatewayActive] = useState<boolean | null>(null);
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

  const refreshAll = useCallback(async function refresh() {
    const token = getStoredToken();
    if (!token) return;
    if (refreshActive.current) {
      refreshQueued.current = true;
      return;
    }
    refreshActive.current = true;
    try {
      const [ov, zn, rk, bn, asRes, invRes, devRes, alRes, congRes, simRes, gwRes] = await Promise.allSettled([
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

      if (getStoredToken() !== token) return;
      if (ov.status === 'fulfilled') {
        setWarehouse(ov.value.warehouse);
        setKpis(ov.value.kpis);
        setInventoryByZone(ov.value.inventoryByZone);
        setAvgDwellByZone(ov.value.avgDwellByZone);
        setLastUpdated(new Date());
      }
      if (zn.status === 'fulfilled') setZones(zn.value.zones);
      if (rk.status === 'fulfilled') setRacks(rk.value.racks);
      if (bn.status === 'fulfilled') setBins(bn.value.bins);
      if (asRes.status === 'fulfilled') setAssets(asRes.value.assets);
      if (invRes.status === 'fulfilled') {
        setInventory(invRes.value.items);
        setSkus(invRes.value.skus);
      }
      if (devRes.status === 'fulfilled') {
        setReaders(devRes.value.readers);
        setGateways(devRes.value.gateways);
        setBeacons(devRes.value.beacons);
        setAnchors(devRes.value.anchors);
      }
      if (alRes.status === 'fulfilled') setAlerts(alRes.value.alerts);
      if (simRes.status === 'fulfilled') setSimRunning(simRes.value.running);
      if (gwRes.status === 'fulfilled') setGatewayActive(gwRes.value.pollingEnabled);
      if (congRes.status === 'fulfilled') {
        setCongestionMap(Object.fromEntries(congRes.value.forecasts.map((f) => [f.zone_id, f.congestion_probability])));
      }
      const requests = { overview: ov, zones: zn, racks: rk, bins: bn, tracking: asRes, inventory: invRes,
        devices: devRes, alerts: alRes, congestion: congRes, simulator: simRes, gateway: gwRes };
      setFailures(Object.entries(requests).flatMap(([label, result]) => result.status === 'rejected' ? [label] : []));
    } catch {
      if (getStoredToken() === token) setFailures(['overview']);
    } finally {
      refreshActive.current = false;
      if (refreshQueued.current) {
        refreshQueued.current = false;
        void refresh();
      }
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
        if (event === 'gateway:dispatch' || event === 'gateway:polling' || event === 'ws:connected') {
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
  const mode = warehouse && { SIMULATED: 'Simulated', BLE_RSSI_ZONE: 'BLE RSSI zones', BLE_AOA: 'BLE angle of arrival' }[warehouse.positioning_mode];
  const activeAlert = alerts.find((alert) => alert.id === page.alert);
  const assetForAlert = (alert: AlertItem) => assets.find((asset) =>
    alert.related_entity_type.toLowerCase() === 'asset' && [asset.id, asset.code].includes(alert.related_entity_id));
  const focusedAsset = assets.find((asset) => asset.id === page.asset);
  const needsWarehouse = activeTab === 'overview' || activeTab === 'map' || activeTab === 'devices';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 md:grid md:grid-cols-[218px_minmax(0,1fr)]">
      <aside className="flex flex-col border-b border-slate-200 bg-[#fffaf5] md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 p-4">
          <div className="flex items-center gap-2.5">
            <span className="rounded-xl bg-sky-600 p-2.5 text-white"><Box className="size-5" /></span>
            <div>
              <div className="font-display text-sm font-bold">Hybrid RFID/BLE</div>
              <div className="text-xs text-slate-600">Warehouse analytics</div>
            </div>
          </div>
          <button type="button" aria-label="Toggle workspace menu" aria-controls="workspace-navigation" aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)} className="rounded-lg p-2 hover:bg-slate-100 md:hidden"><Menu className="size-5" /></button>
        </div>

        <nav id="workspace-navigation" aria-label="Workspace pages" className={'flex-1 space-y-0.5 p-3 md:block md:overflow-y-auto ' + (menuOpen ? 'block' : 'hidden')}>
          {NAV_ITEMS.map((item, index) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <React.Fragment key={item.id}>
              {(index === 0 || index === 6) && <div className={'px-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600 ' + (index ? 'mt-4 border-t border-slate-200 pt-3' : '')}>{index ? 'Administration' : 'Workspace'}</div>}
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(item.id)}
                className={'w-full flex items-center justify-between px-2.5 py-2 min-h-9 rounded-lg text-[13px] font-semibold transition-colors ' +
                  (active ? 'bg-sky-600 text-white' : 'hover:bg-slate-100')}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'alerts' && openAlertCount > 0 && (
                  <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-900 tabular-nums">{openAlertCount}</span>
                )}
              </button>
              </React.Fragment>
            );
          })}
        </nav>

        <div className={'p-3 border-t border-slate-200 text-xs md:block ' + (menuOpen ? 'block' : 'hidden')}>
          <div className="font-bold truncate">{user.full_name}</div>
          <div className="text-slate-600 mt-0.5 truncate">{user.role}</div>
          <button
            type="button"
            onClick={() => {
              clearAuth();
              setWarehouse(null);
              setFailures([]);
              setLastUpdated(null);
              setUser(null);
            }}
            className="mt-2 w-full px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg flex items-center justify-center gap-1.5 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="min-h-14 bg-white border-b border-slate-200 px-4 py-2.5 sm:px-6 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-display font-semibold text-slate-900">{activeNav?.label}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="flex items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-1">
              <span className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-600' : 'bg-slate-400'}`} />
              <span>Stream: {wsConnected ? 'Connected' : 'Reconnecting'}</span>
            </span>
            {mode && <span className="rounded-full bg-sky-100 px-2.5 py-1 font-medium text-sky-900">Positioning: {mode}</span>}
            <button
              type="button"
              onClick={() => navigate('gateway')}
              className="rounded-full border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50"
            >
              Hardware gateway: {failures.includes('gateway') ? 'Unavailable' : gatewayActive === null ? 'Checking…' : gatewayActive ? 'Polling' : 'Manual'}
            </button>
            <button type="button" onClick={() => navigate('simulator')} className="rounded-full border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50">
              Simulator: {failures.includes('simulator') ? 'Unavailable' : simRunning === null ? 'Checking…' : simRunning ? 'Running' : 'Paused'}
            </button>
          </div>
        </header>

        <main className="workspace-content mx-auto w-full max-w-[1560px] space-y-4 p-3 sm:p-5 lg:p-6">
          {activeTab !== 'overview' && <div>
            <h1 className="font-display text-2xl font-extrabold tracking-tight">{activeNav?.label}</h1>
            <p className="mt-1 text-sm text-slate-600">{PAGE_DESCRIPTIONS[activeTab]}</p>
          </div>}
          {(lastUpdated || failures.length > 0) && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            {lastUpdated && <span>Warehouse summary updated {lastUpdated.toLocaleTimeString()}</span>}
            {failures.length > 0 && <span role="status" className="text-amber-800">Could not refresh {failures.join(', ')}.</span>}
            <button type="button" onClick={refreshAll} className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold hover:bg-slate-100">
              <RefreshCw className="size-3.5" /> Refresh warehouse data
            </button>
          </div>}
          {!warehouse && needsWarehouse ? (
            <div role="status" className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
              {failures.includes('overview') ? 'Warehouse summary is unavailable. Refresh warehouse data to retry.' : 'Loading warehouse data…'}
            </div>
          ) : (
            <>
              {activeTab === 'overview' && warehouse && (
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
                  onNavigate={(tab, status) => navigate(tab as NavTab, { status })}
                  onOpenAlert={(alert) => navigate('alerts', { alert: alert.id })}
                />
              )}

              {activeTab === 'map' && warehouse && (
                <>
                {activeAlert && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm">
                  <span><strong>{activeAlert.category.replaceAll('_', ' ')}</strong> · {activeAlert.location_label}</span>
                  <button type="button" onClick={() => navigate('alerts', { alert: page.alert })} className="rounded-lg border border-sky-200 bg-white px-3 py-1.5 font-semibold text-sky-800">Back to alert</button>
                </div>}
                <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-2" role="group" aria-label="Warehouse map view">
                  {(['3d', '2d'] as const).map((mode) => (
                    <button type="button" key={mode} aria-pressed={mapMode === mode}
                      onClick={() => setMapMode(mode)}
                      className={'rounded-lg px-3 py-1.5 text-sm font-semibold ' + (mapMode === mode ? 'bg-sky-600 text-white' : 'hover:bg-slate-100')}>
                      {mode.toUpperCase()} map
                    </button>
                  ))}
                </div>
                {mapMode === '3d' ? <Suspense fallback={<p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm">Loading 3D warehouse…</p>}>
                  <Warehouse3DMap warehouse={warehouse} zones={zones} racks={racks} assets={assets}
                    readers={readers} gateways={gateways} anchors={anchors} inventory={inventory} alerts={alerts} alertId={page.alert}
                    onOpenAlert={(id) => navigate('alerts', { alert: id })}
                    assetId={mapAssetId === undefined ? page.asset : mapAssetId} zoneId={page.zone}
                    onSelectAsset={setMapAssetId} onDetails={setSelectedAssetId} onUse2D={() => setMapMode('2d')} />
                </Suspense> : <WarehouseLeafletMap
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
                  selectedAssetId={mapAssetId === undefined ? page.asset : mapAssetId}
                  focusZoneId={page.zone}
                  onSelectAsset={(id) => {
                    setMapAssetId(id);
                    setSelectedAssetId(id);
                  }}
                  onWarehouseUpdated={refreshAll}
                />}
                {focusedAsset && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
                  <span><strong>{focusedAsset.code}</strong> · {focusedAsset.name}</span>
                  <button type="button" onClick={() => navigate('tracking', { asset: focusedAsset.id, alert: page.alert })}
                    className="rounded-lg bg-sky-600 px-3 py-1.5 font-semibold text-white">View asset in tracking</button>
                </div>}
                </>
              )}

              {activeTab === 'tracking' && (
                <>
                {activeAlert && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm">
                  <span><strong>{activeAlert.category.replaceAll('_', ' ')}</strong> · {activeAlert.location_label}</span>
                  <button type="button" onClick={() => navigate('alerts', { alert: page.alert })} className="rounded-lg border border-sky-200 bg-white px-3 py-1.5 font-semibold text-sky-800">Back to alert</button>
                </div>}
                <LiveTrackingView
                  assets={assets}
                  focusedAssetId={page.asset}
                  onSelectAsset={setSelectedAssetId}
                  onShowOnMap={(asset) => navigate('map', { asset: asset.id, alert: page.alert })}
                  onRunFusion={async () => {
                    await apiFetch('/fusion/run', { method: 'POST' });
                    refreshAll();
                  }}
                />
                </>
              )}

              {activeTab === 'inventory' && (
                <InventoryAnalyticsView
                  inventory={inventory}
                  inventoryByZone={inventoryByZone}
                  skus={skus}
                  bins={bins}
                  initialStatus={page.status}
                  onRefresh={refreshAll}
                />
              )}

              {activeTab === 'flow' && <FlowAndCongestionView avgDwellByZone={avgDwellByZone} onViewZone={(zone) => navigate('map', { zone })} />}

              {activeTab === 'alerts' && <AlertsCenterView alerts={alerts} selectedAlertId={page.alert} onRefresh={refreshAll}
                onSelectAlert={(alert) => navigate('alerts', { alert: alert.id })}
                onViewMap={(alert) => navigate('map', { alert: alert.id, zone: alert.zone_id, asset: assetForAlert(alert)?.id })}
                onViewAsset={(alert) => { const asset = assetForAlert(alert); if (asset) navigate('tracking', { asset: asset.id, alert: alert.id }); }}
                hasAsset={(alert) => Boolean(assetForAlert(alert))}
              />}

              {activeTab === 'devices' && warehouse && (
                <DevicesAndRegistryView
                  warehouse={warehouse}
                  zones={zones}
                  readers={readers}
                  gateways={gateways}
                  anchors={anchors}
                  beacons={beacons}
                  assets={assets}
                  onRefresh={refreshAll}
                />
              )}

              {activeTab === 'gateway' && (
                <LiveGatewaySection dispatchRevision={gatewayDispatchRev} streamConnected={wsConnected} onDataSynced={refreshAll} />
              )}

              {activeTab === 'simulator' && (
                <SimulationLabView
                  assets={assets}
                  zones={zones}
                  inventory={inventory}
                  readers={readers}
                  gateways={gateways}
                  simRunning={simRunning ?? false}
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
