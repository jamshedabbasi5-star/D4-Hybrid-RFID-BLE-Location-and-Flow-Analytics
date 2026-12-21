import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { makeCartModels, makeWarehouseScene, warehouseFrustum, warehouseOverviewCamera } from '../../src/components/warehouseScene.ts';

test('the default camera fits a 48 × 28 m warehouse in wide and narrow viewports', () => {
  const floor = makeWarehouseScene({ width_m: 48, height_m: 28 }, [], [
    { id: 'rack', zone_id: 'storage', code: 'A1', name: 'Rack A1', x: 12, y: 2, width: 15, height: 2.6, levels: 3 },
  ]);
  try {
    const { camera } = warehouseOverviewCamera(floor.bounds);
    for (const aspect of [0.65, 1.2, 2.1]) {
      const { halfWidth, halfHeight } = warehouseFrustum(camera, floor.bounds, aspect);
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      for (const x of [floor.bounds.min.x, floor.bounds.max.x]) {
        for (const y of [floor.bounds.min.y, floor.bounds.max.y]) {
          for (const z of [floor.bounds.min.z, floor.bounds.max.z]) {
            const point = new Vector3(x, y, z).project(camera);
            assert.ok(Math.abs(point.x) < 0.9 && Math.abs(point.y) < 0.9, 'each corner stays inside the padded view');
          }
        }
      }
      assert.ok(new Vector3(12, 0, 0).project(camera).x > new Vector3(-12, 0, 0).project(camera).x);
    }
  } finally {
    floor.dispose();
  }
});

test('the selected cart gains a location ring and all its visible parts keep the parent asset identity', () => {
  const models = makeCartModels();
  try {
    const regular = models.create(false, true);
    const selected = models.create(true, true);
    selected.userData.id = 'TOTE-04';
    assert.equal(selected.children.length, regular.children.length + 1);
    assert.ok(selected.children.every((part) => part.parent?.userData.id === 'TOTE-04'));
  } finally {
    models.dispose();
  }
});
