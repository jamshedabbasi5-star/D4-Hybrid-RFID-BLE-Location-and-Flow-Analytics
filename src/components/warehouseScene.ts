import * as THREE from 'three';
import type { Rack, Warehouse, WarehouseZone } from '../types/platform';
import { warehousePoint } from './warehouseMapGeometry';

type Floor = Pick<Warehouse, 'width_m' | 'height_m'>;
type Box = [x: number, y: number, z: number, width: number, height: number, depth: number];

export function warehouseOverviewCamera(bounds: THREE.Box3) {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const camera = new THREE.OrthographicCamera();
  camera.position.copy(center).add(new THREE.Vector3(-0.14, 0.9, 1.12).multiplyScalar(Math.max(size.x, size.y, size.z)));
  camera.lookAt(center);
  return { center, camera };
}

export function warehouseFrustum(camera: THREE.OrthographicCamera, bounds: THREE.Box3, aspect: number) {
  camera.updateMatrixWorld();
  const point = new THREE.Vector3();
  let horizontal = 0;
  let vertical = 0;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        point.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
        horizontal = Math.max(horizontal, Math.abs(point.x));
        vertical = Math.max(vertical, Math.abs(point.y));
      }
    }
  }
  const halfHeight = Math.max(vertical, horizontal / aspect) * 1.13;
  return { halfWidth: halfHeight * aspect, halfHeight };
}

