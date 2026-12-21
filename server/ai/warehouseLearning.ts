export interface TrainingTransition {
  session_id: string;
  transition_ts: string;
  from_zone_id: string;
  to_zone_id: string;
  dwell_before_sec: number;
}

interface ZoneStats {
  transitions: Record<string, number>;
  count: number;
  dwellSeconds: number;
  overThreshold: number;
}

interface Parameters {
  routePrior: number;
  dwellPrior: number;
}

const BASELINE: Parameters = { routePrior: 0, dwellPrior: 0 };
// Candidate model complexity, evaluated exclusively against validation sessions.
const PRIOR_GRID = [0, 1, 3, 10];
const SPLIT = { validationFraction: 0.2, testFraction: 0.2 };
const CALIBRATION_BINS = 10;

function compare(a: string, b: string) { return a.localeCompare(b); }

export function splitTransitionSessions(input: TrainingTransition[]) {
  const sessions = new Map<string, { id: string; start: number; end: number; rows: TrainingTransition[] }>();
  for (const row of input) {
    const time = Date.parse(row.transition_ts);
    if (!row.session_id || !row.from_zone_id || !row.to_zone_id ||
        !Number.isFinite(time) || !Number.isFinite(row.dwell_before_sec) || row.dwell_before_sec < 0) continue;
    const session = sessions.get(row.session_id) ?? { id: row.session_id, start: time, end: time, rows: [] };
    session.start = Math.min(session.start, time);
    session.end = Math.max(session.end, time);
    session.rows.push(row);
    sessions.set(row.session_id, session);
  }
  const ordered = [...sessions.values()].sort((a, b) => a.start - b.start || compare(a.id, b.id));
  if (ordered.length < 3) return { train: [], validation: [], test: [], excluded: ordered.map((s) => s.id) };
  const testCount = Math.max(1, Math.floor(ordered.length * SPLIT.testFraction));
  const validationCount = Math.max(1, Math.floor(ordered.length * SPLIT.validationFraction));
  const test = ordered.slice(-testCount);
  const validationPool = ordered.slice(0, -testCount);
  const eligible = validationPool.filter((session) => session.end < test[0].start);
  const validation = eligible.slice(-validationCount);
  const train = validation.length ? eligible.slice(0, -validationCount).filter((session) => session.end < validation[0].start) : [];
  const included = new Set([...train, ...validation, ...test].map((s) => s.id));
  return { train, validation, test, excluded: ordered.filter((s) => !included.has(s.id)).map((s) => s.id) };
}

const emptyStats = (): ZoneStats => ({ transitions: Object.create(null), count: 0, dwellSeconds: 0, overThreshold: 0 });

function add(stats: ZoneStats, row: TrainingTransition, threshold: number) {
  stats.transitions[row.to_zone_id] = (stats.transitions[row.to_zone_id] ?? 0) + 1;
  stats.count++;
  stats.dwellSeconds += row.dwell_before_sec;
  stats.overThreshold += Number(row.dwell_before_sec > threshold);
}

function train(rows: TrainingTransition[], threshold: number) {
  const global = emptyStats();
  const zones: Record<string, ZoneStats> = Object.create(null);
  for (const row of rows) {
    add(global, row, threshold);
    add(zones[row.from_zone_id] ??= emptyStats(), row, threshold);
  }
  return { zones, global, destinations: Object.keys(global.transitions).sort(compare) };
}

function predict(stats: ReturnType<typeof train>, zone: string, parameters: Parameters) {
  const local = stats.zones[zone];
  const global = stats.global;
  const count = local?.count ?? 0;
  const routePrior = count ? parameters.routePrior : 1;
  const dwellPrior = count ? parameters.dwellPrior : 1;
  const weight = count + dwellPrior;
  const ranked = stats.destinations.map((id) => ({
    id, probability: ((local?.transitions[id] ?? 0) + routePrior * global.transitions[id] / global.count) / (count + routePrior),
  })).filter(({ probability }) => probability > 0)
    .sort((a, b) => b.probability - a.probability || compare(a.id, b.id));
  return {
    ranked,
    dwell: ((local?.dwellSeconds ?? 0) + dwellPrior * global.dwellSeconds / global.count) / weight,
    overThreshold: ((local?.overThreshold ?? 0) + dwellPrior * global.overThreshold / global.count) / weight,
  };
}

const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;
function percentile(values: number[], fraction: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1];
}

