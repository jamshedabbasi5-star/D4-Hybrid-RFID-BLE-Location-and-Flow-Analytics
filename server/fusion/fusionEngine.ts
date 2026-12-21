import { assessRoute, qualityAlert, validFixes } from './quality.js';
import { createAlertIfNew } from './alerts.js';
export { createAlertIfNew } from './alerts.js';
export { reconcileInventoryAndAssociations } from './transfers.js';
import { db } from '../db.js';
import type {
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

  const isSimulated = asset.data_source === 'SIMULATOR';
  if (!isSimulated && warehouse.positioning_mode === 'SIMULATED') warehouse.positioning_mode = 'BLE_RSSI_ZONE';
  const recentBle = asset.beacon_id
    ? (db
        .prepare(
          `SELECT gateway_id, rssi, accel_x, accel_y, accel_z, observed_at, is_simulated
           FROM ble_raw_observations
           WHERE beacon_id = ? AND observed_at >= ? AND is_simulated = ? AND observed_at <= ?
           ORDER BY observed_at DESC LIMIT 12`
        )
        .all(asset.beacon_id, cutoffIso, Number(isSimulated), new Date(nowMs).toISOString()) as Array<{
        gateway_id: string;
        rssi: number;
        accel_x: number | null;
        accel_y: number | null;
        accel_z: number | null;
        observed_at: string;
        is_simulated: number;
      }>)
    : [];

  const usable = recentBle.filter(row=>onlineGateways.some(g=>g.id===row.gateway_id));
  recentBle.splice(0,recentBle.length,...usable);
  const rawAoa =
    asset.beacon_id && (warehouse.positioning_mode === 'BLE_AOA' || warehouse.positioning_mode === 'SIMULATED')
      ? (db
          .prepare(
            `SELECT anchor_id, azimuth_deg, elevation_deg, calc_x, calc_y, confidence, observed_at, is_simulated
             FROM aoa_measurements
             WHERE beacon_id = ? AND observed_at >= ? AND is_simulated = ? AND observed_at <= ?
             ORDER BY observed_at DESC LIMIT 6`
          )
          .all(asset.beacon_id, cutoffIso, Number(isSimulated), new Date(nowMs).toISOString()) as Array<{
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
  const recentAoa = validFixes(rawAoa,asset.id,asset.warehouse_id,isSimulated);
  const gatewayWeights = new Map<string,number>();
  for (const gw of onlineGateways) {
    const readings = recentBle.filter(row=>row.gateway_id===gw.id);
    if (!readings.length) continue;
    const levels = readings.map(row=>row.rssi);
    const span = Math.max(...levels)-Math.min(...levels);
    const unstable = levels.length>=3 && span>25;
    if (unstable) qualityAlert(gw.id,isSimulated,'RSSI varied by '+span+' dB for '+asset.code+' within 20 seconds.',
      'Inspect gateway placement and interference.');
    const age = nowMs-Date.parse(readings[0].observed_at);
    gatewayWeights.set(gw.id, Math.max(0.05,(1-gw.packet_loss_rate)*(1-age/25000)*(unstable?0.25:1)));
  }
  const gwAvailability = onlineGateways.length / Math.max(1,gateways.length);
  const latestTs = Math.max(Date.parse(recentBle[0]?.observed_at) || 0, Date.parse(recentAoa[0]?.observed_at) || 0) || Date.parse(asset.last_seen);
  const freshnessSec = Math.max(0,(nowMs-latestTs)/1000);
  const freshnessScore = Math.max(0,1-freshnessSec/45);
  const rssiStability = [...gatewayWeights.values()].reduce((sum,n)=>sum+n,0)/Math.max(1,gatewayWeights.size);
  const weight = recentAoa.reduce((s,r)=>s+r.confidence,0);
  const aoaQuality = weight/Math.max(1,recentAoa.length);
  const sensorReliability = Number((0.15*gwAvailability + 0.3*freshnessScore + 0.55*Math.max(aoaQuality,rssiStability)).toFixed(3));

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
      db.prepare("UPDATE assets SET movement_state='SIGNAL_LOST',location_confidence=?,sensor_reliability=0,position_uncertainty_m=6.5 WHERE id=?")
        .run(reducedConf,asset.id);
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
      model_version: 'v1.3.0',
      inference_mode: options.useDeterministicFallback ? 'DETERMINISTIC_FALLBACK' : 'ML_MODEL',
      is_simulated: isSimulated,
      computed_at: new Date().toISOString(),
    };
  }

  // Bayesian Zone Posterior across all warehouse zones
  const zoneScores: Record<string, number> = {};
  const gwMap = new Map(onlineGateways.map((g) => [g.id, g]));

  // Only a verified load can contribute a bounded zone likelihood.
  const corroboration = db.prepare(`SELECT DISTINCT i.observed_zone_id AS zone FROM inventory_items i
    JOIN identity_mappings m ON m.inventory_item_id=i.id AND m.asset_id=i.associated_asset_id
    JOIN transfer_evidence e ON e.mapping_id=m.id
    WHERE i.associated_asset_id=? AND m.status='CONFIRMED' AND e.resolution IS NULL
    AND i.data_source=? AND i.last_seen>m.updated_at AND i.last_seen BETWEEN ? AND ?`)
    .all(asset.id,asset.data_source,new Date(nowMs-6000).toISOString(),new Date(nowMs).toISOString());
  const rfidZone = corroboration.length===1 ? corroboration[0].zone : null;
  if (rfidZone) evidence.push('RFID support from verified load in '+rfidZone);
  if (corroboration.length>1) evidence.push('Conflicting load reads excluded');
  evidence.push(gatewayWeights.size+' active BLE gateways weighted by packet loss, freshness and signal variation');
  const aoaX = recentAoa.reduce((v,r)=>v+r.calc_x!*r.confidence,0)/(weight || 1);
  const aoaY = recentAoa.reduce((v,r)=>v+r.calc_y!*r.confidence,0)/(weight || 1);
  for (const z of zones) {
    const cx = (z.x_min + z.x_max) / 2;
    const cy = (z.y_min + z.y_max) / 2;
    // Prior: higher probability for current zone + adjacent zones
    let prior = z.id === asset.current_zone_id ? 1.6 : 0.7;
    if (z.is_restricted && asset.current_zone_id !== z.id) {
      prior *= 0.6;
    }

    let likelihood = rfidZone === z.id ? 1.8 : 1.0;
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
        likelihood *= Math.max(0.05, rssiLikelihood(rssi, dist)) ** ((gatewayWeights.get(gwId) ?? 0) * (1-0.65*aoaQuality));
      }
    } else if (recentBle[0]) {
      // Deterministic strongest-RSSI gateway rule
      const strongestGw = gwMap.get(recentBle.reduce((a,b)=>a.rssi>b.rssi?a:b).gateway_id);
      if (strongestGw && strongestGw.zone_id === z.id) {
        likelihood *= 2.5;
      }
    }

    // Validated AoA coordinates strongly sharpen zone posterior when in BLE_AOA or SIMULATED mode
    if (recentAoa.length) {
      const inside = aoaX >= z.x_min && aoaX <= z.x_max && aoaY >= z.y_min && aoaY <= z.y_max;
      likelihood *= (inside ? 12 : 0.08) ** aoaQuality;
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
    estX = Number(aoaX.toFixed(2));
    estY = Number(aoaY.toFixed(2));
    uncertaintyM = Number((0.45 + (1 - sensorReliability) * 1.1).toFixed(2));
    evidence.push(`AoA CTE fusion from ${recentAoa.length} anchor measurements (est. ±${uncertaintyM}m)`);
  } else if (warehouse.positioning_mode === 'BLE_RSSI_ZONE') {
    // Zone-level RSSI estimation only — explicitly no sub-meter coordinate claim
    estX = bestZoneRow ? Number(((bestZoneRow.x_min + bestZoneRow.x_max) / 2).toFixed(2)) : null;
    estY = bestZoneRow ? Number(((bestZoneRow.y_min + bestZoneRow.y_max) / 2).toFixed(2)) : null;
    uncertaintyM = Number((3.8 + (1 - bestProb) * 4.0).toFixed(2));
    evidence.push(`BLE RSSI Zone Estimation Mode: strongest zone ${bestZoneRow?.code ?? bestZone} (zone-level accuracy ±${uncertaintyM}m)`);
  } else if (bestZoneRow) {
    estX = Number(((bestZoneRow.x_min + bestZoneRow.x_max) / 2).toFixed(2));
    estY = Number(((bestZoneRow.y_min + bestZoneRow.y_max) / 2).toFixed(2));
    uncertaintyM = Number((4.0 + (1 - sensorReliability) * 2.5).toFixed(2));
    evidence.push(`RSSI + topology fusion in ${bestZoneRow.code} (${recentBle.length} BLE packets)`);
  }

  // Movement & Dwell state detection
  const zoneChanged = asset.current_zone_id && asset.current_zone_id !== bestZone;
  const nowIso = new Date(latestTs).toISOString();
  const enteredAt = zoneChanged || !asset.current_zone_id ? nowIso : asset.zone_entered_at;
  if (!isSimulated && recentAoa.length && estX !== null && estY !== null) {
    const last = db.prepare(`SELECT x,y,recorded_at FROM asset_positions WHERE asset_id=? AND is_simulated=0
      AND uncertainty_m<2 AND recorded_at BETWEEN ? AND ? ORDER BY recorded_at DESC LIMIT 1`)
      .get(asset.id,new Date(latestTs-10000).toISOString(),new Date(latestTs-1000).toISOString());
    if (last) {
      const distance = Math.hypot(estX-Number(last.x),estY-Number(last.y));
      const elapsed = (latestTs-Date.parse(String(last.recorded_at)))/1000;
      asset.speed_mps = distance>uncertaintyM ? Number((distance/elapsed).toFixed(2)) : 0;
      db.prepare('UPDATE assets SET speed_mps=? WHERE id=?').run(asset.speed_mps,asset.id);
    }
  }
  const dwellSeconds = zoneChanged ? 0 : Math.max(0, Math.round((nowMs - Date.parse(enteredAt)) / 1000));

  let movementState: MovementState = asset.speed_mps > 0.2 ? 'MOVING' : 'STATIONARY';
  if (movementState==='STATIONARY' && dwellSeconds >= warehouse.dwell_threshold_sec && bestZoneRow?.zone_type === 'AISLE') {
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
    if (bestProb >= 0.5 && sensorReliability >= 0.45) assessRoute(asset.id,asset.current_zone_id,bestZone,isSimulated,nowIso);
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
    model_version: 'v1.3.0',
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
