import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSyntheticTransitions, splitTransitionSessions, type TrainingTransition } from '../../server/ai/warehouseLearning.ts';

function transition(session: string, second: number, to: string, dwell: number): TrainingTransition {
  return {
    session_id: session, transition_ts: new Date(second * 1000).toISOString(),
    from_zone_id: 'Receiving', to_zone_id: to, dwell_before_sec: dwell,
  };
}

test('overlapping sessions never enter the training split', () => {
  const result = splitTransitionSessions([
    transition('training', 1, 'Bay A', 10), transition('overlap', 3, 'Bay A', 10),
    transition('validation', 4, 'Bay A', 10), transition('overlap', 5, 'Bay A', 10),
    transition('test', 6, 'Bay A', 10),
  ]);
  assert.deepEqual(result.train.map((session) => session.id), ['training']);
  assert.deepEqual(result.validation.map((session) => session.id), ['validation']);
  assert.deepEqual(result.test.map((session) => session.id), ['test']);
  assert.deepEqual(result.excluded, ['overlap']);
});

test('holdout outcomes cannot change fitted inputs or tuned parameters', () => {
  const train = [transition('train', 1, 'Bay A', 10), transition('validation', 2, 'Bay A', 10)];
  const first = evaluateSyntheticTransitions([...train, transition('test', 3, 'Bay A', 10)], 15)!;
  const second = evaluateSyntheticTransitions([...train, transition('test', 3, 'Bay B', 40)], 15)!;
  assert.deepEqual(first.artifact, second.artifact);
  assert.equal(first.test.prediction.next_zone_top1_acc, 1);
  assert.equal(second.test.prediction.next_zone_top1_acc, 0);
  assert.equal(second.test.prediction.dwell_mae_sec, 30);
  assert.equal(second.test.prediction.next_zone_brier_multiclass, 2);
  assert.equal(second.test.prediction.next_zone_confusion_matrix['Bay B']['Bay A'], 1);
  assert.equal(second.test.classification.fn, 1);
  assert.equal(second.test.classification.precision, null);
  assert.equal(second.test.classification.calibration_error_ece, 1);
  assert.equal(second.test.prediction.eta_mae_sec, null);
});

test('a single session cannot be presented as a holdout experiment', () => {
  assert.equal(evaluateSyntheticTransitions([transition('only', 1, 'Bay A', 10)], 15), null);
});
