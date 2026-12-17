import assert from 'node:assert/strict';
import test from 'node:test';
import { share, statusSegments } from '../src/statusBar.ts';

test('status bars fill every remaining healthy unit, preserving tiny nonzero alerts', () => {
  const parts = [{ label: 'critical', value: 1, tone: 'danger' }, { label: 'warning', value: 0, tone: 'warning' }];
  assert.deepEqual(statusSegments(parts, 906), [{ value: 1, tone: 'danger' }, { value: 905, tone: 'healthy' }]);
  assert.deepEqual(statusSegments([parts[1]], 906), [{ value: 906, tone: 'healthy' }]);
  assert.deepEqual(statusSegments([], 0), []);
  assert.deepEqual(statusSegments(parts, 1), [{ value: 1, tone: 'danger' }]);
});

test('coverage shows complementary percentages and never counts collected nodes twice', () => {
  const parts = [{ label: 'collected', value: 3, tone: 'healthy' }, { label: 'missing', value: 1, tone: 'warning' }];
  assert.deepEqual(statusSegments(parts, 4), [{ value: 3, tone: 'healthy' }, { value: 1, tone: 'warning' }]);
  assert.deepEqual(parts.map(p => share(p.value, 4)), ['75.0%', '25.0%']);
  assert.equal(share(906, 906), '100.0%');
  assert.equal(share(0, 906), '0.0%');
  assert.equal(share(0, 0), '—');
});
