import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleWithMetric } from './confluenceDetectionService.js';

test('prefixes metric label', () => {
  assert.equal(titleWithMetric('High Utilization Alert', 'cpu'), 'CPU – High Utilization Alert');
  assert.equal(titleWithMetric('X', 'memory'), 'Memory – X');
  assert.equal(titleWithMetric('X', 'disk'), 'Disk – X');
});
test('no double prefix; unknown/missing unchanged', () => {
  assert.equal(titleWithMetric('CPU – X', 'cpu'), 'CPU – X');
  assert.equal(titleWithMetric('X', 'gpu'), 'X');
  assert.equal(titleWithMetric('X', undefined), 'X');
  assert.equal(titleWithMetric(undefined, 'cpu'), undefined);
});
