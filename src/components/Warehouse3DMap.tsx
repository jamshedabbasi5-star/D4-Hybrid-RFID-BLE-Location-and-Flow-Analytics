import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Asset, Rack, Warehouse, WarehouseZone } from '../types/platform';
import { assetPoint, warehousePoint } from './warehouseMapGeometry';
import { makeCartModels, makeWarehouseScene, warehouseFrustum, warehouseOverviewCamera } from './warehouseScene';

interface Props {
  warehouse: Warehouse;
  zones: WarehouseZone[];
  racks: Rack[];
  assets: Asset[];
  assetId: string | null;
  zoneId: string | null;
  onSelectAsset: (id: string | null) => void;
  onDetails: (id: string) => void;
  onUse2D: () => void;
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
  createCart: ReturnType<typeof makeCartModels>['create'];
  updateShadows: () => void;
  draw: () => void;
  fit: () => void;
}

export default function Warehouse3DMap({ warehouse, zones, racks, assets, assetId, zoneId, onSelectAsset, onDetails, onUse2D }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView | null>(null);
  const select = useRef(onSelectAsset);
  const selectedLabel = useRef<HTMLSpanElement>(null);
  const zoneLabels = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const { width_m, height_m } = warehouse;
  // The API can refresh unchanged arrays while an operator is rotating the map.
  const layoutKey = JSON.stringify({ zones, racks });
  const layout: { zones: WarehouseZone[]; racks: Rack[] } = useMemo(() => JSON.parse(layoutKey), [layoutKey]);
  const selected = assets.find((asset) => asset.id === assetId);
  const focusedZone = layout.zones.find((zone) => zone.id === zoneId);
  useEffect(() => { select.current = onSelectAsset; }, [onSelectAsset]);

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
    scene.add(markers);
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
    const placeLabel = (label: HTMLElement, point: THREE.Vector3) => {
      projected.copy(point).project(camera);
      label.hidden = Math.abs(projected.x) > 0.93 || Math.abs(projected.y) > 0.9;
      label.style.left = (50 + projected.x * 50) + '%';
      label.style.top = (50 - projected.y * 50) + '%';
    };
    const draw = () => {
      renderer.render(scene, camera);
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
    };
    const { center, camera: heroCamera } = warehouseOverviewCamera(bounds);
    const frame = () => {
      const width = Math.max(element.clientWidth, 1);
      const height = Math.max(element.clientHeight, 1);
      const { halfWidth, halfHeight } = warehouseFrustum(heroCamera, bounds, width / height);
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
    view.current = { camera, controls, markers, draw, fit, createCart: carts.create,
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
  }, [height_m, layout, unavailable, width_m]);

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
  }, [assetId, assets, height_m, layout, unavailable, width_m]);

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
  }, [focusedZone, width_m, height_m]);

  if (unavailable) return (
    <div role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
      3D rendering is unavailable in this browser. <button type="button" onClick={onUse2D} className="font-semibold text-sky-800 underline">Open 2D map</button>
    </div>
  );
  return (
    <section aria-label="3D warehouse map" className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3">
        <span className="text-sm font-semibold">{warehouse.name} · {width_m} × {height_m} m</span>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">Asset
            <select value={assetId ?? ''} onChange={(event) => onSelectAsset(event.target.value || null)} className="max-w-40 rounded-lg border border-slate-300 px-2 py-1">
              <option value="">Select an asset</option>
              {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.code}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => view.current?.fit()} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold hover:bg-slate-50">Fit warehouse</button>
        </div>
      </div>
      <div ref={host} className="relative h-[420px] overflow-hidden sm:h-[540px]">
        <div ref={zoneLabels} aria-hidden="true" className="pointer-events-none absolute inset-0">
          {layout.zones.map((zone) => <span key={zone.id} hidden className={'absolute -translate-x-1/2 whitespace-nowrap rounded-lg border bg-white/95 px-2 py-0.5 text-[11px] font-bold shadow-sm ' + (zone.id === zoneId ? 'border-sky-600 text-sky-800' : 'border-slate-300')}>{ZONE_LABELS[zone.code] ?? zone.code}</span>)}
        </div>
        <span ref={selectedLabel} hidden aria-hidden="true" className="pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded bg-sky-700 px-2 py-1 text-xs font-bold text-white">{selected?.code}</span>
      </div>
      {selected && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 p-3 text-sm">
        <strong>{selected.code} · {selected.name}</strong>
        <span>{selected.zone_name ?? zones.find((zone) => zone.id === selected.current_zone_id)?.name ?? 'Zone unknown'}</span>
        <span>{selected.data_source === 'SIMULATOR' ? 'Simulated' : 'Hardware'} · {Math.round(selected.location_confidence * 100)}% confidence</span>
        <span>Last seen {selected.last_seen ? new Date(selected.last_seen).toLocaleTimeString() : '—'}</span>
        {!assetPoint(selected, warehouse) && <span>Position unavailable</span>}
        <button type="button" onClick={() => onDetails(selected.id)} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 font-semibold text-sky-800">Asset history</button>
      </div>}
    </section>
  );
}
