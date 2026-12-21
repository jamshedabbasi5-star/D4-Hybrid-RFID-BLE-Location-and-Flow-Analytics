import { deviceLabel } from '../../src/services/deviceLabels.ts';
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
import {
  liveGatewayClient,
  normalizeLiveBleFrame,
  normalizeLiveUhfRecord,
  parseGatewayTimestamp,
  vbattMvToPercent,
} from '../../server/collectors/liveGatewayClient.ts';

initializeDatabase();

test('device labels use the assigned zone and can distinguish units of the same type', () => {
  const zones = [{ id: 'Z-BAYA', name: 'Storage Zone A' }];
  const firstReader = { id: 'RDR-BAY-A', zone_id: 'Z-BAYA', name: 'Impinj Speedway R420' };
  const secondReader = { id: 'RDR-BAY-A-2', zone_id: 'Z-BAYA', name: 'Zebra FX9600' };
  assert.equal(deviceLabel('reader', firstReader, zones), 'UHF RFID reader · Storage Zone A');
  assert.equal(deviceLabel('reader', secondReader, zones, true), 'UHF RFID reader · Storage Zone A (RDR-BAY-A-2)');
  assert.notEqual(deviceLabel('reader', firstReader, zones, true), deviceLabel('reader', secondReader, zones, true));
  assert.equal(deviceLabel('gateway', { id: 'GW-LIVE-123', zone_id: null }, zones), 'Live BLE gateway · GW-LIVE-123');
  assert.equal(deviceLabel('anchor', { id: 'AOA-NW-01', zone_id: 'Z-BAYA' }, zones), 'AoA anchor · Storage Zone A');
});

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
  assert.equal(evalRes.mlMetrics.data_source, 'SYNTHETIC');
  assert.ok(evalRes.mlMetrics.sample_count > 0);
  assert.ok(!evalRes.mlMetrics.holdout_sessions.includes('LIVE-SESSION'));
  assert.equal(evalRes.mlMetrics.positioning.median_distance_error_m, null);
  assert.equal(evalRes.mlMetrics.congestion.lead_time_sec, null);
  const staged = db.prepare('SELECT status FROM ai_model_versions WHERE id = ?').get(evalRes.modelId);
  assert.equal(staged?.status, 'STAGING');
  assert.ok(db.prepare('SELECT 1 FROM warehouse_model_artifacts WHERE model_id = ?').get(evalRes.modelId));
  assert.equal(predictAssetTrajectories()[0].inference_mode, 'ML_MODEL');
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

test('Live gateway normalizers convert UHF positive RSSI and BLE vbatt frames accurately', () => {
  const uhf = normalizeLiveUhfRecord(
    {
      ant: 2,
      count: 3,
      epc: '000000000000000000000977',
      rssi: 87,
      serialno: '100EHH5323020053',
      timestamp: '2026-11-27 13:16:38.768',
    },
    '2026-11-27T18:16:40+00:00'
  );
  assert.equal(uhf.input.rssi, -87);
  assert.equal(uhf.input.reader_id, 'RDR-GW-100EHH5323020053');
  assert.equal(uhf.input.antenna_id, 'RDR-GW-100EHH5323020053-ANT2');
  assert.equal(uhf.input.data_source, 'HARDWARE');
  assert.equal(uhf.preview.observed_at_source, 'device');
  assert.equal(uhf.input.is_simulated, false);
  assert.equal(parseGatewayTimestamp('2026-11-27 13:16:38.768'), '2026-11-27T13:16:38.768Z');

  const receivedAt = '2026-11-27T18:16:43.000Z';
  const missingDeviceTime = normalizeLiveBleFrame('304A2657BF44', { dmac: 'BC572925C80E', time: 'invalid' }, receivedAt);
  assert.equal(missingDeviceTime.preview.observed_at_source, 'fallback');
  assert.equal(missingDeviceTime.preview.observed_at, receivedAt);

  assert.equal(vbattMvToPercent(3019), 100);
  assert.equal(vbattMvToPercent(2500), 50);

  const ble = normalizeLiveBleFrame(
    '304A2657BF44',
    { type: 8, dmac: 'BC572925C80E', vbatt: 2800, temp: 25.25, advCnt: 16345684, rssi: -79, time: '2026-11-27 18:16:42.758' },
    '2026-11-27T18:16:43+00:00'
  );
  assert.equal(ble.input.gateway_id, 'GW-LIVE-304A2657BF44');
  assert.equal(ble.input.beacon_id, 'BC572925C80E');
  assert.equal(ble.input.battery_pct, 80);
  assert.equal(ble.input.temp_c, 25.25);
  assert.equal(ble.input.data_source, 'HARDWARE');
  assert.equal(ble.input.is_simulated, false);
});

test('Live gateway client fetches, ingests as HARDWARE, and dispatches results', async () => {
  const dispatchedEvents: Array<{ event: string; payload: unknown }> = [];
  liveGatewayClient.setBroadcaster((event, payload) => {
    dispatchedEvents.push({ event, payload });
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/uhfrfid/telemetry/latest')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            received_at: '2026-11-27T18:20:00+00:00',
            data: [{ ant: 1, count: 1, customcode: '', epc: '000000000000000000000999', rssi: 72, serialno: '100EHH5323020053', timestamp: '2026-11-27 18:19:59.100' }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          received_at: '2026-11-27T18:20:01+00:00',
          data: {
            msg: 'advData',
            gmac: '304A2657BF44',
            obj: [{ type: 8, dmac: 'BC572925C80E', vbatt: 3000, temp: 24.5, advCnt: 100, rssi: -68, time: '2026-11-27 18:20:00.500' }],
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const syncRes = await liveGatewayClient.syncEndpoints(['uhfrfid_latest', 'ble_latest']);
    assert.equal(syncRes.results.length, 2);
    assert.equal(syncRes.results[0].ok, true);
    assert.equal(syncRes.results[0].recordsIngested, 1);
    assert.equal(syncRes.results[1].ok, true);
    assert.equal(syncRes.results[1].recordsIngested, 1);
    const bleState = syncRes.results[1];
    assert.equal(bleState.lastSuccessfulAt, bleState.dispatchedAt);
    assert.equal(bleState.latestObservedAt, '2026-11-27T18:20:00.500Z');
    assert.equal(bleState.receivedAt, '2026-11-27T18:20:01+00:00');

    globalThis.fetch = async () => new Response(null, { status: 503 });
    const failed = await liveGatewayClient.syncEndpoints(['ble_latest']);
    assert.equal(failed.results[0].ok, false);
    assert.equal(failed.results[0].lastSuccessfulAt, bleState.lastSuccessfulAt);
    assert.equal(failed.results[0].latestObservedAt, bleState.latestObservedAt);

    const hwRfid = db.prepare("SELECT data_source, is_simulated, rssi FROM rfid_raw_observations WHERE epc = '000000000000000000000999'").get() as {
      data_source: string;
      is_simulated: number;
      rssi: number;
    };
    assert.equal(hwRfid.data_source, 'HARDWARE');
    assert.equal(hwRfid.is_simulated, 0);
    assert.equal(hwRfid.rssi, -72);

    const dispatchEvent = dispatchedEvents.find((e) => e.event === 'gateway:dispatch');
    assert.ok(dispatchEvent);
  } finally {
    globalThis.fetch = origFetch;
  }
});
