import { deviceLabel, deviceTypeLabels, type DeviceKind } from '../services/deviceLabels';
import { GatewayTimestamp } from './GatewayTimestamp';
import { alertSeverity, mapAlertLocations } from './warehouseAlerts';
import { PercentageBadge } from './PercentageBadge';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AlertTriangle, Bluetooth, Maximize, MapPin, Radio, ShoppingCart, Triangle } from 'lucide-react';
import { apiFetch } from '../services/api';
import type { AlertItem, AoaAnchor, Asset, BleGateway, InventoryItem, Rack, RfidReader, Warehouse, WarehouseZone } from '../types/platform';
import { assetPoint, devicePoint, recordedRoute, warehousePoint } from './warehouseMapGeometry';
import { makeCartModels, makeWarehouseScene, warehouseFrustum, warehouseOverviewCamera } from './warehouseScene';

interface Props {
  warehouse: Warehouse;
  zones: WarehouseZone[];
  racks: Rack[];
  assets: Asset[];
  readers: RfidReader[];
  gateways: BleGateway[];
  anchors: AoaAnchor[];
  inventory: InventoryItem[];
  alerts: AlertItem[];
  alertId: string | null;
  onOpenAlert: (id: string) => void;
  assetId: string | null;
  zoneId: string | null;
  onSelectAsset: (id: string | null) => void;
  onDetails: (id: string) => void;
  onUse2D: () => void;
}

const DEVICE_KINDS = {
  reader: { label: deviceTypeLabels.reader, filter: 'UHF RFID', role: 'Reads nearby inventory tags', explanation: 'Logs when a tag passes within range. Use its zone to identify where the read occurred.', icon: Radio, color: '#1d5d9b', badge: 'bg-blue-700 text-white', tint: 'border-blue-200 bg-blue-50 text-blue-950' },
  gateway: { label: deviceTypeLabels.gateway, filter: 'BLE', role: 'Receives cart beacon signals', explanation: 'Receives signals from BLE beacons on carts and equipment. Signal observations help estimate the asset’s zone.', icon: Bluetooth, color: '#126950', badge: 'bg-emerald-800 text-white', tint: 'border-emerald-200 bg-emerald-50 text-emerald-950' },
  anchor: { label: deviceTypeLabels.anchor, filter: 'AoA', role: 'Measures signal direction', explanation: 'Measures the angle of arrival of compatible Bluetooth signals. Calibrated anchors help the system estimate asset positions.', icon: Triangle, color: '#6335a5', badge: 'bg-violet-800 text-white', tint: 'border-violet-200 bg-violet-50 text-violet-950' },
};

const DEVICE_KIND_ORDER: DeviceKind[] = ['reader', 'gateway', 'anchor'];

type Device =
  | (RfidReader & { kind: 'reader' })
  | (BleGateway & { kind: 'gateway' })
  | (AoaAnchor & { kind: 'anchor' });

function deviceKey(device: Device) {
  return device.kind + ':' + device.id;
}

function displayStatus(status: string) {
  return status ? status.toLowerCase().split('_').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') : 'Unknown';
}

const ZONE_LABELS: Record<string, string> = {
  RCV: 'Receiving',
  'BAY-A': 'Bay A',
  'BAY-B': 'Bay B',
  'AISLE-M1': 'Main aisle',
  PACK: 'Packing & QC',
  'HAZ-CAGE': 'Restricted cage',
  DISP: 'Dispatch',
};

interface SceneView {
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  markers: THREE.Group;
  route: THREE.Group;
  devices: THREE.Group;
  createCart: ReturnType<typeof makeCartModels>['create'];
  updateShadows: () => void;
  draw: () => void;
  fit: () => void;
}

