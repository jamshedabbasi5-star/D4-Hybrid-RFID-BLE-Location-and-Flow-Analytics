import { db } from '../db.js';
import type {
  AlertCategory,
  AlertSeverity,
  MovementState,
  PositioningMode,
  SensorFusionResult,
} from '../types.js';

interface ZoneRow {
  id: string;
  code: string;
  name: string;
  zone_type: string;
  x_min: number;
  y_min: number;
  x_max: number;
  y_max: number;
  is_restricted: number;
}

interface GatewayRow {
  id: string;
  zone_id: string;
  x: number;
  y: number;
  status: string;
  packet_loss_rate: number;
}

interface AssetRow {
  id: string;
  code: string;
  name: string;
  warehouse_id: string;
  beacon_id: string | null;
  current_zone_id: string | null;
  est_x: number | null;
  est_y: number | null;
  movement_state: MovementState;
  speed_mps: number;
  heading_deg: number;
  zone_entered_at: string;
  last_seen: string;
  positioning_mode: PositioningMode;
  data_source: 'HARDWARE' | 'SIMULATOR';
}

// Log-distance path-loss RSSI likelihood at distance d (meters)
function rssiLikelihood(observedRssi: number, distM: number, txPowerAt1m = -55, pathLossN = 2.4, sigma = 5.5): number {
  const expectedRssi = txPowerAt1m - 10 * pathLossN * Math.log10(Math.max(1, distM));
  const diff = observedRssi - expectedRssi;
  return Math.exp(-(diff * diff) / (2 * sigma * sigma));
}

export function createAlertIfNew(params: {
  category: AlertCategory;
  severity: AlertSeverity;
  related_entity_type: 'ASSET' | 'INVENTORY' | 'DEVICE' | 'ZONE';
  related_entity_id: string;
  zone_id: string | null;
  location_label: string;
  ai_confidence: number;
  evidence: string;
  recommended_action: string;
  is_simulated: boolean;
}): { created: boolean; alertId: string | null } {
  const existing = db
    .prepare(
      `SELECT id FROM alerts
       WHERE category = ? AND related_entity_id = ? AND status IN ('OPEN', 'ACKNOWLEDGED', 'INVESTIGATING')
       LIMIT 1`
    )
    .get(params.category, params.related_entity_id) as { id: string } | undefined;

  if (existing) {
    return { created: false, alertId: existing.id };
  }

  const alertId = `ALT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT INTO alerts (id, category, severity, related_entity_type, related_entity_id, zone_id, location_label, detected_at, ai_confidence, evidence, recommended_action, status, operator_notes, is_simulated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', '', ?)`
  ).run(
    alertId,
    params.category,
    params.severity,
    params.related_entity_type,
    params.related_entity_id,
    params.zone_id,
    params.location_label,
    new Date().toISOString(),
    Number(params.ai_confidence.toFixed(3)),
    params.evidence,
    params.recommended_action,
    params.is_simulated ? 1 : 0
  );
  return { created: true, alertId };
}

