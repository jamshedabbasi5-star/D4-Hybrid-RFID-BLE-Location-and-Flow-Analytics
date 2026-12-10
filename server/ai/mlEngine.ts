import crypto from 'node:crypto';
import { evaluateSyntheticTransitions, type TrainingTransition } from './warehouseLearning.js';
import { db } from '../db.js';
import { createAlertIfNew } from '../fusion/fusionEngine.js';

export interface TrajectoryPrediction {
  asset_id: string;
  asset_code: string;
  current_zone_id: string;
  predicted_next_zones: Array<{ zone_id: string; zone_name: string; probability: number; eta_seconds: number }>;
  expected_dwell_sec: number;
  current_dwell_sec: number;
  dwell_anomaly_zscore: number;
  is_abnormal_dwell: boolean;
  route_deviation: boolean;
  inference_mode: 'ML_MODEL' | 'DETERMINISTIC_FALLBACK';
  model_version: string;
}

export interface CongestionForecast {
  zone_id: string;
  zone_name: string;
  horizon_min: number;
  congestion_probability: number;
  current_carts: number;
  predicted_carts: number;
  capacity_carts: number;
  avg_speed_mps: number;
  contributing_assets: string[];
  recommended_action: string;
  inference_mode: 'ML_MODEL' | 'DETERMINISTIC_FALLBACK';
  priority_tier: 'P1_EXTENSION';
}

export interface SlottingRecommendationItem {
  id: string;
  sku_id: string;
  sku_code: string;
  sku_name: string;
  current_bin_id: string;
  current_bin_code: string;
  recommended_bin_id: string;
  recommended_bin_code: string;
  predicted_daily_demand: number;
  travel_distance_delta_m: number;
  reason: string;
  constraints_satisfied: boolean;
  constraint_notes: string;
  status: string;
}

let deterministicFallbackForced = false;

export function setDeterministicFallbackMode(enabled: boolean): void {
  deterministicFallbackForced = enabled;
}

export function isDeterministicFallbackMode(): boolean {
  if (deterministicFallbackForced) return true;
  const activeTraj = db
    .prepare("SELECT status FROM ai_model_versions WHERE id = 'MDL-TRAJ-P0'")
    .get() as { status: string } | undefined;
  return !activeTraj || activeTraj.status !== 'ACTIVE';
}

// Train Order-1 Markov transition counts & dwell statistics on specified training sessions
function buildMarkovModel(excludeSessions: string[] = []) {
  const rows = db
    .prepare('SELECT from_zone_id, to_zone_id, dwell_before_sec, session_id FROM zone_transitions')
    .all() as Array<{ from_zone_id: string; to_zone_id: string; dwell_before_sec: number; session_id: string }>;

  const filtered = rows.filter((r) => !excludeSessions.includes(r.session_id));
  const counts = new Map<string, Map<string, number>>();
  const dwellByZone = new Map<string, number[]>();

  for (const r of filtered) {
    if (!counts.has(r.from_zone_id)) counts.set(r.from_zone_id, new Map());
    const inner = counts.get(r.from_zone_id)!;
    inner.set(r.to_zone_id, (inner.get(r.to_zone_id) ?? 0) + 1);

    if (!dwellByZone.has(r.from_zone_id)) dwellByZone.set(r.from_zone_id, []);
    dwellByZone.get(r.from_zone_id)!.push(r.dwell_before_sec);
  }

  return { counts, dwellByZone, sampleCount: filtered.length };
}

