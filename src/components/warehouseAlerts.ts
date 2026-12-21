import type { AlertItem, Asset, InventoryItem, Rack, Warehouse, WarehouseZone } from '../types/platform';
import { assetPoint } from './warehouseMapGeometry';

const activeStatuses = new Set(['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED']);

export const alertSeverity = {
  CRITICAL: { priority: 0, badge: 'bg-red-800 text-white' },
  HIGH: { priority: 1, badge: 'bg-orange-800 text-white' },
  MEDIUM: { priority: 2, badge: 'bg-amber-200 text-amber-950' },
  LOW: { priority: 3, badge: 'bg-blue-800 text-white' },
};

type Point = [number, number, number];

export function mapAlertLocations(
  alerts: AlertItem[],
  floor: Pick<Warehouse, 'width_m' | 'height_m'>,
  zones: WarehouseZone[],
  racks: Rack[],
  assets: Asset[],
  inventory: InventoryItem[],
  devices: { device: { id: string; zone_id: string }; point: Point }[],
) {
  const active = alerts.filter((alert) => activeStatuses.has(alert.status)).sort((a, b) =>
    alertSeverity[a.severity].priority - alertSeverity[b.severity].priority ||
    Date.parse(b.detected_at) - Date.parse(a.detected_at));
  const groups = new Map<string, { point: Point; alerts: AlertItem[] }>();
  for (const alert of active) {
    const type = alert.related_entity_type.toUpperCase();
    const id = alert.related_entity_id;
    const item = type === 'INVENTORY' ? inventory.find((entry) => entry.id === id || entry.epc === id) : undefined;
    const asset = type === 'ASSET' || item
      ? assets.find((entry) => type === 'ASSET' ? entry.id === id || entry.code === id : entry.id === item?.associated_asset_id)
      : undefined;
    const device = type === 'DEVICE' ? devices.find((entry) => entry.device.id === id) : undefined;
    const zoneId = alert.zone_id ?? (type === 'ZONE' ? id : item?.observed_zone_id ?? asset?.current_zone_id ?? device?.device.zone_id);
    const zone = zones.find((entry) => entry.id === zoneId);
    const assetPosition = asset && (!alert.zone_id || asset.current_zone_id === alert.zone_id) ? assetPoint(asset, floor) : null;
    const zonePosition = zone && assetPoint({ est_x: (zone.x_min + zone.x_max) / 2, est_y: (zone.y_min + zone.y_max) / 2 }, floor);
    const levels = zone ? racks.reduce((max, rack) => rack.zone_id === zone.id ? Math.max(max, rack.levels) : max, 0) : 0;
    let point: Point | undefined;
    if (device) point = [device.point[0], device.point[1] + 1, device.point[2]];
    else if (assetPosition) point = [assetPosition[0], 2.1, assetPosition[1]];
    else if (zonePosition) point = [zonePosition[0], Math.max(1.5, Math.min(levels, 12) * 1.03 + 0.5), zonePosition[1]];
    if (!point) continue;

    const key = [point[0], point[2]].map((coordinate) => Math.round(coordinate * 2)).join(':');
    const group = groups.get(key);
    if (group) {
      group.alerts.push(alert);
      group.point[1] = Math.max(group.point[1], point[1]);
    } else {
      groups.set(key, { point, alerts: [alert] });
    }
  }

  return { active, groups: [...groups.values()] };
}