export default function Warehouse3DMap({ warehouse, zones, racks, assets, readers, gateways, anchors, inventory, alerts, alertId, onOpenAlert, assetId, zoneId, onSelectAsset, onDetails, onUse2D }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView | null>(null);
  const select = useRef(onSelectAsset);
  const selectedLabel = useRef<HTMLSpanElement>(null);
  const zoneLabels = useRef<HTMLDivElement>(null);
  const deviceLabels = useRef<HTMLDivElement>(null);
  const alertLabels = useRef<HTMLDivElement>(null);
  const [inspectedAlertId, setInspectedAlertId] = useState(alertId ?? "");
  useEffect(() => setInspectedAlertId(alertId ?? ""), [alertId]);
  const rulers = useRef<SVGSVGElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [showDevices, setShowDevices] = useState(true);
  const [deviceFilter, setDeviceFilter] = useState<DeviceKind | 'all'>('all');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [history, setHistory] = useState<{ id: string; positions: Array<{ x: number; y: number }>; error?: boolean } | null>(null);
  const { width_m, height_m } = warehouse;
  // The API can refresh unchanged arrays while an operator is rotating the map.
  const layoutKey = JSON.stringify({ zones, racks });
  const layout: { zones: WarehouseZone[]; racks: Rack[] } = useMemo(() => JSON.parse(layoutKey), [layoutKey]);
  const selected = assets.find((asset) => asset.id === assetId);
  const devices = useMemo<Device[]>(() => [
    ...readers.map((reader) => ({ ...reader, kind: 'reader' as const })),
    ...gateways.map((gateway) => ({ ...gateway, kind: 'gateway' as const })),
    ...anchors.map((anchor) => ({ ...anchor, kind: 'anchor' as const })),
  ], [anchors, gateways, readers]);
  const mappedDevices = useMemo(() => devices.flatMap((device) => {
    const point = devicePoint(device, { width_m, height_m });
    return point ? [{ device, point }] : [];
  }), [devices, height_m, width_m]);
  const alertLocations = useMemo(() => mapAlertLocations(alerts, { width_m, height_m }, layout.zones, layout.racks, assets, inventory, mappedDevices),
    [alerts, assets, height_m, inventory, layout, mappedDevices, width_m]);
  const inspectedAlert = alertLocations.active.find((alert) => alert.id === inspectedAlertId);
  const maxDeviceHeight = mappedDevices.reduce((highest, { point }) => Math.max(highest, point[1] + 0.6), 0);
  const visibleDevices = useMemo(() => deviceFilter === 'all' ? mappedDevices : mappedDevices.filter(({ device }) => device.kind === deviceFilter),
    [deviceFilter, mappedDevices]);
  const selectedDevice = showDevices ? visibleDevices.find(({ device }) => deviceKey(device) === selectedDeviceId)?.device : undefined;
  const deviceStatus = selectedDevice ? displayStatus(selectedDevice.status) : '';
  const focusedZone = layout.zones.find((zone) => zone.id === zoneId);
  useEffect(() => {
    select.current = (id) => {
      setSelectedDeviceId(null);
      onSelectAsset(id);
    };
  }, [onSelectAsset]);

  useEffect(() => {
    if (!assetId || unavailable) return;
    const controller = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await apiFetch<{ positions: Array<{ x: number; y: number }> }>('/assets/' + encodeURIComponent(assetId) + '/history', { signal: controller.signal });
        if (!controller.signal.aborted) setHistory({ id: assetId, positions: result.positions });
      } catch {
        if (!controller.signal.aborted) setHistory((previous) => previous?.id === assetId
          ? { ...previous, error: true } : { id: assetId, positions: [], error: true });
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 10000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [assetId, unavailable]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setUnavailable(true);
      return;
    }
    const floor = { width_m, height_m };
    const { group, bounds, dispose } = makeWarehouseScene(floor, layout.zones, layout.racks);
    const carts = makeCartModels();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#ede6de');
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    scene.add(group, new THREE.HemisphereLight('#e9f0f5', '#9f8372', 1.38));
    const scale = Math.max(width_m, height_m, bounds.max.y);
    const sun = new THREE.DirectionalLight('#fff1db', 2.05);
    sun.position.set(-scale * 0.68, scale * 1.05, scale * 0.56);
    sun.castShadow = true;
    const shadowSpan = scale * 0.72;
    sun.shadow.camera.left = -shadowSpan;
    sun.shadow.camera.right = shadowSpan;
    sun.shadow.camera.top = shadowSpan;
    sun.shadow.camera.bottom = -shadowSpan;
    sun.shadow.camera.far = scale * 3;
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.normalBias = 0.055;
    sun.shadow.radius = 3;
    sun.shadow.mapSize.set(1536, 1536);
    scene.add(sun);
    const markers = new THREE.Group();
    const route = new THREE.Group();
    const devices = new THREE.Group();
    scene.add(markers, route, devices);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.className = 'block size-full';
    canvas.setAttribute('aria-label', '3D warehouse. Use arrow keys to pan, or use the asset picker to select a cart.');
    element.prepend(canvas);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    const controls = new OrbitControls(camera, canvas);
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = 1.27;
    controls.minZoom = 0.65;
    controls.maxZoom = 5;
    controls.listenToKeyEvents(canvas);
    const projected = new THREE.Vector3();
    const projectedAlert = new THREE.Vector3();
    const measure = (index: number, start: THREE.Vector3, end: THREE.Vector3) => {
      const group = rulers.current?.children[index];
      const line = group?.querySelector('line');
      const text = group?.querySelector('text');
      if (!line || !text) return;
      const screen = (point: THREE.Vector3) => {
        point.project(camera);
        return [(point.x + 1) * element.clientWidth / 2, (1 - point.y) * element.clientHeight / 2];
      };
      const [x1, y1] = screen(start);
      const [x2, y2] = screen(end);
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(x2));
      line.setAttribute('y2', String(y2));
      let angle = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
      if (angle > 90) angle -= 180;
      if (angle < -90) angle += 180;
      text.setAttribute('transform', 'translate(' + (x1 + x2) / 2 + ' ' + (y1 + y2) / 2 + ') rotate(' + angle + ')');
    };
    const placeLabel = (label: HTMLElement, point: THREE.Vector3) => {
      projected.copy(point).project(camera);
      label.hidden = Math.abs(projected.x) > 0.93 || Math.abs(projected.y) > 0.9;
      label.style.left = (50 + projected.x * 50) + '%';
      label.style.top = (50 - projected.y * 50) + '%';
    };
    const draw = () => {
      renderer.render(scene, camera);
      const left = -width_m / 2;
      const back = -height_m / 2;
      measure(0, new THREE.Vector3(left, 0, back - 1.2), new THREE.Vector3(-left, 0, back - 1.2));
      measure(1, new THREE.Vector3(left - 1.2, 0, back), new THREE.Vector3(left - 1.2, 0, -back));
      const marker = markers.children.find((child) => child.userData.selected);
      const label = selectedLabel.current;
      if (label) {
        label.hidden = !marker;
        if (marker) placeLabel(label, new THREE.Vector3(marker.position.x, 1.43, marker.position.z));
      }
      Array.from(zoneLabels.current?.children ?? []).forEach((child, index) => {
        const zone = layout.zones[index];
        if (!(child instanceof HTMLElement) || !zone) return;
        const zMargin = (zone.y_max - zone.y_min) * 0.09;
        const [x, z] = warehousePoint((zone.x_min + zone.x_max) / 2, zone.y_min + zMargin, floor);
        const levels = layout.racks.reduce((highest, rack) => rack.zone_id === zone.id ? Math.max(highest, rack.levels) : highest, 0);
        placeLabel(child, new THREE.Vector3(x, levels > 0 ? Math.min(levels, 12) * 1.03 + 0.1 : 0.22, z));
      });
      for (const label of alertLabels.current?.children ?? []) {
        if (!(label instanceof HTMLElement)) continue;
        placeLabel(label, projectedAlert.set(Number(label.dataset.x), Number(label.dataset.y), Number(label.dataset.z)));
      }
      Array.from(deviceLabels.current?.children ?? []).forEach((child, index) => {
        const entry = devices.children[index];
        if (!(child instanceof HTMLElement)) return;
        if (entry) placeLabel(child, entry.position);
        else child.hidden = true;
      });
    };
    const paddedBounds = bounds.clone().expandByVector(new THREE.Vector3(1.4, 0, 1.4));
    paddedBounds.max.y = Math.max(paddedBounds.max.y, maxDeviceHeight);
    const { center, camera: heroCamera } = warehouseOverviewCamera(paddedBounds);
    const frame = () => {
      const width = Math.max(element.clientWidth, 1);
      const height = Math.max(element.clientHeight, 1);
      const { halfWidth, halfHeight } = warehouseFrustum(heroCamera, paddedBounds, width / height);
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    const resize = () => {
      frame();
      draw();
    };
    const fit = () => {
      controls.target.copy(center);
      camera.position.copy(heroCamera.position);
      camera.zoom = 1;
      frame();
      controls.update();
      draw();
    };
    view.current = { camera, controls, markers, route, devices, draw, fit, createCart: carts.create,
      updateShadows: () => { renderer.shadowMap.needsUpdate = true; } };
    controls.addEventListener('change', draw);
    fit();
    const observer = new ResizeObserver(resize);
    observer.observe(element);

    let start: [number, number] | null = null;
    const down = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) start = [event.clientX, event.clientY];
      else start = null;
    };
    const up = (event: PointerEvent) => {
      const from = start;
      start = null;
      if (!from || !event.isPrimary || Math.hypot(event.clientX - from[0], event.clientY - from[1]) > 5) return;
      const rect = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), camera);
      const hit = ray.intersectObjects(markers.children, true)[0];
      const assetId = hit?.object.parent?.userData.id as string | undefined;
      if (assetId) select.current(assetId);
    };
    const lost = (event: Event) => { event.preventDefault(); setUnavailable(true); };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('webglcontextlost', lost);
    return () => {
      view.current = null;
      observer.disconnect();
      controls.removeEventListener('change', draw);
      controls.dispose();
      dispose();
      carts.dispose();
      sun.shadow.dispose();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('webglcontextlost', lost);
      renderer.dispose();
      canvas.remove();
    };
  }, [height_m, layout, maxDeviceHeight, unavailable, width_m]);

  useEffect(() => {
    const current = view.current;
    if (!current) return;
    const floor = { width_m, height_m };
    for (const asset of assets) {
      const point = assetPoint(asset, floor);
      if (!point) continue;
      const selected = asset.id === assetId;
      const marker = current.createCart(selected, asset.asset_type.toLowerCase().includes('tote'));
      marker.position.set(point[0], 0, point[1]);
      marker.userData = { id: asset.id, selected };
      current.markers.add(marker);
    }
    current.updateShadows();
    current.draw();
    return () => { current.markers.clear(); };
  }, [assetId, assets, height_m, layout, maxDeviceHeight, unavailable, width_m]);

  useEffect(() => {
    const current = view.current;
    if (!current) return;
    if (!showDevices) {
      current.draw();
      return;
    }
    const footGeometry = new THREE.RingGeometry(0.22, 0.36, 24).rotateX(-Math.PI / 2);
    const materials = Object.fromEntries(Object.entries(DEVICE_KINDS).map(([kind, style]) =>
      [kind, new THREE.MeshBasicMaterial({ color: style.color })]));
    const stemMaterial = new THREE.LineBasicMaterial({ color: DEVICE_KINDS.anchor.color, transparent: true, opacity: 0.55 });
    const stems: THREE.BufferGeometry[] = [];
    for (const { device, point: [x, y, z] } of visibleDevices) {
      const marker = new THREE.Group();
      marker.position.set(x, y + 0.35, z);
      const footprint = new THREE.Mesh(footGeometry, materials[device.kind]);
      footprint.position.y = -y - 0.30;
      marker.add(footprint);
      if (device.kind === 'anchor' && y > 0) {
        const line = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -y - 0.3, 0), new THREE.Vector3()]);
        stems.push(line);
        marker.add(new THREE.Line(line, stemMaterial));
      }
      current.devices.add(marker);
    }
    current.draw();
    return () => {
      current.devices.clear();
      stems.forEach((stem) => stem.dispose());
      stemMaterial.dispose();
      footGeometry.dispose();
      Object.values(materials).forEach((material) => material.dispose());
    };
  }, [layout, visibleDevices, maxDeviceHeight, showDevices, unavailable]);

  const routeSegments = useMemo(() => recordedRoute(history?.id === assetId ? history.positions : [], { width_m, height_m }),
    [assetId, height_m, history, width_m]);
  useEffect(() => {
    const current = view.current;
    if (!current || !routeSegments.length) return;
    const geometry = new THREE.CircleGeometry(0.085, 12).rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({ color: '#e95612' });
    const dots: THREE.Vector3[] = [];
    for (const segment of routeSegments) {
      const curve = new THREE.CurvePath<THREE.Vector3>();
      for (let i = 1; i < segment.length; i++) {
        const [x1, z1] = segment[i - 1];
        const [x2, z2] = segment[i];
        curve.add(new THREE.LineCurve3(new THREE.Vector3(x1, 0.066, z1), new THREE.Vector3(x2, 0.066, z2)));
      }
      const intervals = Math.min(360, Math.max(1, Math.ceil(curve.getLength() / 0.29)));
      for (let i = 0; i <= intervals; i++) dots.push(curve.getPoint(i / intervals));
    }
    const dotted = new THREE.InstancedMesh(geometry, material, dots.length);
    const matrix = new THREE.Matrix4();
    dots.forEach((point, index) => dotted.setMatrixAt(index, matrix.makeTranslation(point.x, point.y, point.z)));
    current.route.add(dotted);
    current.draw();
    return () => {
      current.route.remove(dotted);
      dotted.dispose();
      geometry.dispose();
      material.dispose();
      if (view.current === current) current.draw();
    };
  }, [layout, maxDeviceHeight, routeSegments, unavailable]);

  useEffect(() => {
    const current = view.current;
    if (!current || !focusedZone) return;
    const [x, z] = warehousePoint((focusedZone.x_min + focusedZone.x_max) / 2, (focusedZone.y_min + focusedZone.y_max) / 2, { width_m, height_m });
    const delta = new THREE.Vector3(x, 0, z).sub(current.controls.target);
    current.controls.target.add(delta);
    current.camera.position.add(delta);
    current.camera.zoom = 1.5;
    current.camera.updateProjectionMatrix();
    current.controls.update();
    current.draw();
  }, [focusedZone, width_m, height_m, maxDeviceHeight]);

  useEffect(() => {
    view.current?.draw();
  }, [alertLocations, layout, maxDeviceHeight, unavailable]);

  function inspectAlert(id: string) {
    setInspectedAlertId(id);
    const location = alertLocations.groups.find((group) => group.alerts.some((alert) => alert.id === id));
    const current = view.current;
    if (!location || !current) return;

    const [x, y, z] = location.point;
    const delta = new THREE.Vector3(x, y / 2, z).sub(current.controls.target);
    current.controls.target.add(delta);
    current.camera.position.add(delta);
    current.controls.update();
    current.draw();
  }

  if (unavailable) return (
    <div role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
      3D rendering is unavailable in this browser. <button type="button" onClick={onUse2D} className="font-semibold text-sky-800 underline">Open 2D map</button>
    </div>
  );
  return (
    <section aria-label="3D warehouse map" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <p className="font-display text-sm font-bold">{warehouse.name}</p>
          <p className="mt-0.5 text-xs text-slate-600">{width_m} × {height_m} m · {warehouse.positioning_mode === 'SIMULATED' ? 'Simulated positioning' : warehouse.positioning_mode === 'BLE_AOA' ? 'BLE angle-of-arrival positioning' : 'BLE signal-strength positioning'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">Asset
            <select value={assetId ?? ''} onChange={(event) => select.current(event.target.value || null)} className="max-w-40 rounded-lg border border-slate-300 px-2 py-1">
              <option value="">Select an asset</option>
              {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.code}</option>)}
            </select>
          </label>
          <button type="button" aria-pressed={showDevices} onClick={() => {
            setShowDevices(!showDevices);
            if (showDevices) setSelectedDeviceId(null);
          }} className={'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 font-semibold ' + (showDevices ? 'border-sky-200 bg-sky-50 text-sky-900' : 'border-slate-200 hover:bg-slate-50')}>
            <Radio className="size-4" aria-hidden="true" /> RF Devices
          </button>
          <button type="button" onClick={() => view.current?.fit()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 font-semibold hover:bg-slate-50"><Maximize className="size-3.5" aria-hidden="true" /> Fit warehouse</button>
        </div>
      </div>
      {showDevices && <div role="group" aria-label="Filter RF devices by type" className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
        <button type="button" aria-pressed={deviceFilter === 'all'} onClick={() => setDeviceFilter('all')}
          className={'rounded-full border px-3 py-1.5 text-xs font-semibold ' + (deviceFilter === 'all' ? 'border-slate-700 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700')}>
          All devices <span className="ml-1 tabular-nums">{mappedDevices.length}</span>
        </button>
        {DEVICE_KIND_ORDER.map((kind) => {
          const style = DEVICE_KINDS[kind];
          const count = mappedDevices.filter(({ device }) => device.kind === kind).length;
          return <button type="button" key={kind} aria-pressed={deviceFilter === kind}
            onClick={() => {
              setDeviceFilter(kind);
              if (selectedDevice?.kind !== kind) setSelectedDeviceId(null);
            }} className={'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold hover:shadow-sm ' + (deviceFilter === kind ? style.tint : 'border-slate-200 bg-white')}>
            <style.icon className="size-3.5" style={{ color: style.color }} aria-hidden="true" />
            {style.filter} <span className="tabular-nums text-slate-600">{count}</span>
          </button>;
        })}
      </div>}
      <div className="grid lg:grid-cols-[minmax(0,1fr)_245px]">
      <div ref={host} className="relative h-[390px] min-w-0 overflow-hidden sm:h-[550px]">
        <svg ref={rulers} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-hidden">
          {[width_m, height_m].map((length, index) => <g key={index}>
            <line stroke="#796c60" strokeWidth="0.9" />
            <text dy="-4" textAnchor="middle" className="fill-slate-900 text-[11px] font-bold" stroke="#ede6de" strokeWidth="3" paintOrder="stroke">{length} m</text>
          </g>)}
        </svg>
        <div ref={zoneLabels} aria-hidden="true" className="pointer-events-none absolute inset-0">
          {layout.zones.map((zone) => <span key={zone.id} hidden className={'absolute -translate-x-1/2 whitespace-nowrap rounded-lg border bg-white/95 px-2 py-0.5 text-[11px] font-bold shadow-sm ' + (zone.id === zoneId ? 'border-sky-600 text-sky-800' : 'border-slate-300')}>{ZONE_LABELS[zone.code] ?? zone.code}</span>)}
        </div>
        <span ref={selectedLabel} hidden aria-hidden="true" className="pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded bg-sky-700 px-2 py-1 text-xs font-bold text-white">{selected?.code}</span>
        <div ref={deviceLabels} className="pointer-events-none absolute inset-0">
          {showDevices && visibleDevices.map(({ device }) => {
            const style = DEVICE_KINDS[device.kind];
            const label = deviceLabel(device.kind, device, zones, true);
            const active = deviceKey(device) === selectedDeviceId;
            const offset = device.kind === 'reader' ? '-8px' : device.kind === 'gateway' ? '8px' : '0px';
            return <button type="button" key={deviceKey(device)} hidden
              aria-label={label} aria-pressed={active} title={label}
              onClick={() => setSelectedDeviceId(active ? null : deviceKey(device))}
              style={{ marginLeft: offset }}
              className={'pointer-events-auto absolute grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white shadow-md hover:z-10 focus-visible:z-10 ' + style.badge + (active ? ' z-10 ring-2 ring-slate-700' : '')}>
              <style.icon className="size-3.5" aria-hidden="true" />
              {active && <span className="pointer-events-none absolute bottom-full left-1/2 mb-1 max-w-40 -translate-x-1/2 truncate rounded-md bg-slate-900 px-2 py-1 text-[11px] font-semibold text-white shadow-sm" aria-hidden="true">{deviceLabel(device.kind, device, zones)}</span>}
            </button>;
          })}
        </div>
        <div ref={alertLabels} className="pointer-events-none absolute inset-0 z-20">
          {alertLocations.groups.map(({ point: [x, y, z], alerts: groupAlerts }) => {
            const alert = groupAlerts[0];
            const active = groupAlerts.some((entry) => entry.id === inspectedAlertId);
            return <button key={alert.id} type="button" hidden data-x={x} data-y={y} data-z={z}
              aria-pressed={active} aria-label={alert.severity + ' · ' + alert.category.replaceAll('_', ' ') + ' · ' + groupAlerts.length + ' alerts at this location'}
              title={alert.category.replaceAll('_', ' ') + ' · ' + alert.location_label}
              onClick={() => inspectAlert(active ? inspectedAlertId : alert.id)}
              className={'pointer-events-auto absolute inline-flex -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap rounded-lg border-2 border-white px-2 py-1 text-xs font-bold shadow-md ' + alertSeverity[alert.severity].badge + (active ? ' z-10 ring-2 ring-slate-900' : '')}>
              <AlertTriangle className="size-3.5" aria-hidden="true" /> {alert.severity} {groupAlerts.length > 1 && <span>· {groupAlerts.length}</span>}
            </button>;
          })}
        </div>
        <div aria-hidden="true" className="pointer-events-none absolute bottom-2 left-2 rounded-lg border border-white/70 bg-white/90 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 shadow-sm sm:bottom-3 sm:left-3">
          Drag to rotate · Scroll to zoom
        </div>
      </div>
      <aside aria-label="Map details" className="space-y-4 border-t border-slate-200 bg-white p-4 text-sm lg:border-l lg:border-t-0">
        <div className="space-y-2 rounded-lg border border-slate-200 p-3">
          <h2 className="font-display font-bold">Active alerts <span className="tabular-nums">({alertLocations.active.length})</span></h2>
          {alertLocations.active.length ? <>
            <label className="grid gap-1 font-medium">Inspect alert
              <select value={inspectedAlert?.id ?? ''} onChange={(event) => inspectAlert(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                <option value="">Select an alert</option>
                {alertLocations.active.map((alert) => <option key={alert.id} value={alert.id}>
                  {alert.severity} · {alert.category.replaceAll('_', ' ')} · {alert.location_label}
                </option>)}
              </select>
            </label>
            {inspectedAlert && <div className="space-y-2">
              <span className={'inline-block rounded-md px-2 py-0.5 text-xs font-bold ' + alertSeverity[inspectedAlert.severity].badge}>{inspectedAlert.severity}</span>
              <h3 className="font-semibold">{inspectedAlert.category.replaceAll('_', ' ')}</h3>
              <p>{inspectedAlert.location_label || 'Location unavailable'} · {displayStatus(inspectedAlert.status)}</p>
              <p className="text-slate-700"><GatewayTimestamp value={inspectedAlert.detected_at} /></p>
              {!alertLocations.groups.some((group) => group.alerts.includes(inspectedAlert)) && <p className="text-slate-600">No mappable position</p>}
              <button type="button" onClick={() => onOpenAlert(inspectedAlert.id)} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 font-semibold text-sky-800">Open alert details</button>
            </div>}
          </> : <p className="text-slate-600">No active alerts.</p>}
        </div>
        {showDevices && <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold">Map inspector</h2>
            <span role="status" className="text-xs text-slate-600">{visibleDevices.length} shown</span>
          </div>
          <label className="grid gap-1 text-xs font-semibold">Inspect device
            <select value={selectedDevice ? deviceKey(selectedDevice) : ''} onChange={(event) => setSelectedDeviceId(event.target.value || null)} className="w-full min-w-0 truncate rounded-lg border border-slate-300 bg-white px-2 py-1.5">
              <option value="">Select a device</option>
              {visibleDevices.map(({ device }) => <option key={deviceKey(device)} value={deviceKey(device)}>{deviceLabel(device.kind, device, zones, true)}</option>)}
            </select>
          </label>
          {!visibleDevices.length && <p role="status" className="text-xs text-slate-600">No mapped devices in this view.</p>}
        </div>}
        {selectedDevice ? <div className="space-y-2 rounded-lg border border-slate-200 p-3">
          <div className={'rounded-lg border px-2.5 py-2 text-xs font-semibold ' + DEVICE_KINDS[selectedDevice.kind].tint}>{DEVICE_KINDS[selectedDevice.kind].label}</div>
          <h3 className="break-words font-semibold">{deviceLabel(selectedDevice.kind, selectedDevice, zones)}</h3>
          <p className="text-xs leading-relaxed text-slate-600">{DEVICE_KINDS[selectedDevice.kind].explanation}</p>
          <dl className="space-y-2 text-xs">
            <div><dt className="text-slate-600">Status</dt><dd className={selectedDevice.status === 'ONLINE' ? 'font-semibold text-emerald-800' : 'font-semibold text-slate-800'}>{deviceStatus}</dd></div>
            <div><dt className="text-slate-600">Zone</dt><dd>{zones.find((zone) => zone.id === selectedDevice.zone_id)?.name ?? selectedDevice.zone_id ?? 'Unknown'}</dd></div>
            <div><dt className="text-slate-600">Last seen</dt><dd><GatewayTimestamp value={selectedDevice.kind === "reader" ? selectedDevice.last_heartbeat : selectedDevice.last_seen} /></dd></div>
            <div><dt className="text-slate-600">Device ID</dt><dd className="break-all">{selectedDevice.id}</dd></div>
            {selectedDevice.kind === 'reader' && <div><dt className="text-slate-600">Protocol</dt><dd>{selectedDevice.protocol.startsWith('SIMULATED_') ? 'Simulated ' + selectedDevice.protocol.slice(10) : selectedDevice.protocol}</dd></div>}
            {selectedDevice.kind === 'gateway' && <div><dt className="text-slate-600">Ingest protocol</dt><dd>{selectedDevice.ingest_protocol}</dd></div>}
            {selectedDevice.kind === 'anchor' && <>
              <div><dt className="text-slate-600">Mount height</dt><dd>{Number.isFinite(selectedDevice.z) && selectedDevice.z >= 0 ? selectedDevice.z + ' m' : 'Unspecified'}</dd></div>
              <div><dt className="text-slate-600">Calibration</dt><dd>{selectedDevice.calibrated ? 'Calibrated' : 'Not calibrated'}</dd></div>
            </>}
          </dl>
        </div> : selected ? <>
          <div className="flex items-center gap-2 rounded-lg bg-sky-600 px-3 py-2.5 font-bold text-white">
            <ShoppingCart className="size-4" aria-hidden="true" /> {selected.code}
          </div>
          <div className="space-y-2">
            <p className="font-semibold">{selected.name}</p>
            <dl className="space-y-3">
              <div>
                <dt className="mb-1 flex items-center gap-1.5 text-xs text-slate-600"><MapPin className="size-3.5 text-sky-700" aria-hidden="true" /> Current zone</dt>
                <dd className="rounded-lg bg-slate-100 px-3 py-2 text-center font-semibold">{selected.zone_name ?? zones.find((zone) => zone.id === selected.current_zone_id)?.name ?? 'Zone unknown'}</dd>
              </div>
              <div>
                <dt className="mb-1 text-xs text-slate-600">Location confidence</dt>
                <dd className="rounded-lg bg-sky-50 px-3 py-2 text-center text-xl font-bold tabular-nums text-sky-800"><PercentageBadge value={selected.location_confidence * 100} metric="confidence" /></dd>
              </div>
              <div><dt className="text-xs text-slate-600">Data source</dt><dd>{selected.data_source === 'SIMULATOR' ? 'Simulated' : 'Hardware'}</dd></div>
              <div><dt className="text-xs text-slate-600">BLE beacon</dt><dd>{selected.beacon_id ?? 'Not associated'}</dd></div>
              <div><dt className="text-xs text-slate-600">Last seen</dt><dd>{selected.last_seen ? new Date(selected.last_seen).toLocaleTimeString() : '—'}</dd></div>
            </dl>
          </div>
          {!assetPoint(selected, warehouse) && <p role="status" className="text-xs text-slate-600">Position unavailable</p>}
          <div className="flex items-center gap-2 text-xs text-slate-600">
            {routeSegments.length > 0 && <span aria-hidden="true" className="w-6 border-t-[3px] border-dotted border-sky-600" />}
            {history?.id !== assetId ? 'Loading route…' : history.error ? 'Route update unavailable' : routeSegments.length ? 'Recorded route' : 'No recent route'}
          </div>
          <button type="button" onClick={() => onDetails(selected.id)} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 font-semibold text-sky-800">Asset history</button>
        </> : <>
          {showDevices && <ul aria-label="What each RF device does" className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {DEVICE_KIND_ORDER.map((kind) => {
              const style = DEVICE_KINDS[kind];
              return <li key={kind} className="flex items-center gap-2.5 p-2.5">
                <span className={'grid size-8 shrink-0 place-items-center rounded-lg border ' + style.tint}><style.icon className="size-4" aria-hidden="true" /></span>
                <span><strong className="block text-xs">{style.label}</strong><span className="block text-xs text-slate-600">{style.role}</span></span>
              </li>;
            })}
          </ul>}
          <p className="text-xs leading-relaxed text-slate-600">Select a cart to see its location and recorded route.</p>
        </>}
      </aside>
      </div>
    </section>
  );
}