// P0 Function 2: Movement Trajectory & Dwell Prediction
export function predictAssetTrajectories(): TrajectoryPrediction[] {
  const fallback = isDeterministicFallbackMode();
  const { counts, dwellByZone } = buildMarkovModel();
  const zones = db.prepare('SELECT id, name, zone_type FROM warehouse_zones').all() as Array<{
    id: string;
    name: string;
    zone_type: string;
  }>;
  const zoneNameMap = new Map(zones.map((z) => [z.id, z.name]));
  const assets = db
    .prepare('SELECT id, code, current_zone_id, speed_mps, dwell_seconds, data_source FROM assets')
    .all() as Array<{
    id: string;
    code: string;
    current_zone_id: string | null;
    speed_mps: number;
    dwell_seconds: number;
    data_source: string;
  }>;

  const deterministicNext: Record<string, string> = {
    'Z-RCV': 'Z-AISLE',
    'Z-AISLE': 'Z-PACK',
    'Z-BAYA': 'Z-AISLE',
    'Z-BAYB': 'Z-AISLE',
    'Z-PACK': 'Z-DISP',
    'Z-DISP': 'Z-AISLE',
    'Z-HAZ': 'Z-AISLE',
  };

  return assets.map((a) => {
    const curZ = a.current_zone_id ?? 'Z-AISLE';
    const nextMap = counts.get(curZ);
    const predictedNext: Array<{ zone_id: string; zone_name: string; probability: number; eta_seconds: number }> = [];

    if (!fallback && nextMap && nextMap.size > 0) {
      const total = Array.from(nextMap.values()).reduce((s, v) => s + v, 0);
      const sorted = Array.from(nextMap.entries()).sort((x, y) => y[1] - x[1]).slice(0, 3);
      for (const [toZ, cnt] of sorted) {
        const prob = Number((cnt / total).toFixed(3));
        const speed = Math.max(0.4, a.speed_mps || 0.9);
        const eta = Math.round(11 / speed);
        predictedNext.push({
          zone_id: toZ,
          zone_name: zoneNameMap.get(toZ) ?? toZ,
          probability: prob,
          eta_seconds: eta,
        });
      }
    } else {
      const target = deterministicNext[curZ] ?? 'Z-AISLE';
      predictedNext.push({
        zone_id: target,
        zone_name: zoneNameMap.get(target) ?? target,
        probability: 1.0,
        eta_seconds: 15,
      });
    }

    const dwellSamples = dwellByZone.get(curZ) ?? [35, 42, 38];
    const meanDwell = dwellSamples.reduce((s, v) => s + v, 0) / dwellSamples.length;
    const stdDwell = Math.max(
      8,
      Math.sqrt(dwellSamples.reduce((s, v) => s + (v - meanDwell) ** 2, 0) / dwellSamples.length)
    );
    const zScore = Number(((a.dwell_seconds - meanDwell) / stdDwell).toFixed(2));
    const isAbnormalDwell = zScore > 2.0 || (curZ === 'Z-AISLE' && a.dwell_seconds > 60);

    // Check recent transition for unexpected route deviation (e.g. entering restricted zone)
    const routeDeviation = curZ === 'Z-HAZ';
    if (routeDeviation) {
      createAlertIfNew({
        category: 'UNUSUAL_ROUTE',
        severity: 'CRITICAL',
        related_entity_type: 'ASSET',
        related_entity_id: a.id,
        zone_id: curZ,
        location_label: zoneNameMap.get(curZ) ?? curZ,
        ai_confidence: 0.94,
        evidence: `${a.code} entered restricted zone ${zoneNameMap.get(curZ) ?? curZ} outside normal picking sequence.`,
        recommended_action: 'Verify operator authorization for ESD/Hazmat cage entry.',
        is_simulated: a.data_source === 'SIMULATOR',
      });
    }

    return {
      asset_id: a.id,
      asset_code: a.code,
      current_zone_id: curZ,
      predicted_next_zones: predictedNext,
      expected_dwell_sec: Math.round(meanDwell),
      current_dwell_sec: a.dwell_seconds,
      dwell_anomaly_zscore: zScore,
      is_abnormal_dwell: isAbnormalDwell,
      route_deviation: routeDeviation,
      inference_mode: fallback ? 'DETERMINISTIC_FALLBACK' : 'ML_MODEL',
      model_version: 'v1.1.0',
    };
  });
}

