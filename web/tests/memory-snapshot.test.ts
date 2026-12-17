import assert from 'node:assert/strict';
import test from 'node:test';
import { hasHistory, matchesMemoryIssue, memorySnapshot, overviewMemory, splitLegacyMemory, withRecentSignals } from '../src/memorySnapshot.ts';
import type { Fleet, Memory } from '../src/HardwareHealth';

const old: Memory = {
  ip: '192.0.2.23', host: 'shared', kind: 'cpu_node', dimms: 12, mem_gb: 384,
  level: 'critical', hits: ['mem_h1_ue', 'mem_h16_disabled_recovered'],
  edac: 0, mce: 0, mem_offline: 0, hw_corrupted_kb: 0, disabled_now: 0, disabled_hist: 1,
  ue_total: 9, ue_30d: 8, disabled_30d: 4,
  dimm_issues: [{ slot: 'A2', sn: 'S1', mapped: true, ue_total: 6, ue_30d: 6,
    ce_total: 0, ce_30d: 0, disabled_30d: 4, disabled_state: 'recovered', first: '2026-11-05', last: '2026-12-06' }],
};

test('an older report moves UE and recovered disables to history even without controller readings', () => {
  const m = splitLegacyMemory(old);
  assert.equal(m.level, 'clear');
  assert.deepEqual(m.hits, []);
  assert.deepEqual(m.dimm_issues, []);
  assert.equal(hasHistory(m), true);
  assert.deepEqual(m.history?.hits, old.hits);
  assert.equal(m.history?.dimm_issues[0].sn, 'S1');
  assert.equal(m.ue_total, 9);
  assert.equal(old.level, 'critical');
});

test('historical logs and unverified disable records cannot create a current fault', () => {
  const m = splitLegacyMemory({ ...old, hits: ['mem_h2_disabled', 'mem_h3_bad_page', 'mem_h4_ce_storm', 'mem_h9_edac'],
    mem_offline: 3, edac: 1, disabled_now: undefined, disabled_hist: undefined });
  assert.equal(m.level, 'clear');
  assert.ok(m.history?.hits.includes('kernel_page_offline'));
  assert.ok(m.history?.hits.includes('dimm_disabled_30d'));
  const missing = splitLegacyMemory({ ...old, disabled_now: 1, presence: [{ code: 'mem_s1_dimm_missing', now: 11, max_14d: 12 }] });
  assert.equal(missing.level, 'critical');
  assert.ok(missing.hits.includes('mem_h2_disabled'));
});

test('static isolated pages are historical, even without a paired sample', () => {
  const source = { memory: [old, { ...old, ip: '192.0.2.24', hw_corrupted_kb: 4 }], summary: { memory: {} } } as Fleet;
  const result = memorySnapshot(source);
  assert.deepEqual(result.summary.memory.by_level, { critical: 0, warning: 0, attention: 0, clear: 2 });
  assert.deepEqual(result.summary.memory.by_rule, {});
  assert.ok(result.memory[1].history?.hits.includes('isolated_pages'));
  assert.equal(result.summary.memory.history_nodes, 2);
  assert.equal(memorySnapshot(result), result);
});

test('v2.2 grades fresh BMC readings separately from history and counts successful SSH reads', () => {
  const history = { hits: old.hits, dimm_issues: old.dimm_issues! };
  const row = { ...old, history, hw_corrupted_kb: 12, hits: ['mem_h3_bad_page', 'mem_h15_bmc_health'],
    dimm_issues: [{ ...old.dimm_issues![0], bmc_health: 'Warning' }],
    observability: { level: 'blind', codes: ['mem_o5_sel_unreadable'], platform: '', ce_source: '', ceiling: '' } };
  const source = { memory: [row, { ...row, ip: 'b', hits: ['mem_s1_dimm_missing'], dimm_issues: [] }],
    nodes: [{ ip: old.ip, status: 'ok' }, { ip: 'b', status: 'partial_timeout', flags: ['stopped_in:selraw'] },
      { ip: 'c', status: 'ssh_unreachable' }], summary: { memory: { history_nodes: 2 } } } as Fleet;
  const { memory, summary } = memorySnapshot(source);
  assert.deepEqual(summary.memory.by_level, { clear: 0, critical: 0, warning: 2, attention: 0 });
  assert.deepEqual(summary.memory.observability, { full: 2, limited: 0, blind: 1 });
  assert.deepEqual(memory[0].observability?.codes, ['mem_o5_sel_unreadable']);
  assert.equal(memory[0].dimm_issues?.[0].bmc_health, 'Warning');
  assert.equal(memory[0].hits[0], "mem_h15_bmc_health");
  assert.deepEqual(memory[0].history?.hits, [...old.hits, 'isolated_pages']);
  assert.equal(summary.memory.by_rule.mem_h15_bmc_health, 1);
});

