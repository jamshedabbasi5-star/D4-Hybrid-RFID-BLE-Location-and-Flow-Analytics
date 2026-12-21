import test from 'node:test';
import assert from 'node:assert/strict';
import { assetPoint, devicePoint, recordedRoute, warehousePoint } from '../../src/components/warehouseMapGeometry.ts';

import { mapAlertLocations } from '../../src/components/warehouseAlerts.ts';
import type { AlertItem, WarehouseZone } from '../../src/types/platform.ts';

const hall = { width_m: 48, height_m: 28 };

test('RF devices share the floor coordinates and only use a recorded valid mount height', () => {
  assert.deepEqual(devicePoint({ x: 3, y: 5, z: 6.2 }, hall), [-21, 6.2, -9]);
  assert.deepEqual(devicePoint({ x: 3, y: 5 }, hall), [-21, 0, -9]);
  assert.deepEqual(devicePoint({ x: 3, y: 5, z: -1 }, hall), [-21, 0, -9]);
  assert.equal(devicePoint({ x: 49, y: 5, z: 6.2 }, hall), null);
});

test('warehouse coordinates center the floor and preserve left/right and front/back orientation', () => {
  assert.deepEqual(warehousePoint(0, 0, hall), [-24, -14]);
  assert.deepEqual(warehousePoint(48, 28, hall), [24, 14]);
  assert.deepEqual(warehousePoint(24, 14, hall), [0, 0]);
});

test('the route uses recorded points in time order and breaks at invalid observations', () => {
  const route = recordedRoute([
    { x: 10, y: 14 }, { x: 9, y: 14 }, { x: -1, y: 14 },
    { x: 6, y: 14 }, { x: 6, y: 14 }, { x: 3, y: 14 },
  ], hall);
  assert.deepEqual(route, [[[-21, 0], [-18, 0]], [[-15, 0], [-14, 0]]]);
});

test('asset markers include boundary readings and reject missing, invalid, and out-of-floor coordinates', () => {
  assert.deepEqual(assetPoint({ est_x: 48, est_y: 0 }, hall), [24, -14]);
  for (const point of [{ est_x: null, est_y: 0 }, { est_x: NaN, est_y: 0 }, { est_x: 12, est_y: -1 }, { est_x: 49, est_y: 7 }]) {
    assert.equal(assetPoint(point, hall), null);
  }
});

test('map alerts share a marker by location, lead with highest severity and retain unlocated active alerts', () => {
  const zone: WarehouseZone = {
    id: 'Z01', warehouse_id: 'WH01', code: 'PACK', name: 'Packing', zone_type: 'PACK',
    x_min: 0, x_max: 12, y_min: 0, y_max: 12, max_capacity_carts: 2, is_restricted: 0, color: '#123456',
  };
  const zoneAlert: AlertItem = {
    id: 'queue', category: 'CONGESTION', severity: 'HIGH', related_entity_type: 'ZONE', related_entity_id: 'Z01',
    zone_id: null, location_label: 'Packing', detected_at: '2026-12-14T08:00:00Z', ai_confidence: 0.9,
    status: 'OPEN', evidence: '', recommended_action: '', operator_notes: '', resolved_at: null,
    acknowledged_by: null, is_simulated: 0,
  };
  const result = mapAlertLocations([
    zoneAlert,
    { ...zoneAlert, id: 'offline', severity: 'CRITICAL', related_entity_type: 'DEVICE', related_entity_id: 'gw1', status: 'ACKNOWLEDGED' },
    { ...zoneAlert, id: 'no-point', related_entity_id: 'unknown' },
    { ...zoneAlert, id: 'closed', status: 'RESOLVED' },
  ], hall, [zone], [], [], [], [{ device: { id: 'gw1', zone_id: 'Z01' }, point: [-18, 0, -8] }]);

  assert.deepEqual(result.active.map((alert) => alert.id), ['offline', 'queue', 'no-point']);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(result.groups[0].point, [-18, 1.5, -8]);
  assert.deepEqual(result.groups[0].alerts.map((alert) => alert.id), ['offline', 'queue']);
});
