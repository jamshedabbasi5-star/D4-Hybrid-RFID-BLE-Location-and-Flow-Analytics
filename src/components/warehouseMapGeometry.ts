import type { Asset, Warehouse } from '../types/platform';

export function warehousePoint(x: number, y: number, floor: Pick<Warehouse, 'width_m' | 'height_m'>): [number, number] {
  return [x - floor.width_m / 2, y - floor.height_m / 2];
}

export function assetPoint(asset: Pick<Asset, 'est_x' | 'est_y'>, floor: Pick<Warehouse, 'width_m' | 'height_m'>): [number, number] | null {
  const { est_x: x, est_y: y } = asset;
  if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || x > floor.width_m || y < 0 || y > floor.height_m) return null;
  return warehousePoint(x, y, floor);
}

export function recordedRoute(positions: ReadonlyArray<{ x: number; y: number }>, floor: Pick<Warehouse, 'width_m' | 'height_m'>) {
  const route: Array<Array<[number, number]>> = [];
  let segment: Array<[number, number]> = [];
  for (const position of [...positions].reverse()) {
    const point = assetPoint({ est_x: position.x, est_y: position.y }, floor);
    if (!point) {
      if (segment.length > 1) route.push(segment);
      segment = [];
    } else if (!segment.length || point[0] !== segment.at(-1)![0] || point[1] !== segment.at(-1)![1]) {
      segment.push(point);
    }
  }
  if (segment.length > 1) route.push(segment);
  return route;
}