test('v2.3 legacy signals become alerts and cannot lower a confirmed failure', () => {
  const base: Memory = { ...old, level: 'clear', hits: [], dimm_issues: [],
    review: { hits: ['edac_ce_growth'], dimm_issues: [] }, session_delta: { ce: 1 } };
  assert.equal(splitLegacyMemory(base).level, 'attention');
  const critical = splitLegacyMemory({ ...base, level: 'critical', hits: ['mem_h17_edac_ue'] });
  assert.equal(critical.level, 'critical');
  assert.deepEqual(critical.hits, ['mem_h17_edac_ue', 'mem_h18_ce_growth']);
  assert.equal(splitLegacyMemory({ ...base, review: { hits: ['memory_interval_growth'],
    interval_delta: { bad_kb: 4 }, dimm_issues: [] } }).level, 'critical');
  assert.equal(splitLegacyMemory({ ...base, review: { hits: ['mem_h15_bmc_health'], dimm_issues: [] } }).level, 'warning');
  const snapshot = { rule_version: 'node-hw-rules-v2.4', memory: [critical] } as Fleet;
  assert.equal(memorySnapshot(snapshot), snapshot);
});

const day = '2026-12-15';
const now = Date.parse(day + 'T12:00:00+08:00');
const legacy = {
  day, collected_at: '2026-12-14T17:40:00+00:00',
  summary: { memory: { nodes: 2, history_nodes: 2, by_rule: { mem_h3_bad_page: 1, mem_h15_bmc_health: 1 },
    by_level: { critical: 1, warning: 1, attention: 0, clear: 0 } } },
  memory: [
    { ...old, hits: ['mem_h3_bad_page'], history: { hits: old.hits, dimm_issues: [] }, hw_corrupted_kb: 16 },
    { ...old, ip: '192.0.2.24', hits: ['mem_h15_bmc_health'], history: { hits: [], dimm_issues: [] },
      dimm_issues: [{ ...old.dimm_issues![0], bmc_health: 'Warning' }] },
  ],
} as Fleet;

test('recent repeated SEL CE plus EDAC CE raises a warning, a stale or invalid record does not', () => {
  const row = { ...legacy.memory[0], edac_mc: { controllers: 2, ce: 5, ue: 0 } };
  const event = { type: 'memory', ip: row.ip, kind: 'ce', source: 'sel', date: day, time: '01:30:00', new: 2 };
  const sample = (change = {}) => memorySnapshot({ ...legacy, memory: [row], events: [{ ...event, ...change }] } as Fleet).memory[0];
  assert.equal(sample().level, 'warning');
  assert.equal(sample().fresh_sel_ce, 2);
  for (const change of [{ new: 0 }, { new: 1 }, { time_invalid: true }, { date: '2026-12-14' },
    { time: '15:00:00' }, { source: 'redfish' }]) assert.equal(sample(change).level, 'clear');
});

test('active issues can be found by severity, serial and slot without including static pages', () => {
  const [isolated, bmc] = memorySnapshot(legacy).memory;
  assert.equal(matchesMemoryIssue(isolated, '', ''), false);
  assert.equal(matchesMemoryIssue(bmc, '', 's1'), true);
  assert.equal(matchesMemoryIssue(bmc, 'warning', 'a2'), true);
  assert.equal(matchesMemoryIssue(bmc, 'attention', ''), false);
  assert.equal(matchesMemoryIssue({ ...isolated, level: 'attention' }, 'attention', ''), true);
});

test('live spikes after SEL clear receive attention, independent increases are graded higher', () => {
  const snapshot = memorySnapshot(legacy);
  const signal = { time: day + ' 03:46:24', signal: 'ce_burst_1h', ip: old.ip, before: '0', after: '75' };
  const cleared = { ...signal, signal: 'sel_cleared', time: day + ' 03:11:24' };
  assert.equal(withRecentSignals(snapshot, [cleared, signal], now).memory[0].level, 'attention');
  assert.equal(withRecentSignals(snapshot, [signal], now).memory[0].level, 'warning');
  assert.equal(withRecentSignals(snapshot, [{ ...signal, signal: 'ue_increase' }], now).memory[0].level, 'critical');
});