function score(stats: ReturnType<typeof train>, rows: TrainingTransition[], parameters: Parameters, threshold: number) {
  const n = rows.length;
  const labels = [...new Set([...stats.destinations, ...rows.map((r) => r.to_zone_id)])].sort(compare);
  const matrix: Record<string, Record<string, number>> = Object.fromEntries(labels.map((actual) => [
    actual, Object.fromEntries(labels.map((predicted) => [predicted, 0])),
  ]));
  const calibration = Array.from({ length: CALIBRATION_BINS }, () => ({ count: 0, probability: 0, positives: 0 }));
  const latencies: number[] = [];
  let top1 = 0, top2 = 0, dwellError = 0, routeBrier = 0, breachBrier = 0, tp = 0, fp = 0, fn = 0, tn = 0;
  for (const row of rows) {
    const start = performance.now();
    const { ranked, dwell, overThreshold } = predict(stats, row.from_zone_id, parameters);
    latencies.push(performance.now() - start);
    const best = ranked[0].id;
    top1 += Number(best === row.to_zone_id);
    top2 += Number(ranked.slice(0, 2).some((p) => p.id === row.to_zone_id));
    matrix[row.to_zone_id][best]++;
    dwellError += Math.abs(dwell - row.dwell_before_sec);
    routeBrier += ranked.reduce((sum, p) => sum + (p.probability - Number(p.id === row.to_zone_id)) ** 2, 0);
    if (!ranked.some((p) => p.id === row.to_zone_id)) routeBrier++;
    const actual = row.dwell_before_sec > threshold;
    const predicted = overThreshold >= 0.5;
    breachBrier += (overThreshold - Number(actual)) ** 2;
    const bin = calibration[Math.min(CALIBRATION_BINS - 1, Math.floor(overThreshold * CALIBRATION_BINS))];
    bin.count++;
    bin.probability += overThreshold;
    bin.positives += Number(actual);
    if (actual && predicted) tp++;
    else if (predicted) fp++;
    else if (actual) fn++;
    else tn++;
  }
  return {
    sample_count: n,
    prediction: {
      next_zone_top1_acc: ratio(top1, n),
      next_zone_top2_acc: ratio(top2, n),
      next_zone_brier_multiclass: ratio(routeBrier, n),
      next_zone_confusion_matrix: matrix,
      dwell_mae_sec: ratio(dwellError, n),
      eta_mae_sec: null,
    },
    classification: {
      target: 'dwell_threshold_breach', threshold_sec: threshold, probability_cutoff: 0.5,
      tp, fp, fn, tn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
      f1: ratio(2 * tp, 2 * tp + fp + fn), brier: ratio(breachBrier, n),
      calibration_error_ece: ratio(calibration.reduce((sum, bin) => sum + Math.abs(bin.positives - bin.probability), 0), n),
    },
    processing_latency_ms: { scope: 'in_process_prediction', p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99) },
  };
}

export function evaluateSyntheticTransitions(input: TrainingTransition[], dwellThreshold: number) {
  const split = splitTransitionSessions(input);
  if (!split.train.length || !split.validation.length || !split.test.length) return null;
  const orderedRows = (sessions: typeof split.train) => sessions.flatMap((session) =>
    [...session.rows].sort((a, b) => compare(a.transition_ts, b.transition_ts) ||
      compare(a.from_zone_id, b.from_zone_id) || compare(a.to_zone_id, b.to_zone_id) || a.dwell_before_sec - b.dwell_before_sec));
  const trainRows = orderedRows(split.train);
  const validationRows = orderedRows(split.validation);
  const testRows = orderedRows(split.test);
  const trainingStats = train(trainRows, dwellThreshold);
  let chosen: Parameters = BASELINE;
  let routeLoss = Infinity;
  let dwellLoss = Infinity;
  const tuning = PRIOR_GRID.map((prior) => {
    const metrics = score(trainingStats, validationRows, { routePrior: prior, dwellPrior: prior }, dwellThreshold);
    const route = metrics.prediction.next_zone_brier_multiclass!;
    const dwell = metrics.prediction.dwell_mae_sec!;
    if (route < routeLoss) { routeLoss = route; chosen = { ...chosen, routePrior: prior }; }
    if (dwell < dwellLoss) { dwellLoss = dwell; chosen = { ...chosen, dwellPrior: prior }; }
    return { prior, route_brier: route, dwell_mae_sec: dwell };
  });
  const validation = score(trainingStats, validationRows, chosen, dwellThreshold);
  const training = score(trainingStats, trainRows, chosen, dwellThreshold);
  const fitted = train([...trainRows, ...validationRows], dwellThreshold);
  return {
    artifact: { algorithm: 'markov_with_global_prior', parameters: chosen, dwell_threshold_sec: dwellThreshold, stats: fitted },
    testRows,
    split: { train_sessions: split.train.map((s) => s.id), validation_sessions: split.validation.map((s) => s.id),
      holdout_sessions: split.test.map((s) => s.id), excluded_sessions: split.excluded },
    tuning, training, validation,
    test: score(fitted, testRows, chosen, dwellThreshold),
    baseline: score(fitted, testRows, BASELINE, dwellThreshold),
  };
}