export function runSensorFusionForAsset(
  assetId: string,
  options: { useDeterministicFallback?: boolean } = {}
): SensorFusionResult | null {
  const asset = db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId) as AssetRow | undefined;
  if (!asset) return null;

  const warehouse = db
    .prepare('SELECT positioning_mode, dwell_threshold_sec FROM warehouses WHERE id = ?')
    .get(asset.warehouse_id) as { positioning_mode: PositioningMode; dwell_threshold_sec: number };
  const zones = db.prepare('SELECT * FROM warehouse_zones WHERE warehouse_id = ?').all(asset.warehouse_id) as unknown as ZoneRow[];
  const gateways = db.prepare('SELECT * FROM ble_gateways WHERE warehouse_id = ?').all(asset.warehouse_id) as unknown as GatewayRow[];
  const onlineGateways = gateways.filter((g) => g.status === 'ONLINE');

  const nowMs = Date.now();
  const cutoffIso = new Date(nowMs - 20_000).toISOString();

  const recentBle = asset.beacon_id
    ? (db
        .prepare(
          `SELECT gateway_id, rssi, accel_x, accel_y, accel_z, observed_at, is_simulated
           FROM ble_raw_observations
           WHERE beacon_id = ? AND observed_at >= ?
           ORDER BY observed_at DESC LIMIT 12`
        )
        .all(asset.beacon_id, cutoffIso) as Array<{
        gateway_id: string;
        rssi: number;
        accel_x: number | null;
        accel_y: number | null;
        accel_z: number | null;
        observed_at: string;
        is_simulated: number;
      }>)
    : [];

  const recentAoa =
    asset.beacon_id && (warehouse.positioning_mode === 'BLE_AOA' || warehouse.positioning_mode === 'SIMULATED')
      ? (db
          .prepare(
            `SELECT anchor_id, azimuth_deg, elevation_deg, calc_x, calc_y, confidence, observed_at, is_simulated
             FROM aoa_measurements
             WHERE beacon_id = ? AND observed_at >= ?
             ORDER BY observed_at DESC LIMIT 6`
          )
          .all(asset.beacon_id, cutoffIso) as Array<{
          anchor_id: string;
          azimuth_deg: number;
          elevation_deg: number;
          calc_x: number | null;
          calc_y: number | null;
          confidence: number;
          observed_at: string;
          is_simulated: number;
        }>)
      : [];

  const evidence: string[] = [];
  const isSimulated =
    warehouse.positioning_mode === 'SIMULATED' ||
    asset.data_source === 'SIMULATOR' ||
    recentBle.some((b) => b.is_simulated === 1) ||
    recentAoa.some((a) => a.is_simulated === 1);

  // Sensor reliability components
  const gwAvailability = gateways.length > 0 ? onlineGateways.length / gateways.length : 0;
  const latestBleTs = recentBle[0] ? Date.parse(recentBle[0].observed_at) : Date.parse(asset.last_seen);
  const freshnessSec = Math.max(0, (nowMs - latestBleTs) / 1000);
  const freshnessScore = Math.max(0, Math.min(1, 1 - freshnessSec / 45));

  const rssiValues = recentBle.map((r) => r.rssi);
  const meanRssi = rssiValues.length ? rssiValues.reduce((a, b) => a + b, 0) / rssiValues.length : -75;
  const rssiVar =
    rssiValues.length > 1
      ? rssiValues.reduce((sum, v) => sum + (v - meanRssi) ** 2, 0) / rssiValues.length
      : 16;
  const rssiStability = Math.max(0.2, Math.min(1, 1 - Math.sqrt(rssiVar) / 25));

  const avgPacketLoss =
    onlineGateways.length > 0
      ? onlineGateways.reduce((s, g) => s + g.packet_loss_rate, 0) / onlineGateways.length
      : 1;

  const sensorReliability = Number(
    Math.max(0.1, Math.min(0.99, 0.35 * gwAvailability + 0.35 * freshnessScore + 0.2 * rssiStability + 0.1 * (1 - avgPacketLoss))).toFixed(3)
  );

  // Critical safety rule: NEVER interpret missing BLE data as proof an asset has not moved.
  if (recentBle.length === 0 && recentAoa.length === 0) {
    evidence.push('No recent BLE/AoA telemetry in 20s window; retaining uncertainty and marking SIGNAL_LOST if stale > 30s.');
    const stale = freshnessSec > 30;
    const prevZone = asset.current_zone_id ?? zones[0]?.id ?? 'Z-AISLE';
    const zoneProbs: Record<string, number> = {};
    for (const z of zones) {
      zoneProbs[z.id] = z.id === prevZone ? 0.55 : Number((0.45 / Math.max(1, zones.length - 1)).toFixed(3));
    }
    const reducedConf = Number(Math.max(0.2, 0.55 * freshnessScore).toFixed(3));
    const movementState: MovementState = stale ? 'SIGNAL_LOST' : asset.movement_state;

    if (stale) {
      createAlertIfNew({
        category: 'STALE_OBSERVATIONS',
        severity: 'MEDIUM',
        related_entity_type: 'ASSET',
        related_entity_id: asset.id,
        zone_id: prevZone,
        location_label: prevZone,
        ai_confidence: 0.85,
        evidence: `Beacon ${asset.beacon_id ?? 'unassigned'} has not reported for ${Math.round(freshnessSec)}s. Absence of BLE packets does not imply stationary status.`,
        recommended_action: 'Check beacon battery, gateway RF coverage, or inspect last known zone.',
        is_simulated: isSimulated,
      });
    }

    return {
      asset_id: asset.id,
      zone_id: prevZone,
      zone_probabilities: zoneProbs,
      est_x: warehouse.positioning_mode === 'BLE_RSSI_ZONE' ? null : asset.est_x,
      est_y: warehouse.positioning_mode === 'BLE_RSSI_ZONE' ? null : asset.est_y,
      uncertainty_m: 6.5,
      confidence: reducedConf,
      sensor_reliability: sensorReliability,
      movement_state: movementState,
      positioning_mode: warehouse.positioning_mode,
      evidence,
      model_version: 'v1.2.0',
      inference_mode: options.useDeterministicFallback ? 'DETERMINISTIC_FALLBACK' : 'ML_MODEL',
      is_simulated: isSimulated,
      computed_at: new Date().toISOString(),
    };
  }

  // Bayesian Zone Posterior across all warehouse zones
  const zoneScores: Record<string, number> = {};
  const gwMap = new Map(onlineGateways.map((g) => [g.id, g]));

  for (const z of zones) {
    const cx = (z.x_min + z.x_max) / 2;
    const cy = (z.y_min + z.y_max) / 2;
    // Prior: higher probability for current zone + adjacent zones
    let prior = z.id === asset.current_zone_id ? 1.6 : 0.7;
    if (z.is_restricted && asset.current_zone_id !== z.id) {
      prior *= 0.6;
    }

    let likelihood = 1.0;
    if (!options.useDeterministicFallback && recentBle.length > 0) {
      // Bayesian RSSI likelihood from each observing online gateway
      const latestByGw = new Map<string, number>();
      for (const b of recentBle) {
        if (!latestByGw.has(b.gateway_id)) {
          latestByGw.set(b.gateway_id, b.rssi);
        }
      }
      for (const [gwId, rssi] of latestByGw.entries()) {
        const gw = gwMap.get(gwId);
        if (!gw) continue;
        const dist = Math.hypot(cx - gw.x, cy - gw.y);
        likelihood *= Math.max(0.05, rssiLikelihood(rssi, dist));
      }
    } else if (recentBle[0]) {
      // Deterministic strongest-RSSI gateway rule
      const strongestGw = gwMap.get(recentBle[0].gateway_id);
      if (strongestGw && strongestGw.zone_id === z.id) {
        likelihood *= 2.5;
      }
    }

    // Validated AoA coordinates strongly sharpen zone posterior when in BLE_AOA or SIMULATED mode
    if (recentAoa.length > 0 && recentAoa[0].calc_x !== null && recentAoa[0].calc_y !== null) {
      const ax = recentAoa[0].calc_x;
      const ay = recentAoa[0].calc_y;
      const inside = ax >= z.x_min && ax <= z.x_max && ay >= z.y_min && ay <= z.y_max;
      likelihood *= inside ? 6.0 : 0.12;
    }

    zoneScores[z.id] = prior * likelihood;
  }

  const totalScore = Object.values(zoneScores).reduce((a, b) => a + b, 0) || 1;
  const zoneProbs: Record<string, number> = {};
  let bestZone = zones[0]?.id ?? 'Z-AISLE';
  let bestProb = -1;
  for (const [zId, sc] of Object.entries(zoneScores)) {
    const p = sc / totalScore;
    zoneProbs[zId] = Number(p.toFixed(3));
    if (p > bestProb) {
      bestProb = p;
      bestZone = zId;
    }
  }

  // Coordinate estimation: ONLY expose sub-meter coordinates in BLE_AOA or SIMULATED (with AoA anchors);
  // In BLE_RSSI_ZONE mode, do NOT claim centimeter-level precision — return zone centroid + large uncertainty!
  let estX: number | null = null;
  let estY: number | null = null;
  let uncertaintyM = 4.2;

  const bestZoneRow = zones.find((z) => z.id === bestZone);
  if (
    (warehouse.positioning_mode === 'BLE_AOA' || warehouse.positioning_mode === 'SIMULATED') &&
    recentAoa.length > 0 &&
    recentAoa.some((a) => a.calc_x !== null && a.calc_y !== null)
  ) {
    const validAoa = recentAoa.filter((a) => a.calc_x !== null && a.calc_y !== null);
    let wSum = 0;
    let wx = 0;
    let wy = 0;
    for (const a of validAoa) {
      const w = Math.max(0.1, a.confidence);
      wx += (a.calc_x as number) * w;
      wy += (a.calc_y as number) * w;
      wSum += w;
    }
    estX = Number((wx / wSum).toFixed(2));
    estY = Number((wy / wSum).toFixed(2));
    uncertaintyM = Number((0.45 + (1 - sensorReliability) * 1.1).toFixed(2));
    evidence.push(`AoA CTE fusion from ${validAoa.length} anchor measurements (est. ±${uncertaintyM}m)`);
  } else if (warehouse.positioning_mode === 'BLE_RSSI_ZONE') {
    // Zone-level RSSI estimation only — explicitly no sub-meter coordinate claim
    estX = bestZoneRow ? Number(((bestZoneRow.x_min + bestZoneRow.x_max) / 2).toFixed(2)) : null;
    estY = bestZoneRow ? Number(((bestZoneRow.y_min + bestZoneRow.y_max) / 2).toFixed(2)) : null;
    uncertaintyM = Number((3.8 + (1 - bestProb) * 4.0).toFixed(2));
    evidence.push(`BLE RSSI Zone Estimation Mode: strongest zone ${bestZoneRow?.code ?? bestZone} (zone-level accuracy ±${uncertaintyM}m)`);
  } else if (bestZoneRow) {
    estX = asset.est_x ?? Number(((bestZoneRow.x_min + bestZoneRow.x_max) / 2).toFixed(2));
    estY = asset.est_y ?? Number(((bestZoneRow.y_min + bestZoneRow.y_max) / 2).toFixed(2));
    uncertaintyM = Number((2.2 + (1 - sensorReliability) * 2.5).toFixed(2));
    evidence.push(`RSSI + topology fusion in ${bestZoneRow.code} (${recentBle.length} BLE packets)`);
  }

  // Movement & Dwell state detection
  const zoneChanged = asset.current_zone_id && asset.current_zone_id !== bestZone;
  const nowIso = new Date().toISOString();
  const enteredAt = zoneChanged ? nowIso : asset.zone_entered_at;
  const dwellSeconds = zoneChanged ? 0 : Math.max(0, Math.round((nowMs - Date.parse(enteredAt)) / 1000));

  let movementState: MovementState = asset.speed_mps > 0.2 ? 'MOVING' : 'STATIONARY';
  if (dwellSeconds >= warehouse.dwell_threshold_sec && bestZoneRow?.zone_type === 'AISLE') {
    movementState = 'DWELL_ANOMALY';
    evidence.push(`Abnormal aisle dwell: ${dwellSeconds}s exceeds ${warehouse.dwell_threshold_sec}s threshold`);
    createAlertIfNew({
      category: 'ABNORMAL_DWELL',
      severity: 'HIGH',
      related_entity_type: 'ASSET',
      related_entity_id: asset.id,
      zone_id: bestZone,
      location_label: bestZoneRow?.name ?? bestZone,
      ai_confidence: Math.min(0.96, bestProb * sensorReliability + 0.15),
      evidence: `${asset.code} stationary in ${bestZoneRow?.name ?? bestZone} for ${dwellSeconds}s (threshold ${warehouse.dwell_threshold_sec}s).`,
      recommended_action: 'Dispatch floor lead to verify whether cart is blocked or awaiting tote offload.',
      is_simulated: isSimulated,
    });
  }

  // Record zone transition if changed
  if (zoneChanged && asset.current_zone_id) {
    const prevDwell = Math.max(1, Math.round((nowMs - Date.parse(asset.zone_entered_at)) / 1000));
    db.prepare(
      `INSERT INTO zone_transitions (id, asset_id, from_zone_id, to_zone_id, dwell_before_sec, transition_ts, session_id, is_simulated)
       VALUES (?, ?, ?, ?, ?, ?, 'LIVE-SESSION', ?)`
    ).run(`TR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, asset.id, asset.current_zone_id, bestZone, prevDwell, nowIso, isSimulated ? 1 : 0);
  }

  const confidence = Number(Math.max(0.15, Math.min(0.99, bestProb * (0.55 + 0.45 * sensorReliability))).toFixed(3));
  if (confidence < 0.5) {
    createAlertIfNew({
      category: 'LOW_LOCATION_CONFIDENCE',
      severity: 'LOW',
      related_entity_type: 'ASSET',
      related_entity_id: asset.id,
      zone_id: bestZone,
      location_label: bestZoneRow?.name ?? bestZone,
      ai_confidence: confidence,
      evidence: `Fusion confidence dropped to ${(confidence * 100).toFixed(1)}% (gw availability ${(gwAvailability * 100).toFixed(0)}%, RSSI stability ${rssiStability.toFixed(2)}).`,
      recommended_action: 'Inspect offline BLE gateways or RF interference in adjacent aisle.',
      is_simulated: isSimulated,
    });
  }

  // Persist fused asset state & history
  db.prepare(
    `UPDATE assets
     SET current_zone_id = ?, est_x = COALESCE(?, est_x), est_y = COALESCE(?, est_y),
         position_uncertainty_m = ?, location_confidence = ?, movement_state = ?,
         dwell_seconds = ?, zone_entered_at = ?, sensor_reliability = ?, positioning_mode = ?, last_seen = ?
     WHERE id = ?`
  ).run(
    bestZone,
    estX,
    estY,
    uncertaintyM,
    confidence,
    movementState,
    dwellSeconds,
    enteredAt,
    sensorReliability,
    warehouse.positioning_mode,
    nowIso,
    asset.id
  );

  if (estX !== null && estY !== null) {
    db.prepare(
      `INSERT INTO asset_positions (id, asset_id, zone_id, x, y, uncertainty_m, speed_mps, positioning_mode, is_simulated, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `POS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      asset.id,
      bestZone,
      estX,
      estY,
      uncertaintyM,
      asset.speed_mps,
      warehouse.positioning_mode,
      isSimulated ? 1 : 0,
      nowIso
    );
  }

  const result: SensorFusionResult = {
    asset_id: asset.id,
    zone_id: bestZone,
    zone_probabilities: zoneProbs,
    est_x: estX,
    est_y: estY,
    uncertainty_m: uncertaintyM,
    confidence,
    sensor_reliability: sensorReliability,
    movement_state: movementState,
    positioning_mode: warehouse.positioning_mode,
    evidence,
    model_version: 'v1.2.0',
    inference_mode: options.useDeterministicFallback ? 'DETERMINISTIC_FALLBACK' : 'ML_MODEL',
    is_simulated: isSimulated,
    computed_at: nowIso,
  };

  db.prepare(
    `INSERT INTO sensor_fusion_results (id, asset_id, zone_id, zone_probabilities_json, est_x, est_y, uncertainty_m, confidence, sensor_reliability, movement_state, positioning_mode, evidence_json, model_version, inference_mode, is_simulated, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `FUS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    result.asset_id,
    result.zone_id,
    JSON.stringify(result.zone_probabilities),
    result.est_x,
    result.est_y,
    result.uncertainty_m,
    result.confidence,
    result.sensor_reliability,
    result.movement_state,
    result.positioning_mode,
    JSON.stringify(result.evidence),
    result.model_version,
    result.inference_mode,
    isSimulated ? 1 : 0,
    nowIso
  );

  return result;
}

// B. RFID/BLE Identity Association & C. Cross-Sensor Reconciliation
export function reconcileInventoryAndAssociations(): {
  associationsCreated: number;
  misplacedDetected: number;
} {
  const items = db
    .prepare(
      `SELECT i.*, s.sku_code, s.name as sku_name
       FROM inventory_items i
       JOIN skus s ON s.id = i.sku_id`
    )
    .all() as Array<{
    id: string;
    epc: string;
    sku_id: string;
    sku_code: string;
    sku_name: string;
    expected_bin_id: string;
    expected_zone_id: string;
    observed_bin_id: string | null;
    observed_zone_id: string | null;
    associated_asset_id: string | null;
    status: string;
    last_seen: string;
  }>;

  const assets = db.prepare('SELECT * FROM assets').all() as unknown as AssetRow[];
  let associationsCreated = 0;
  let misplacedDetected = 0;
  const nowIso = new Date().toISOString();

  for (const item of items) {
    // Check cross-sensor discrepancy: item expected in one zone, observed via RFID in another
    if (item.status === 'MISPLACED' && item.observed_zone_id && item.observed_zone_id !== item.expected_zone_id) {
      misplacedDetected++;
      createAlertIfNew({
        category: 'MISPLACED_INVENTORY',
        severity: 'HIGH',
        related_entity_type: 'INVENTORY',
        related_entity_id: item.id,
        zone_id: item.observed_zone_id,
        location_label: `${item.observed_zone_id} (Expected ${item.expected_zone_id})`,
        ai_confidence: 0.92,
        evidence: `EPC ${item.epc} (${item.sku_code}) observed by RFID reader in ${item.observed_zone_id}, but assigned storage bin ${item.expected_bin_id} is in ${item.expected_zone_id}.`,
        recommended_action: `Verify physical carton at ${item.observed_zone_id} and return to bin ${item.expected_bin_id} or update slotting assignment.`,
        is_simulated: true,
      });
    }

    // If item is IN_TRANSIT without a confirmed cart association, find candidate carts in/near same zone
    if (item.status === 'IN_TRANSIT' && !item.associated_asset_id) {
      const candidates = assets
        .map((a) => {
          const sameZone = a.current_zone_id === (item.observed_zone_id ?? item.expected_zone_id);
          const movingBonus = a.movement_state === 'MOVING' ? 0.25 : 0.1;
          const timeDiffSec = Math.abs(Date.now() - Date.parse(a.last_seen)) / 1000;
          const timeScore = Math.max(0, 1 - timeDiffSec / 30);
          const score = Number(((sameZone ? 0.58 : 0.18) + movingBonus + 0.12 * timeScore).toFixed(3));
          return { asset: a, score, sameZone };
        })
        .filter((c) => c.score >= 0.45)
        .sort((a, b) => b.score - a.score);

      if (candidates.length > 0) {
        const top = candidates[0];
        const ambiguous = candidates.length > 1 && candidates[1].score >= top.score - 0.15;
        const status = ambiguous ? 'NEEDS_VERIFICATION' : 'CONFIRMED';

        const existingMap = db
          .prepare('SELECT id FROM identity_mappings WHERE inventory_item_id = ? AND asset_id = ?')
          .get(item.id, top.asset.id) as { id: string } | undefined;

        if (!existingMap) {
          const mapId = `MAP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          db.prepare(
            `INSERT INTO identity_mappings (id, epc, inventory_item_id, asset_id, confidence, status, evidence_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            mapId,
            item.epc,
            item.id,
            top.asset.id,
            top.score,
            status,
            JSON.stringify([
              `RFID shelf departure / transit event on EPC ${item.epc}`,
              `BLE cart ${top.asset.code} in zone ${top.asset.current_zone_id} (${top.asset.movement_state})`,
              ambiguous ? `Multiple candidate carts (${candidates.map((c) => c.asset.code).join(', ')}) — flagged for human review` : 'Single dominant cart trajectory match',
            ]),
            nowIso,
            nowIso
          );
          associationsCreated++;
          if (!ambiguous) {
            db.prepare('UPDATE inventory_items SET associated_asset_id = ? WHERE id = ?').run(top.asset.id, item.id);
          } else {
            createAlertIfNew({
              category: 'IDENTITY_MISMATCH',
              severity: 'MEDIUM',
              related_entity_type: 'INVENTORY',
              related_entity_id: item.id,
              zone_id: item.observed_zone_id ?? item.expected_zone_id,
              location_label: item.observed_zone_id ?? item.expected_zone_id,
              ai_confidence: top.score,
              evidence: `Ambiguous RFID-to-BLE association for EPC ${item.epc}: candidates ${candidates.map((c) => `${c.asset.code} (${(c.score * 100).toFixed(0)}%)`).join(', ')}.`,
              recommended_action: 'Operator verification required in Identity Registry to confirm carrying cart.',
              is_simulated: true,
            });
          }
        }
      }
    }
  }

  return { associationsCreated, misplacedDetected };
}
