import test from 'node:test';
import assert from 'node:assert/strict';
import { assetPoint, devicePoint, recordedRoute, warehousePoint } from '../../src/components/warehouseMapGeometry.ts';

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