// P1 Function 3: Aisle Congestion Forecasting (5-10 min horizon)
export function forecastCongestion(): CongestionForecast[] {
  const fallback = isDeterministicFallbackMode();
  const zones = db
    .prepare('SELECT id, code, name, zone_type, max_capacity_carts FROM warehouse_zones')
    .all() as Array<{ id: string; code: string; name: string; zone_type: string; max_capacity_carts: number }>;
  const assets = db.prepare('SELECT id, code, current_zone_id, speed_mps, dwell_seconds, data_source FROM assets').all() as Array<{
    id: string;
    code: string;
    current_zone_id: string | null;
    speed_mps: number;
    dwell_seconds: number;
    data_source: string;
  }>;
  const trajectories = predictAssetTrajectories();
  const nowIso = new Date().toISOString();

  const forecasts: CongestionForecast[] = [];
  for (const z of zones) {
    const cartsInZone = assets.filter((a) => a.current_zone_id === z.id);
    const incomingProbSum = trajectories
      .filter((t) => t.current_zone_id !== z.id)
      .reduce((sum, t) => sum + (t.predicted_next_zones.find((p) => p.zone_id === z.id)?.probability ?? 0), 0);

    const predictedCarts = Number((cartsInZone.length + incomingProbSum * 0.85).toFixed(2));
    const avgSpeed =
      cartsInZone.length > 0
        ? Number((cartsInZone.reduce((s, c) => s + c.speed_mps, 0) / cartsInZone.length).toFixed(2))
        : 1.0;

    let prob: number;
    if (!fallback) {
      const occupancyRatio = predictedCarts / Math.max(1, z.max_capacity_carts);
      const slowFactor = avgSpeed < 0.35 && cartsInZone.length >= 2 ? 0.28 : 0;
      const logit = 2.6 * (occupancyRatio - 0.85) + slowFactor * 3.0;
      prob = Number((1 / (1 + Math.exp(-logit))).toFixed(3));
    } else {
      prob = cartsInZone.length >= z.max_capacity_carts ? 0.85 : 0.15;
    }

    const contributing = cartsInZone.map((c) => c.code);
    const action =
      prob >= 0.7
        ? `Reroute incoming carts via Bay perimeter; clear stationary cart in ${z.name}.`
        : prob >= 0.45
          ? `Monitor ${z.name} queue buildup; stagger next dispatch wave by 2 min.`
          : 'Flow nominal — no intervention required.';

    if (prob >= 0.72 && (z.zone_type === 'AISLE' || cartsInZone.length >= z.max_capacity_carts)) {
      createAlertIfNew({
        category: cartsInZone.length > z.max_capacity_carts ? 'AISLE_BLOCKAGE' : 'AISLE_CONGESTION',
        severity: prob >= 0.85 ? 'CRITICAL' : 'HIGH',
        related_entity_type: 'ZONE',
        related_entity_id: z.id,
        zone_id: z.id,
        location_label: z.name,
        ai_confidence: prob,
        evidence: `${cartsInZone.length} active carts (${contributing.join(', ')}) in ${z.name} (capacity ${z.max_capacity_carts}); predicted ${predictedCarts} carts within 5-10 min.`,
        recommended_action: action,
        is_simulated: true,
      });
    }

    forecasts.push({
      zone_id: z.id,
      zone_name: z.name,
      horizon_min: 5,
      congestion_probability: prob,
      current_carts: cartsInZone.length,
      predicted_carts: predictedCarts,
      capacity_carts: z.max_capacity_carts,
      avg_speed_mps: avgSpeed,
      contributing_assets: contributing,
      recommended_action: action,
      inference_mode: fallback ? 'DETERMINISTIC_FALLBACK' : 'ML_MODEL',
      priority_tier: 'P1_EXTENSION',
    });

    db.prepare(
      `INSERT INTO congestion_predictions (id, zone_id, horizon_min, congestion_probability, current_carts, predicted_carts, avg_speed_mps, contributing_assets_json, recommended_action, inference_mode, is_simulated, predicted_at)
       VALUES (?, ?, 5, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      `CNG-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      z.id,
      prob,
      cartsInZone.length,
      predictedCarts,
      avgSpeed,
      JSON.stringify(contributing),
      action,
      fallback ? 'DETERMINISTIC_FALLBACK' : 'ML_MODEL',
      nowIso
    );
  }

  return forecasts;
}