test('monitoring counts the highest severity once per IP and does not change the stored snapshot', () => {
  const snapshot = memorySnapshot(legacy);
  const signal = { time: day + ' 03:46:24', signal: 'hw_corrupted_up', ip: old.ip, before: '16384', after: '20480' };
  const events = [signal, { ...signal, signal: 'ce_burst_1h' }, { ...signal, signal: 'sel_cleared', time: day + ' 03:11:24' },
    { ...signal, ip: '192.0.2.24', signal: 'dimm_sensor_alarm' }, { ...signal, ip: 'outside' }];
  const result = withRecentSignals(snapshot, events, now);
  assert.deepEqual(result.summary.memory.by_level, { critical: 1, warning: 1, attention: 0, clear: 0 });
  assert.equal(result.memory[0].recent?.length, 2);
  assert.ok(result.memory[0].hits.includes('rt_sel_reset'));
  assert.equal(result.memory[1].dimm_issues?.[0].sn, 'S1');
  assert.equal(result.memory.filter(m => matchesMemoryIssue(m, '', '')).length, 2);
  assert.deepEqual(snapshot.summary.memory.by_level, { critical: 0, warning: 1, attention: 0, clear: 1 });
  assert.equal(result.summary.memory.by_rule.rt_hw_corrupted_up, 1);
  assert.equal(withRecentSignals(snapshot, events, now + 86400_000), snapshot);
  assert.equal(withRecentSignals(snapshot, [{ ...signal, time: day + ' 01:39:59' },
    { ...signal, time: day + ' 12:01:00' }, { ...signal, time: '2026-12-14 23:59:59' },
    { ...signal, signal: 'sel_cleared' }], now), snapshot);
});

test('overview and full snapshot give identical grades before and after monitoring loads', () => {
  const correction = { ip: old.ip, date: day, time: '00:10:00', new: 2 };
  const full = { ...legacy, rule_version: 'node-hw-rules-v2.2',
    memory: [{ ...legacy.memory[0], edac_mc: { controllers: 2, ce: 5, ue: 0 } }, legacy.memory[1]],
    events: [{ ...correction, type: 'memory', source: 'sel', kind: 'ce' }] } as Fleet;
  const head = { day, rule_version: full.rule_version, collected_at: full.collected_at, generated_at: full.generated_at,
    coverage: full.coverage, summary: full.summary, memory_index: { ips: full.memory.map(m => m.ip),
      rows: Object.fromEntries(full.memory.map(m => [m.ip, { level: m.level, hits: m.hits, has_history: true }])),
      corrections: [correction] } };
  const signal = { ip: old.ip, signal: 'hw_corrupted_up', time: day + ' 02:00:00', before: '0', after: '4096' };
  for (const events of [[], [signal, signal, { ...signal, ip: 'outside' }]]) {
    const expected = withRecentSignals(memorySnapshot(full), events, now).summary.memory.by_level;
    assert.deepEqual(overviewMemory(head, events, now).by_level, expected);
    assert.deepEqual(overviewMemory(full, events, now).by_level, expected);
  }
  assert.equal(overviewMemory(head, [], now).by_level.warning, 2);
});

test('overview accounts for quiet nodes, v2.3 growth, and v2.4 paired readings', () => {
  const head = { day, collected_at: legacy.collected_at, generated_at: legacy.generated_at, coverage: legacy.coverage,
    summary: legacy.summary, rule_version: 'node-hw-rules-v2.3', memory_index: { ips: ['a', 'b'], rows: {
      a: { level: 'clear' as const, hits: [], review: { hits: ['memory_interval_growth'], interval_delta: { ce: 1 } } },
    } } };
  const event = { ip: 'b', signal: 'ue_increase', time: day + ' 02:00:00', before: '0', after: '1' };
  assert.deepEqual(overviewMemory(head, [], now).by_level, { critical: 0, warning: 0, attention: 1, clear: 1 });
  assert.deepEqual(overviewMemory(head, [event], now).by_level, { critical: 1, warning: 0, attention: 1, clear: 0 });
  const paired = { ...head, rule_version: 'node-hw-rules-v2.4', memory_index: { ips: ['a', 'b'], rows: {
    a: { level: 'critical' as const, hits: ['mem_h3_bad_page'] },
  } } };
  assert.deepEqual(overviewMemory(paired, [event], now).by_level, { critical: 2, warning: 0, attention: 0, clear: 0 });
  assert.deepEqual(overviewMemory(paired, [event], now + 86400_000).by_level, { critical: 1, warning: 0, attention: 0, clear: 1 });
});
