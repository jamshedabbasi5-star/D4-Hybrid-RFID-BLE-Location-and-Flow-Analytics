import { deviceLabel } from '../services/deviceLabels';
import { percentageStatus } from './metricColors';
import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Maximize2, Plus, Settings2, X } from 'lucide-react';
import { apiFetch } from '../services/api';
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

interface WarehouseLeafletMapProps {
  warehouse: Warehouse;
  zones: WarehouseZone[];
  racks: Rack[];
  assets: Asset[];
  readers: RfidReader[];
  gateways: BleGateway[];
  anchors: AoaAnchor[];
  inventory: InventoryItem[];
  alerts: AlertItem[];
  congestionMap?: Record<string, number>;
  selectedAssetId: string | null;
  focusZoneId?: string | null;
  onSelectAsset: (assetId: string) => void;
  onWarehouseUpdated?: () => void;
  compact?: boolean;
}

export const WarehouseLeafletMap: React.FC<WarehouseLeafletMapProps> = ({
  warehouse,
  zones,
  racks,
  assets,
  readers,
  gateways,
  anchors,
  inventory,
  alerts,
  congestionMap = {},
  selectedAssetId,
  focusZoneId,
  onSelectAsset,
  onWarehouseUpdated,
  compact = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<{
    grid: L.LayerGroup;
    zones: L.LayerGroup;
    racks: L.LayerGroup;
    devices: L.LayerGroup;
    assets: L.LayerGroup;
    history: L.LayerGroup;
    alerts: L.LayerGroup;
  } | null>(null);

  const [showRacks, setShowRacks] = useState(true);
  const [showDevices, setShowDevices] = useState(true);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showAlerts, setShowAlerts] = useState(true);
  const [filterZoneId, setFilterZoneId] = useState<string>('ALL');
  const focusZone = zones.find((zone) => zone.id === focusZoneId);
  const focusedAsset = assets.find((asset) => asset.id === selectedAssetId);
  const viewportTarget = useRef<string | null>(null);
  const [assetTrail, setAssetTrail] = useState<Array<{ x: number; y: number }>>([]);
  const [showConfigModal, setShowConfigModal] = useState(false);

  // Configurator state
  const [cfgName, setCfgName] = useState(warehouse.name);
  const [cfgWidth, setCfgWidth] = useState(String(warehouse.width_m));
  const [cfgHeight, setCfgHeight] = useState(String(warehouse.height_m));
  const [cfgMode, setCfgMode] = useState(warehouse.positioning_mode);
  const [newZoneCode, setNewZoneCode] = useState('');
  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneType, setNewZoneType] = useState('RACK_BAY');
  const [cfgMsg, setCfgMsg] = useState('');

  useEffect(() => {
    setCfgName(warehouse.name);
    setCfgWidth(String(warehouse.width_m));
    setCfgHeight(String(warehouse.height_m));
    setCfgMode(warehouse.positioning_mode);
  }, [warehouse]);

  // Fetch movement trail when selectedAssetId changes
  useEffect(() => {
    if (!selectedAssetId) {
      setAssetTrail([]);
      return;
    }
    apiFetch<{ positions: Array<{ x: number; y: number }> }>(`/assets/${selectedAssetId}/history`)
      .then((res) => {
        setAssetTrail(res.positions.slice(0, 25).reverse());
      })
      .catch(() => setAssetTrail([]));
  }, [selectedAssetId, assets]);

  // Helper: map warehouse (x, y) meters -> Leaflet [lat, lng] with top-left origin
  const toLatLng = (x: number, y: number): [number, number] => [warehouse.height_m - y, x];

  // Initialize Leaflet CRS.Simple map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      crs: L.CRS.Simple,
      minZoom: 2,
      maxZoom: 6,
      zoomSnap: 0.25,
      attributionControl: false,
    });

    const groups = {
      grid: L.layerGroup().addTo(map),
      zones: L.layerGroup().addTo(map),
      racks: L.layerGroup().addTo(map),
      devices: L.layerGroup().addTo(map),
      history: L.layerGroup().addTo(map),
      assets: L.layerGroup().addTo(map),
      alerts: L.layerGroup().addTo(map),
    };

    mapRef.current = map;
    layersRef.current = groups;

    const bounds: L.LatLngBoundsExpression = [
      [0, 0],
      [warehouse.height_m, warehouse.width_m],
    ];
    map.fitBounds(bounds, { padding: [16, 16] });

    return () => {
      map.remove();
      viewportTarget.current = null;
      mapRef.current = null;
      layersRef.current = null;
    };
  }, [warehouse.width_m, warehouse.height_m]);

  // Render dynamic layers
  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!map || !layers) return;

    layers.grid.clearLayers();
    layers.zones.clearLayers();
    layers.racks.clearLayers();
    layers.devices.clearLayers();
    layers.assets.clearLayers();
    layers.history.clearLayers();
    layers.alerts.clearLayers();

    // 1. Warehouse Perimeter & 4m Grid
    L.rectangle(
      [
        [0, 0],
        [warehouse.height_m, warehouse.width_m],
      ],
      { color: '#0f172a', weight: 2, fillColor: '#ffffff', fillOpacity: 0.92, interactive: false }
    ).addTo(layers.grid);

    for (let x = 4; x < warehouse.width_m; x += 4) {
      L.polyline([toLatLng(x, 0), toLatLng(x, warehouse.height_m)], {
        color: '#e2e8f0',
        weight: 1,
        dashArray: '3 4',
        interactive: false,
      }).addTo(layers.grid);
    }
    for (let y = 4; y < warehouse.height_m; y += 4) {
      L.polyline([toLatLng(0, y), toLatLng(warehouse.width_m, y)], {
        color: '#e2e8f0',
        weight: 1,
        dashArray: '3 4',
        interactive: false,
      }).addTo(layers.grid);
    }

    // 2. Zones & Congestion Heatmap overlay
    for (const z of zones) {
      if (filterZoneId !== 'ALL' && z.id !== filterZoneId) continue;
      const congProb = congestionMap[z.id] ?? 0;
      const fillColor =
        showHeatmap && congProb >= 0.7
          ? '#dc2626'
          : showHeatmap && congProb >= 0.45
            ? '#d97706'
            : z.is_restricted
              ? '#ef4444'
              : z.color;
      const fillOpacity = showHeatmap && congProb >= 0.45 ? 0.22 : z.is_restricted ? 0.1 : 0.08;

      const rect = L.rectangle([toLatLng(z.x_min, z.y_max), toLatLng(z.x_max, z.y_min)], {
        color: z.is_restricted ? '#dc2626' : z.color,
        weight: z.is_restricted ? 1.8 : 1.2,
        dashArray: z.is_restricted ? '5 4' : undefined,
        fillColor,
        fillOpacity,
      });

      rect.bindTooltip(
        `<div class="font-sans"><strong>${z.code} · ${z.name}</strong><br/>Type: ${z.zone_type} · Cap: ${z.max_capacity_carts} carts${
          congProb > 0 ? `<br/>Congestion prob: ${(congProb * 100).toFixed(0)}%` : ''
        }</div>`,
        { sticky: true, className: 'warehouse-tooltip' }
      );
      rect.addTo(layers.zones);

      // Zone label at top-left corner of zone
      L.marker(toLatLng(z.x_min + 0.5, z.y_min + 1.0), {
        interactive: false,
        icon: L.divIcon({
          className: '',
          html: `<div style="font-size:10px;font-weight:600;color:#334155;white-space:nowrap;pointer-events:none;">${z.code}</div>`,
        }),
      }).addTo(layers.zones);
    }

    // 3. Racks
    if (showRacks) {
      for (const r of racks) {
        if (filterZoneId !== 'ALL' && r.zone_id !== filterZoneId) continue;
        L.rectangle([toLatLng(r.x, r.y + r.height), toLatLng(r.x + r.width, r.y)], {
          color: '#0f766e',
          weight: 1.4,
          fillColor: '#14b8a6',
          fillOpacity: 0.16,
        })
          .bindTooltip(`${r.name} (${r.levels} levels)`, { className: 'warehouse-tooltip' })
          .addTo(layers.racks);
      }
    }

    // 4. Infrastructure Devices (RFID Readers, BLE Gateways, AoA Anchors)
    if (showDevices) {
      for (const rdr of readers) {
        const online = rdr.status === 'ONLINE';
        const label = deviceLabel('reader', rdr, zones, true);
        const tooltip = document.createElement('span');
        tooltip.textContent = label + ' · ' + rdr.status;
        L.marker(toLatLng(rdr.x, rdr.y), {
          title: label,
          alt: label,
          icon: L.divIcon({
            className: '',
            iconSize: [20, 20],
            iconAnchor: [10, 10],
            html: `<div style="width:18px;height:18px;border-radius:4px;background:${
              online ? '#0284c7' : '#dc2626'
            };border:2px solid #fff;color:#fff;font-size:9px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,0.3);">R</div>`,
          }),
        })
          .bindTooltip(tooltip, { className: 'warehouse-tooltip' })
          .addTo(layers.devices);
      }

      for (const gw of gateways) {
        const online = gw.status === 'ONLINE';
        const label = deviceLabel('gateway', gw, zones, true);
        const tooltip = document.createElement('span');
        tooltip.textContent = label + ' · ' + gw.status;
        L.marker(toLatLng(gw.x, gw.y), {
          title: label,
          alt: label,
          icon: L.divIcon({
            className: '',
            iconSize: [18, 18],
            iconAnchor: [9, 9],
            html: `<div style="width:16px;height:16px;border-radius:99px;background:${
              online ? '#0f766e' : '#dc2626'
            };border:2px solid #fff;color:#fff;font-size:8px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,0.3);">G</div>`,
          }),
        })
          .bindTooltip(tooltip, { className: 'warehouse-tooltip' })
          .addTo(layers.devices);
      }

      if (warehouse.positioning_mode === 'BLE_AOA' || warehouse.positioning_mode === 'SIMULATED') {
        for (const anc of anchors) {
          const online = anc.status === 'ONLINE';
          const label = deviceLabel('anchor', anc, zones, true);
          const tooltip = document.createElement('span');
          tooltip.textContent = label + ' · ' + anc.status + ' · Error ±' + (anc.calibration_error_m ?? '—') + ' m';
          L.marker(toLatLng(anc.x, anc.y), {
            title: label,
            alt: label,
            icon: L.divIcon({
              className: '',
              iconSize: [16, 16],
              iconAnchor: [8, 8],
              html: `<div style="width:14px;height:14px;transform:rotate(45deg);background:${
                online ? '#7c3aed' : '#94a3b8'
              };border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,0.3);"></div>`,
            }),
          })
            .bindTooltip(tooltip, {
              className: 'warehouse-tooltip',
            })
            .addTo(layers.devices);
        }
      }
    }

    // 5. Historical Trajectory for Selected Asset
    if (assetTrail.length > 1) {
      L.polyline(
        assetTrail.map((p) => toLatLng(p.x, p.y)),
        { color: '#2563eb', weight: 2.5, dashArray: '5 4', opacity: 0.8 }
      ).addTo(layers.history);
    }

    // 6. Live BLE Assets
    for (const a of assets) {
      if (a.est_x === null || a.est_y === null) continue;
      if (filterZoneId !== 'ALL' && a.current_zone_id !== filterZoneId && a.id !== selectedAssetId) continue;

      const isSelected = a.id === selectedAssetId;
      const isAlert = a.movement_state === 'DWELL_ANOMALY' || a.movement_state === 'SIGNAL_LOST';
      const color = isAlert ? '#dc2626' : a.movement_state === 'MOVING' ? '#2563eb' : '#0f766e';

      // Uncertainty circle (radius scaled in meters in CRS.Simple!)
      L.circle(toLatLng(a.est_x, a.est_y), {
        radius: Math.max(0.5, a.position_uncertainty_m),
        color,
        weight: warehouse.positioning_mode === 'BLE_RSSI_ZONE' ? 1.5 : 1,
        dashArray: warehouse.positioning_mode === 'BLE_RSSI_ZONE' ? '4 4' : undefined,
        fillColor: color,
        fillOpacity: isSelected ? 0.18 : 0.08,
        interactive: false,
      }).addTo(layers.assets);

      const marker = L.marker(toLatLng(a.est_x, a.est_y), {
        icon: L.divIcon({
          className: '',
          iconSize: isSelected ? [78, 28] : [24, 24],
          iconAnchor: [12, 12],
          html: `<div style="display:flex;align-items:center;gap:4px;cursor:pointer;">
            <div style="width:20px;height:20px;border-radius:99px;background:${color};border:${
            isSelected ? '3px solid #0f172a' : '2px solid #ffffff'
          };box-shadow:0 2px 6px rgba(15,23,42,0.35);"></div>
            ${isSelected ? '<span class="warehouse-selected-label"></span>' : ''}
          </div>`,
        }),
      });

      marker.on('click', () => onSelectAsset(a.id));
      marker.on('add', () => {
        const element = marker.getElement();
        element?.setAttribute('aria-label', a.code + ' · ' + a.name);
        const label = element?.querySelector('.warehouse-selected-label');
        if (label) label.textContent = a.code;
      });
      const confidence = Math.round(a.location_confidence * 100);
      const confidenceStatus = percentageStatus(confidence, 'confidence');
      marker.bindTooltip(
        `<strong>${a.code} · ${a.name}</strong><br/>Zone: ${a.zone_name ?? a.current_zone_id}<br/>State: ${
          a.movement_state
        } (${a.speed_mps.toFixed(2)} m/s)<br/>Confidence: <strong style="color:${confidenceStatus.fill}">${confidence}% · ${confidenceStatus.label}</strong> · ±${
          a.position_uncertainty_m
        }m`,
        { className: 'warehouse-tooltip' }
      );
      marker.addTo(layers.assets);
    }

    // 7. Misplaced Inventory / Abnormal Dwell Markers
    if (showAlerts) {
      const misplacedItems = inventory.filter((i) => i.status === 'MISPLACED' && i.observed_zone_id);
      for (const m of misplacedItems) {
        const z = zones.find((zn) => zn.id === m.observed_zone_id);
        if (!z) continue;
        L.marker(toLatLng((z.x_min + z.x_max) / 2 + 1.5, (z.y_min + z.y_max) / 2 - 1.2), {
          icon: L.divIcon({
            className: '',
            iconSize: [22, 22],
            iconAnchor: [11, 11],
            html: `<div style="width:20px;height:20px;border-radius:4px;background:#dc2626;border:2px solid #fff;color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 5px rgba(0,0,0,0.3);">!</div>`,
          }),
        })
          .bindTooltip(
            `Misplaced Inventory: ${m.sku_code} (${m.epc.slice(-6)})<br/>Observed: ${m.observed_zone_name} · Expected: ${m.expected_zone_name}`,
            { className: 'warehouse-tooltip' }
          )
          .addTo(layers.alerts);
      }

      // Active critical zone alerts indicator
      for (const al of alerts.filter((x) => x.status === 'OPEN' && x.zone_id && x.related_entity_type === 'ZONE')) {
        const z = zones.find((zn) => zn.id === al.zone_id);
        if (!z) continue;
        L.marker(toLatLng(z.x_max - 1.2, z.y_min + 1.2), {
          icon: L.divIcon({
            className: '',
            html: `<div style="background:#b91c1c;color:#fff;font-size:10px;font-weight:600;padding:1px 5px;border-radius:3px;white-space:nowrap;">CONGESTION</div>`,
          }),
        }).addTo(layers.alerts);
      }
    }
  }, [
    warehouse,
    zones,
    racks,
    assets,
    readers,
    gateways,
    anchors,
    inventory,
    alerts,
    congestionMap,
    selectedAssetId,
    assetTrail,
    showRacks,
    showDevices,
    showHeatmap,
    showAlerts,
    filterZoneId,
  ]);

  const handleFitBounds = () => {
    mapRef.current?.fitBounds(
      [
        [0, 0],
        [warehouse.height_m, warehouse.width_m],
      ],
      { padding: [16, 16] }
    );
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (focusZone) {
      const target = 'zone:' + focusZone.id;
      if (viewportTarget.current === target) return;
      viewportTarget.current = target;
      setFilterZoneId(focusZone.id);
      map.fitBounds([
        [warehouse.height_m - focusZone.y_min, focusZone.x_min],
        [warehouse.height_m - focusZone.y_max, focusZone.x_max],
      ], { padding: [36, 36], maxZoom: 4 });
    } else if (focusedAsset && focusedAsset.est_x !== null && focusedAsset.est_y !== null) {
      const target = 'asset:' + focusedAsset.id;
      if (viewportTarget.current === target) return;
      viewportTarget.current = target;
      setFilterZoneId('ALL');
      if (!compact) map.setView([warehouse.height_m - focusedAsset.est_y, focusedAsset.est_x], Math.max(map.getZoom(), 3));
    } else {
      viewportTarget.current = null;
      setFilterZoneId('ALL');
    }
  }, [compact, focusZone, focusedAsset, warehouse.height_m, warehouse.width_m]);

  const handleSaveWarehouseConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setCfgMsg('');
    try {
      await apiFetch(`/warehouses/${warehouse.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: cfgName,
          width_m: Number(cfgWidth),
          height_m: Number(cfgHeight),
          positioning_mode: cfgMode,
        }),
      });
      setCfgMsg('Warehouse configuration saved.');
      onWarehouseUpdated?.();
    } catch (err) {
      setCfgMsg(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newZoneCode || !newZoneName) return;
    try {
      await apiFetch('/zones', {
        method: 'POST',
        body: JSON.stringify({
          warehouse_id: warehouse.id,
          code: newZoneCode,
          name: newZoneName,
          zone_type: newZoneType,
          x_min: 2,
          y_min: 18,
          x_max: 9,
          y_max: 26,
          max_capacity_carts: 3,
        }),
      });
      setNewZoneCode('');
      setNewZoneName('');
      setCfgMsg('New zone added to floorplan.');
      onWarehouseUpdated?.();
    } catch (err) {
      setCfgMsg(err instanceof Error ? err.message : 'Failed to add zone');
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Map Toolbar */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold text-slate-900">{warehouse.name}</span>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {warehouse.width_m}m × {warehouse.height_m}m ·{' '}
            {warehouse.positioning_mode === 'BLE_AOA'
              ? 'BLE AoA'
              : warehouse.positioning_mode === 'BLE_RSSI_ZONE'
                ? 'BLE RSSI Zone'
                : 'Simulated'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterZoneId}
            onChange={(e) => setFilterZoneId(e.target.value)}
            className="text-xs border border-slate-300 bg-white rounded-md px-2.5 py-1.5 text-slate-700"
          >
            <option value="ALL">All Zones</option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.code} — {z.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 bg-slate-200/70 p-0.5 rounded-md text-xs">
            <button
              type="button"
              onClick={() => setShowRacks((v) => !v)}
              className={`px-2 py-1 rounded ${showRacks ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Racks
            </button>
            <button
              type="button"
              onClick={() => setShowDevices((v) => !v)}
              className={`px-2 py-1 rounded ${showDevices ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              RF Devices
            </button>
            <button
              type="button"
              onClick={() => setShowHeatmap((v) => !v)}
              className={`px-2 py-1 rounded ${showHeatmap ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Congestion
            </button>
            <button
              type="button"
              onClick={() => setShowAlerts((v) => !v)}
              className={`px-2 py-1 rounded ${showAlerts ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Alerts
            </button>
          </div>

          <button
            type="button"
            onClick={handleFitBounds}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1 whitespace-nowrap"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Fit</span>
          </button>

          {!compact && (
            <button
              type="button"
              onClick={() => setShowConfigModal(true)}
              className="px-2.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 flex items-center gap-1 whitespace-nowrap"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Configure Layout</span>
            </button>
          )}
        </div>
      </div>

      {/* Leaflet Canvas */}
      <div
        ref={containerRef}
        style={{ height: compact ? '340px' : '540px', width: '100%' }}
        className="relative z-0"
      />

      {/* Legend Footer */}
      <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-4 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block" /> Moving Asset
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-teal-700 inline-block" /> Stationary Asset
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" /> Dwell / Signal Alert
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-sky-600 inline-block" /> RFID Reader (R)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-teal-700 border border-slate-300 inline-block" /> BLE Gateway (G)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rotate-45 bg-violet-600 inline-block" /> AoA Anchor
          </span>
        </div>
      </div>

      {/* Warehouse Configurator Modal */}
      {showConfigModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="font-display text-base font-semibold text-slate-900">Configure Warehouse Floorplan & Mode</h3>
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveWarehouseConfig} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Warehouse Name</label>
                <input
                  value={cfgName}
                  onChange={(e) => setCfgName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Width (m)</label>
                  <input
                    type="number"
                    value={cfgWidth}
                    onChange={(e) => setCfgWidth(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Height (m)</label>
                  <input
                    type="number"
                    value={cfgHeight}
                    onChange={(e) => setCfgHeight(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Positioning Mode</label>
                  <select
                    value={cfgMode}
                    onChange={(e) => setCfgMode(e.target.value as Warehouse['positioning_mode'])}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                  >
                    <option value="BLE_AOA">BLE AoA Positioning</option>
                    <option value="BLE_RSSI_ZONE">BLE RSSI Zone Estimation</option>
                    <option value="SIMULATED">Simulated Positioning</option>
                  </select>
                </div>
              </div>
              <button
                type="submit"
                className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-md hover:bg-slate-800"
              >
                Save Warehouse Parameters
              </button>
            </form>

            <form onSubmit={handleAddZone} className="mt-6 pt-4 border-t border-slate-200 space-y-3">
              <div className="text-xs font-semibold text-slate-800">Add Custom Warehouse Zone</div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  placeholder="Code (e.g. STG-2)"
                  value={newZoneCode}
                  onChange={(e) => setNewZoneCode(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                />
                <input
                  placeholder="Zone Name"
                  value={newZoneName}
                  onChange={(e) => setNewZoneName(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                />
                <select
                  value={newZoneType}
                  onChange={(e) => setNewZoneType(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                >
                  <option value="RACK_BAY">Rack Bay</option>
                  <option value="AISLE">Aisle</option>
                  <option value="RECEIVING">Receiving</option>
                  <option value="PACKING">Packing</option>
                  <option value="DISPATCH">Dispatch</option>
                  <option value="RESTRICTED">Restricted</option>
                </select>
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 bg-sky-700 text-white text-xs font-medium rounded-md hover:bg-sky-800 inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Zone
              </button>
            </form>

            {cfgMsg && <p className="mt-3 text-xs text-emerald-700 font-medium">{cfgMsg}</p>}
          </div>
        </div>
      )}
    </div>
  );
};