export function makeCartModels() {
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const wheel = new THREE.CylinderGeometry(0.16, 0.16, 0.11, 14);
  const ring = new THREE.RingGeometry(0.92, 1.04, 48);
  const chassis = new THREE.MeshStandardMaterial({ color: '#354653', roughness: 0.68 });
  const activeChassis = new THREE.MeshStandardMaterial({ color: '#d75113', roughness: 0.68 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#292c2e' });
  const kraft = new THREE.MeshStandardMaterial({ color: '#c49160' });
  const tote = new THREE.MeshStandardMaterial({ color: '#477c87' });
  const selectedRing = new THREE.MeshBasicMaterial({ color: '#f75c18', opacity: 0.87, transparent: true, depthWrite: false });
  const materials = [chassis, activeChassis, rubber, kraft, tote, selectedRing];
  const geometries = [cube, wheel, ring];

  function create(selected: boolean, isTote: boolean) {
    const cart = new THREE.Group();
    const frame = selected ? activeChassis : chassis;
    function block(material: THREE.Material, [x, y, z, w, h, d]: Box) {
      const mesh = new THREE.Mesh(cube, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(w, h, d);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      cart.add(mesh);
    }
    block(frame, [0, 0.32, 0, 1.55, 0.15, 0.91]);
    for (const side of [-1, 1]) {
      block(frame, [-0.68, 0.68, side * 0.4, 0.07, 0.7, 0.07]);
      for (const end of [-1, 1]) {
        const tyre = new THREE.Mesh(wheel, rubber);
        tyre.rotation.x = Math.PI / 2;
        tyre.position.set(end * 0.56, 0.17, side * 0.43);
        tyre.castShadow = true;
        cart.add(tyre);
      }
    }
    block(frame, [-0.68, 1.01, 0, 0.085, 0.08, 0.88]);
    if (isTote) {
      block(tote, [0.1, 0.58, 0, 1.04, 0.37, 0.72]);
      block(frame, [0.1, 0.78, 0, 1.1, 0.065, 0.78]);
    } else {
      for (const z of [-0.19, 0.19]) block(kraft, [0.13, 0.56, z, 0.95, 0.32, 0.33]);
      block(kraft, [0.07, 0.83, 0, 0.6, 0.2, 0.38]);
    }
    if (selected) {
      const outline = new THREE.Mesh(ring, selectedRing);
      outline.rotation.x = -Math.PI / 2;
      outline.position.y = 0.062;
      cart.add(outline);
    }
    return cart;
  }

  return {
    create,
    dispose: () => {
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
    },
  };
}

export function makeWarehouseScene(floor: Floor, zones: WarehouseZone[], racks: Rack[]) {
  const group = new THREE.Group();
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const batches = new Map<string, { material: THREE.MeshStandardMaterial; boxes: Box[]; castShadow: boolean; receiveShadow: boolean }>();
  function box(color: string, shape: Box, lighting: 'object' | 'floor' | 'detail' = 'object') {
    const key = color + ':' + lighting;
    let batch = batches.get(key);
    if (!batch) {
      batch = { material: new THREE.MeshStandardMaterial({ color, roughness: 0.88 }), boxes: [], castShadow: lighting === 'object', receiveShadow: lighting !== 'detail' };
      batches.set(key, batch);
    }
    batch.boxes.push(shape);
  }
  function pallets(x: number, z: number, width: number, depth: number, height: number, twoHigh = false) {
    for (const n of [-1, 0, 1]) box('#8d673e', [x, height + 0.045, z + depth * n * 0.32, width, 0.09, depth * 0.22]);
    for (const side of [-1, 1]) {
      const cartonX = x + side * width * 0.24;
      const cartonW = width * 0.43;
      const colors = side === 1 ? ['#c69562', '#d5a674'] : ['#dcb284', '#bd8b59'];
      for (let level = 0; level < (twoHigh ? 2 : 1); level++) {
        const base = height + 0.1 + level * 0.35;
        box(colors[level], [cartonX, base + 0.17, z, cartonW, 0.33, depth * 0.8]);
        box('#ebc994', [cartonX, base + 0.337, z, cartonW * 0.17, 0.008, depth * 0.81], 'detail');
        box('#efe4ce', [cartonX + cartonW * 0.19, base + 0.21, z + depth * 0.405, cartonW * 0.18, 0.065, 0.012], 'detail');
      }
    }
  }
  function bench(x: number, z: number, width: number, qc: boolean) {
    const depth = 0.88;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box('#4a5053', [x + sx * width * 0.43, 0.43, z + sz * 0.35, 0.075, 0.86, 0.075]);
    }
    box('#cc622e', [x, 0.69, z, width, 0.13, depth]);
    box('#f1e6d5', [x, 0.87, z, width, 0.12, depth]);
    if (qc) {
      box('#404e56', [x - width * 0.16, 1.17, z - 0.24, 0.44, 0.31, 0.09]);
      box('#9bb3be', [x - width * 0.16, 1.17, z - 0.19, 0.35, 0.22, 0.025], 'detail');
      box('#59656a', [x - width * 0.16, 0.96, z - 0.05, 0.37, 0.04, 0.25]);
    } else {
      box('#d6a26b', [x + width * 0.22, 1.07, z, 0.48, 0.29, 0.5]);
    }
  }
  function fence(x: number, z: number, w: number, d: number) {
    const red = '#a73e34';
    for (const side of [-1, 1]) {
      for (const y of [0.16, 0.62, 1.28]) {
        box(red, [x, y, z + side * d / 2, w, 0.055, 0.055]);
        box(red, [x + side * w / 2, y, z, 0.055, 0.055, d]);
      }
      for (let offset = 0; offset <= w; offset += 0.24) {
        box('#b5645c', [x - w / 2 + offset, 0.71, z + side * d / 2, 0.022, 1.1, 0.022], 'detail');
      }
      for (let offset = 0; offset <= d; offset += 0.24) {
        box('#b5645c', [x + side * w / 2, 0.71, z - d / 2 + offset, 0.022, 1.1, 0.022], 'detail');
      }
      for (const end of [-1, 1]) box(red, [x + side * w / 2, 0.73, z + end * d / 2, 0.12, 1.46, 0.12]);
    }
  }

  const { width_m: width, height_m: depth } = floor;
  box('#a6a8a6', [0, -0.26, 0, width, 0.5, depth], 'floor');
  box('#a9aaa6', [0, 0.98, -depth / 2, width, 1.96, 0.19]);
  box('#aba9a3', [0, 0.22, depth / 2, width, 0.44, 0.18]);
  for (const side of [-1, 1]) {
    box('#b5b4ae', [side * width / 2, 0.68, 0, 0.18, 1.36, depth]);
  }
  for (let x = -width / 2 + 0.35; x < width / 2; x += 4.8) {
    box('#777e80', [x, 1.03, -depth / 2 + 0.1, 0.17, 2.06, 0.27]);
    box('#cb7730', [x, 0.29, -depth / 2 + 0.21, 0.26, 0.58, 0.20]);
  }

  for (const zone of zones) {
    const w = zone.x_max - zone.x_min;
    const d = zone.y_max - zone.y_min;
    if (!(w > 0 && d > 0)) continue;
    const [x, z] = warehousePoint(zone.x_min + w / 2, zone.y_min + d / 2, floor);
    const concrete = new THREE.Color('#b7b5ae');
    const tint = new THREE.Color(zone.color || '#98918a');
    box('#' + concrete.lerp(tint, zone.is_restricted ? 0.22 : 0.13).getHexString(), [x, 0.012, z, w, 0.024, d], 'floor');
    const border = zone.is_restricted ? '#ac4332' : '#cfad60';
    for (const end of [-1, 1]) {
      box(border, [x, 0.033, z + end * d / 2, w, 0.018, 0.04], 'detail');
      box(border, [x + end * w / 2, 0.033, z, 0.04, 0.018, d], 'detail');
    }
    if (zone.is_restricted && w > 1 && d > 1) {
      fence(x, z, w - 0.18, d - 0.18);
      if (w > 3 && d > 3) {
        for (const side of [-1, 1]) {
          box('#747b7e', [x + side * w * 0.24, 0.29, z, 0.9, 0.56, 0.74]);
          box('#929a9c', [x + side * w * 0.24, 0.59, z, 0.94, 0.065, 0.78]);
        }
      }
    } else if (zone.zone_type === 'AISLE') {
      for (let i = 1; i < w - 0.5; i += 2) box('#ece4cd', [x - w / 2 + i, 0.041, z, 0.82, 0.014, 0.075], 'detail');
    } else if (zone.zone_type === 'PACKING' && w > 3 && d > 3) {
      const benchWidth = Math.min(w * 0.26, 2.15);
      for (const row of [-1, 1]) {
        bench(x - w * 0.23, z + row * d * 0.22, benchWidth, false);
        bench(x + w * 0.23, z + row * d * 0.22, benchWidth, true);
      }
    } else if (['RECEIVING', 'DISPATCH'].includes(zone.zone_type) && w > 3 && d > 3) {
      const count = Math.min(5, Math.max(1, Math.floor(d / 3.5)));
      const lane = d / count;
      const receiving = zone.zone_type === 'RECEIVING';
      const side = receiving ? -1 : 1;
      for (let i = 0; i < count; i++) {
        const dockZ = z - d / 2 + (i + 0.5) * lane;
        const doorX = x + side * (w / 2 - 0.12);
        box('#4f5658', [doorX, 0.72, dockZ, 0.12, 1.44, Math.min(1.5, lane * 0.58)]);
        for (let slat = 1; slat < 6; slat++) box('#879092', [doorX - side * 0.068, slat * 0.22, dockZ, 0.02, 0.045, Math.min(1.4, lane * 0.53)], 'detail');
        for (const edge of [-1, 1]) box('#e3d4a2', [x, 0.04, dockZ + edge * lane * 0.37, w * 0.7, 0.017, 0.047], 'detail');
        if (!receiving || i % 2 === 0) pallets(x - side * w * 0.14, dockZ, Math.min(1.45, w * 0.3), 1.13, 0.035, true);
      }
    }
  }
  for (const rack of racks) {
    if (!(rack.width > 0 && rack.height > 0)) continue;
    const [x, z] = warehousePoint(rack.x + rack.width / 2, rack.y + rack.height / 2, floor);
    const levels = Math.max(1, Math.min(12, Math.floor(rack.levels)));
    const bays = Math.max(1, Math.ceil(rack.width / 2.8));
    const spacing = rack.width / bays;
    const height = levels * 1.03 + 0.19;
    const front = rack.height * 0.48;
    for (let b = 0; b <= bays; b++) {
      const post = x - rack.width / 2 + b * spacing;
      for (const side of [-1, 1]) {
        box('#323f47', [post, height / 2, z + side * front, 0.105, height, 0.13]);
        box('#e4ab39', [post, 0.18, z + side * front, 0.18, 0.36, 0.20]);
      }
    }
    for (let level = 0; level < levels; level++) {
      const y = 0.24 + level * 1.03;
      for (const side of [-1, 1]) box('#d96120', [x, y, z + side * front, rack.width, 0.13, 0.115]);
      box('#74706a', [x, y + 0.035, z, rack.width, 0.07, rack.height * 0.9]);
      for (let b = 0; b < bays; b++) {
        const bayX = x - rack.width / 2 + (b + 0.5) * spacing;
        if ((b + level) % 6 !== 5) pallets(bayX, z, spacing * 0.72, rack.height * 0.75, y + 0.075, (b + level) % 3 !== 2);
      }
    }
  }

  const dummy = new THREE.Object3D();
  const meshes: THREE.InstancedMesh[] = [];
  for (const batch of batches.values()) {
    const mesh = new THREE.InstancedMesh(unitBox, batch.material, batch.boxes.length);
    batch.boxes.forEach(([x, y, z, w, h, d], i) => {
      dummy.position.set(x, y, z);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.castShadow = batch.castShadow;
    mesh.receiveShadow = batch.receiveShadow;
    mesh.computeBoundingBox();
    meshes.push(mesh);
    group.add(mesh);
  }

  return {
    group,
    bounds: new THREE.Box3().setFromObject(group),
    dispose: () => {
      meshes.forEach((mesh) => mesh.dispose());
      unitBox.dispose();
      batches.forEach((batch) => batch.material.dispose());
    },
  };
}