// P1 Function 4: Dynamic Inventory Slotting (Demand Forecast + Constrained Optimizer)
export function generateSlottingRecommendations(): SlottingRecommendationItem[] {
  const skus = db.prepare('SELECT * FROM skus').all() as Array<{
    id: string;
    sku_code: string;
    name: string;
    weight_kg: number;
    volume_m3: number;
    hazard_class: string;
    pick_frequency_daily: number;
  }>;

  const bins = db.prepare('SELECT * FROM storage_bins').all() as Array<{
    id: string;
    code: string;
    zone_id: string;
    x: number;
    y: number;
    max_weight_kg: number;
    max_volume_m3: number;
    hazard_allowed: string;
    expected_sku_id: string | null;
  }>;

  // Packing / Dispatch reference anchor at (35, 10)
  const packX = 35;
  const packY = 10;
  const distToPack = (b: { x: number; y: number }) => Math.abs(packX - b.x) + Math.abs(packY - b.y);

  const binBySku = new Map<string, (typeof bins)[0]>();
  for (const b of bins) {
    if (b.expected_sku_id) binBySku.set(b.expected_sku_id, b);
  }

  const recommendations: SlottingRecommendationItem[] = [];
  const sortedSkus = [...skus].sort((a, b) => b.pick_frequency_daily - a.pick_frequency_daily);
  const sortedBins = [...bins].sort((a, b) => distToPack(a) - distToPack(b));

  const usedTargetBins = new Set<string>();
  const nowIso = new Date().toISOString();

  db.prepare("DELETE FROM slotting_recommendations WHERE status = 'PENDING'").run();

  for (const sku of sortedSkus) {
    const curBin = binBySku.get(sku.id);
    if (!curBin) continue;
    const curDist = distToPack(curBin);

    // Predicted demand using exponential smoothing uplift on pick frequency
    const predictedDemand = Number((sku.pick_frequency_daily * 1.08).toFixed(1));

    // Find best feasible closer bin respecting weight, volume, and hazard constraints
    const candidate = sortedBins.find((b) => {
      if (usedTargetBins.has(b.id) || b.id === curBin.id) return false;
      const weightOk = sku.weight_kg * 10 <= b.max_weight_kg;
      const volOk = sku.volume_m3 * 5 <= b.max_volume_m3;
      const hazardOk = b.hazard_allowed === 'ALL' || b.hazard_allowed.split(',').includes(sku.hazard_class);
      return weightOk && volOk && hazardOk && distToPack(b) < curDist - 3.5;
    });

    if (candidate) {
      usedTargetBins.add(candidate.id);
      const newDist = distToPack(candidate);
      const delta = Number((newDist - curDist).toFixed(1)); // negative = distance saved per pick
      const id = `SLOT-${sku.sku_code}-${Date.now().toString().slice(-4)}`;
      const reason = `High pick velocity (${predictedDemand}/day); moving from ${curBin.code} (${curDist.toFixed(1)}m from Packing) to ${candidate.code} (${newDist.toFixed(1)}m) saves ${Math.abs(delta).toFixed(1)}m per pick.`;
      const constraintNotes = `Weight ${(sku.weight_kg * 10).toFixed(1)}/${candidate.max_weight_kg}kg · Vol ${(sku.volume_m3 * 5).toFixed(2)}/${candidate.max_volume_m3}m³ · Hazard ${sku.hazard_class} OK`;

      db.prepare(
        `INSERT INTO slotting_recommendations (id, sku_id, current_bin_id, recommended_bin_id, predicted_daily_demand, travel_distance_delta_m, reason, constraints_satisfied, constraint_notes, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'PENDING', ?)`
      ).run(id, sku.id, curBin.id, candidate.id, predictedDemand, delta, reason, constraintNotes, nowIso);

      recommendations.push({
        id,
        sku_id: sku.id,
        sku_code: sku.sku_code,
        sku_name: sku.name,
        current_bin_id: curBin.id,
        current_bin_code: curBin.code,
        recommended_bin_id: candidate.id,
        recommended_bin_code: candidate.code,
        predicted_daily_demand: predictedDemand,
        travel_distance_delta_m: delta,
        reason,
        constraints_satisfied: true,
        constraint_notes: constraintNotes,
        status: 'PENDING',
      });
    }
  }

  return recommendations;
}

