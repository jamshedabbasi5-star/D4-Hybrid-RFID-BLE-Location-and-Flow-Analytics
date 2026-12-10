import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Asset, Rack, Warehouse, WarehouseZone } from '../types/platform';
import { assetPoint, warehousePoint } from './warehouseMapGeometry';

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

function makeFloor(floor: Pick<Warehouse, 'width_m' | 'height_m'>, zones: WarehouseZone[], racks: Rack[]) {
  const group = new THREE.Group();
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  function box(x: number, y: number, z: number, w: number, h: number, d: number, color: string) {
    let material = materials.get(color);
    if (!material) {
      material = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
      materials.set(color, material);
    }
    const mesh = new THREE.Mesh(unitBox, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    group.add(mesh);
  }

  const { width_m: width, height_m: depth } = floor;
  box(0, -0.23, 0, width, 0.46, depth, '#d8d4cf');
  box(0, 0.5, -depth / 2, width, 1, 0.22, '#a7a29d');
  for (const zone of zones) {
    const w = zone.x_max - zone.x_min;
    const d = zone.y_max - zone.y_min;
    if (!(w > 0 && d > 0)) continue;
    const [x, z] = warehousePoint(zone.x_min + w / 2, zone.y_min + d / 2, floor);
    const pastel = new THREE.Color(zone.color || '#98918a').lerp(new THREE.Color('#ffffff'), 0.77);
    box(x, 0.015, z, w, 0.03, d, '#' + pastel.getHexString());
    const border = zone.is_restricted ? '#b93426' : '#caab76';
    const height = zone.is_restricted ? 0.7 : 0.035;
    for (const end of [-1, 1]) {
      box(x, height / 2 + 0.035, z + end * d / 2, w, height, 0.065, border);
      box(x + end * w / 2, height / 2 + 0.035, z, 0.065, height, d, border);
    }
    if (zone.zone_type === 'AISLE') {
      for (let i = 1; i < w - 0.5; i += 2) box(x - w / 2 + i, 0.045, z, 0.8, 0.025, 0.08, '#ffffff');
    }
  }
  for (const rack of racks) {
    const [x, z] = warehousePoint(rack.x + rack.width / 2, rack.y + rack.height / 2, floor);
    const levels = Math.max(1, Math.min(12, rack.levels));
    const bays = Math.max(1, Math.ceil(rack.width / 3));
    const spacing = rack.width / bays;
    const height = levels * 0.8 + 0.3;
    for (let b = 0; b <= bays; b++) {
      for (const side of [-1, 1]) box(x - rack.width / 2 + b * spacing, height / 2, z + side * rack.height / 2, 0.12, height, 0.12, '#35434b');
    }
    for (let level = 0; level < levels; level++) {
      const y = 0.22 + level * 0.8;
      box(x, y, z, rack.width, 0.12, rack.height, '#ca480d');
      for (let b = 0; b < bays; b++) {
        box(x - rack.width / 2 + (b + 0.5) * spacing, y + 0.31, z, spacing * 0.69, 0.48, rack.height * 0.72, b % 2 ? '#c59262' : '#dcb085');
      }
    }
  }
  return { group, dispose: () => { unitBox.dispose(); materials.forEach((item) => item.dispose()); } };
}

interface SceneView {
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  markers: THREE.Group;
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
    const { group, dispose } = makeFloor(floor, layout.zones, layout.racks);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#f6efe8');
    scene.add(group, new THREE.HemisphereLight('#fffdf9', '#b3a296', 2.2));
    const sun = new THREE.DirectionalLight('#fff4e5', 2.5);
    sun.position.set(-15, 35, 12);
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
    controls.minPolarAngle = 0.08;
    controls.maxPolarAngle = Math.PI / 2.6;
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
        if (marker) placeLabel(label, new THREE.Vector3(marker.position.x, 1.6, marker.position.z));
      }
      Array.from(zoneLabels.current?.children ?? []).forEach((child, index) => {
        const zone = layout.zones[index];
        if (!(child instanceof HTMLElement) || !zone) return;
        const [x, z] = warehousePoint((zone.x_min + zone.x_max) / 2, zone.y_min + 0.65, floor);
        placeLabel(child, new THREE.Vector3(x, zone.zone_type === 'RACK_BAY' ? 2.85 : 0.14, z));
      });
    };
    const resize = () => {
      const w = Math.max(element.clientWidth, 1);
      const h = Math.max(element.clientHeight, 1);
      const aspect = w / h;
      const span = Math.max(height_m * 0.62, width_m * 0.58 / aspect);
      camera.left = -span * aspect;
      camera.right = span * aspect;
      camera.top = span;
      camera.bottom = -span;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      draw();
    };
    const fit = () => {
      controls.target.set(0, 0, 0);
      camera.position.set(width_m * 0.24, Math.max(width_m, height_m) * 0.85, height_m * 0.77);
      camera.zoom = 1;
      camera.updateProjectionMatrix();
      controls.update();
      draw();
    };
    view.current = { camera, controls, markers, draw, fit };
    controls.addEventListener('change', draw);
    fit();
    resize();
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
      const hit = ray.intersectObjects(markers.children, false)[0];
      if (hit) select.current(hit.object.userData.id as string);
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
    const geometry = new THREE.CylinderGeometry(0.49, 0.65, 0.35, 24);
    const normal = new THREE.MeshStandardMaterial({ color: '#246e83' });
    const active = new THREE.MeshStandardMaterial({ color: '#eb5309', emissive: '#521300' });
    for (const asset of assets) {
      const point = assetPoint(asset, floor);
      if (!point) continue;
      const selected = asset.id === assetId;
      const marker = new THREE.Mesh(geometry, selected ? active : normal);
      marker.position.set(point[0], 0.32, point[1]);
      marker.userData = { id: asset.id, selected };
      if (selected) marker.scale.setScalar(1.35);
      current.markers.add(marker);
    }
    current.draw();
    return () => {
      current.markers.clear();
      geometry.dispose();
      normal.dispose();
      active.dispose();
    };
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
          {layout.zones.map((zone) => <span key={zone.id} hidden className={'absolute -translate-x-1/2 rounded border bg-white/90 px-1.5 py-0.5 text-[11px] font-bold ' + (zone.id === zoneId ? 'border-sky-600 text-sky-800' : 'border-slate-200')}>{zone.code}</span>)}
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
