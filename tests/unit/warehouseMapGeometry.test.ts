import test from 'node:test';
import assert from 'node:assert/strict';
import { assetPoint, warehousePoint } from '../../src/components/warehouseMapGeometry.ts';

const hall = { width_m: 48, height_m: 28 };

test('warehouse coordinates center the floor and preserve left/right and front/back orientation', () => {
  assert.deepEqual(warehousePoint(0, 0, hall), [-24, -14]);
  assert.deepEqual(warehousePoint(48, 28, hall), [24, 14]);
  assert.deepEqual(warehousePoint(24, 14, hall), [0, 0]);
});

test('asset markers include boundary readings and reject missing, invalid, and out-of-floor coordinates', () => {
  assert.deepEqual(assetPoint({ est_x: 48, est_y: 0 }, hall), [24, -14]);
  for (const point of [{ est_x: null, est_y: 0 }, { est_x: NaN, est_y: 0 }, { est_x: 12, est_y: -1 }, { est_x: 49, est_y: 7 }]) {
    assert.equal(assetPoint(point, hall), null);
  }
});