// Fit and score a staged candidate without changing the live inference model.
export function runHoldoutEvaluation(operatorEmail: string, warehouseId?: string) {
  const warehouse = (warehouseId
    ? db.prepare('SELECT id, dwell_threshold_sec FROM warehouses WHERE id = ?').get(warehouseId)
    : db.prepare('SELECT id, dwell_threshold_sec FROM warehouses ORDER BY id LIMIT 1').get()
  ) as { id: string; dwell_threshold_sec: number } | undefined;
  if (!warehouse) throw new EvaluationDataError('Warehouse not found.', 404);
  if (!Number.isFinite(warehouse.dwell_threshold_sec) || warehouse.dwell_threshold_sec <= 0) {
    throw new EvaluationDataError('Set a positive dwell threshold before evaluation.', 422);
  }
  // Continuous sensor-fusion output is an inferred stream without independent
  // session boundaries or truth labels. Use separately recorded synthetic sessions.
  const rows = db.prepare(
    'SELECT t.session_id, t.transition_ts, t.from_zone_id, t.to_zone_id, t.dwell_before_sec ' +
    'FROM zone_transitions t JOIN assets a ON a.id = t.asset_id ' +
    'WHERE a.warehouse_id = ? AND t.is_simulated = 1 AND t.session_id <> ? ORDER BY t.transition_ts, t.id'
  ).all(warehouse.id, 'LIVE-SESSION') as unknown as TrainingTransition[];
  const result = evaluateSyntheticTransitions(rows, warehouse.dwell_threshold_sec);
  if (!result) throw new EvaluationDataError('Evaluation needs at least three non-overlapping synthetic sessions for training, validation and test.', 422);

  const { test, baseline, artifact, split } = result;
  const modelJson = JSON.stringify(artifact);
  const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
  const hash = sha256(modelJson);
  const modelId = 'CANDIDATE-TRAJ-' + sha256(warehouse.id + ':' + hash);
  const runId = 'RUN-' + crypto.randomUUID();
  const now = new Date().toISOString();
  const unavailable = {
    eta: 'Requires timestamped ETA predictions paired with observed arrivals.',
    positioning: 'Requires independent position or zone measurements paired with positioning outputs.',
    congestion: 'Requires time-aligned forecasts and independent occupancy events.',
  };
  const mlMetrics = {
    ...test,
    evaluation_version: 'synthetic-holdout-v1',
    data_source: 'SYNTHETIC',
    model_id: modelId,
    holdout_sessions: split.holdout_sessions,
    training: result.training,
    validation: result.validation,
    tuning: { selected: artifact.parameters, candidates: result.tuning },
    positioning: { median_distance_error_m: null, p90_distance_error_m: null, zone_confusion_matrix: null },
    congestion: { lead_time_sec: null, false_alerts_per_hour: null },
    unavailable,
    live_validation: 'REQUIRES_INDEPENDENT_GROUND_TRUTH',
  };
  const baselineMetrics = {
    ...baseline,
    algorithm: 'Unsmoothed first-order Markov and per-zone mean dwell',
    next_zone_top1_acc: baseline.prediction.next_zone_top1_acc,
    dwell_mae_sec: baseline.prediction.dwell_mae_sec,
    median_distance_error_m: null,
  };

  db.exec('SAVEPOINT warehouse_evaluation');
  try {
    db.prepare(
      'INSERT INTO ai_model_versions (id, model_name, version, priority_tier, algorithm, status, trained_at, dataset_info, metrics_json, artifact_hash) ' +
      "VALUES (?, ?, ?, 'P0', ?, 'STAGING', ?, ?, ?, ?) " +
      'ON CONFLICT(id) DO UPDATE SET metrics_json = excluded.metrics_json'
    ).run(modelId, 'Next zone and dwell candidate', hash.slice(0, 12), artifact.algorithm, now,
      JSON.stringify({ warehouse_id: warehouse.id, source: 'SYNTHETIC', ...split }),
      JSON.stringify(mlMetrics), 'sha256:' + hash);
    db.prepare(
      'INSERT INTO warehouse_model_artifacts (model_id, artifact_json) VALUES (?, ?) ON CONFLICT(model_id) DO NOTHING'
    ).run(modelId, modelJson);
    db.prepare(
      'INSERT INTO test_runs (id, operator_email, warehouse_id, zone_id, hardware_serials, firmware_versions, config_snapshot_json, ' +
      'ground_truth_count, raw_hash, model_version, model_hash, metrics_json, baseline_metrics_json, signoff_status, created_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_QA', ?)"
    ).run(runId, operatorEmail, warehouse.id, null, 'Simulation', 'Not applicable',
      JSON.stringify({ ...split, data_source: 'SYNTHETIC', dwell_threshold_sec: warehouse.dwell_threshold_sec, model_id: modelId }),
      result.testRows.length, 'sha256:' + sha256(JSON.stringify(result.testRows)), hash.slice(0, 12), 'sha256:' + hash,
      JSON.stringify(mlMetrics), JSON.stringify(baselineMetrics), now);
    db.exec('RELEASE warehouse_evaluation');
  } catch (error) {
    db.exec('ROLLBACK TO warehouse_evaluation; RELEASE warehouse_evaluation');
    throw error;
  }
  return { runId, modelId, mlMetrics, baselineMetrics };
}

export class EvaluationDataError extends Error {
  readonly status: 404 | 422;

  constructor(message: string, status: 404 | 422) {
    super(message);
    this.name = 'EvaluationDataError';
    this.status = status;
  }
}
