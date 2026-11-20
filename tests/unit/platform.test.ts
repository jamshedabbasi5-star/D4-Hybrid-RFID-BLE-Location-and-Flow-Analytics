import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeDatabase, db } from '../../server/db.ts';
import {
  aoaAdapter,
  bleAdapter,
  ingestBleObservation,
  ingestRfidObservation,
  llrpAdapter,
} from '../../server/collectors/adapters.ts';
import { runSensorFusionForAsset } from '../../server/fusion/fusionEngine.ts';
import {
  forecastCongestion,
  generateSlottingRecommendations,
  predictAssetTrajectories,
  runHoldoutEvaluation,
  setDeterministicFallbackMode,
} from '../../server/ai/mlEngine.ts';
import { deviceSimulator } from '../../server/simulator/deviceSimulator.ts';

initializeDatabase();

test('RFID LLRP adapter normalizes payload and deduplicates rapid reads', () => {
  const ts = new Date().toISOString();
  const payload = llrpAdapter.normalizePayload(
    { reader_id: 'RDR-BAY-A', antenna_id: 'RDR-BAY-A-ANT1', epc: '3034257BF468D48000000001', rssi: -58, observed_at: ts },
    'SIMULATOR',
    true
  );
  const first = ingestRfidObservation(payload);
  const second = ingestRfidObservation(payload);
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
});

test('BLE AoA adapter rejects incomplete CTE measurement', () => {
  assert.throws(() => {
    aoaAdapter.normalizePayload({ anchor_id: 'AOA-NW-01' }, 'HARDWARE', false);
  });
});

test('Sensor fusion never treats missing BLE data as stationary proof', () => {
  // Force stale observation window on ASSET-TOTE-04
  db.prepare("DELETE FROM ble_raw_observations WHERE beacon_id = 'BCN-A004'").run();
  db.prepare("DELETE FROM aoa_measurements WHERE beacon_id = 'BCN-A004'").run();
  db.prepare("UPDATE assets SET last_seen = '2020-01-01T00:00:00.000Z' WHERE id = 'ASSET-TOTE-04'").run();

  const fused = runSensorFusionForAsset('ASSET-TOTE-04');
  assert.ok(fused);
  assert.equal(fused.movement_state, 'SIGNAL_LOST');
  assert.ok(fused.confidence <= 0.55);
  assert.ok(fused.uncertainty_m >= 5.0);
});

test('BLE RSSI Zone Estimation Mode avoids claiming sub-meter coordinates', () => {
  db.prepare("UPDATE warehouses SET positioning_mode = 'BLE_RSSI_ZONE' WHERE id = 'WH-NORTH-01'").run();
  const bleObs = bleAdapter.normalizePayload(
    { gateway_id: 'GW-AISLE-02', beacon_id: 'BCN-A001', rssi: -56, battery_pct: 92, observed_at: new Date().toISOString() },
    'SIMULATOR',
    true
  );
  ingestBleObservation(bleObs);
  const fused = runSensorFusionForAsset('ASSET-CART-01');
  assert.ok(fused);
  assert.equal(fused.positioning_mode, 'BLE_RSSI_ZONE');
  assert.ok(fused.uncertainty_m >= 3.5);
  db.prepare("UPDATE warehouses SET positioning_mode = 'SIMULATED' WHERE id = 'WH-NORTH-01'").run();
});

test('AI trajectory, deterministic fallback, congestion, slotting, and holdout evaluation', () => {
  setDeterministicFallbackMode(false);
  const mlPreds = predictAssetTrajectories();
  assert.ok(mlPreds.length >= 4);
  assert.equal(mlPreds[0].inference_mode, 'ML_MODEL');

  setDeterministicFallbackMode(true);
  const fbPreds = predictAssetTrajectories();
  assert.equal(fbPreds[0].inference_mode, 'DETERMINISTIC_FALLBACK');
  setDeterministicFallbackMode(false);

  const cong = forecastCongestion();
  assert.ok(cong.length >= 5);

  const slotting = generateSlottingRecommendations();
  assert.ok(slotting.length >= 1);
  assert.equal(slotting[0].constraints_satisfied, true);

  const evalRes = runHoldoutEvaluation('qa@aetherflow.io');
  assert.ok(evalRes.runId.startsWith('RUN-'));
  assert.ok(evalRes.mlMetrics.prediction.next_zone_top1_acc >= 0);
});

test('Simulator handles misplaced item and reader outage scenarios', () => {
  const misRes = deviceSimulator.misplaceItem('INV-001', 'Z-BAYB');
  assert.equal(misRes.ok, true);

  const outRes = deviceSimulator.toggleRfidReader('RDR-BAY-A', false);
  assert.equal(outRes.ok, true);

  assert.throws(() => {
    const p = llrpAdapter.normalizePayload(
      { reader_id: 'RDR-BAY-A', antenna_id: 'RDR-BAY-A-ANT1', epc: '3034257BF468D48000000002', rssi: -60, observed_at: new Date().toISOString() },
      'SIMULATOR',
      true
    );
    ingestRfidObservation(p);
  });

  // Restore clean state
  deviceSimulator.reset();
});
