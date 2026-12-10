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
