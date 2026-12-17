import type { Fleet, Memory, RtEvent } from './HardwareHealth';
import { withLegacyUeSlots } from './memoryEvidence.ts';

export function hasHistory(m: Memory) {
  return !!(m.history?.hits.length || m.history?.dimm_issues.length);
}

export const memoryRuleLevels: Record<string, Memory['level']> = {
  mem_h2_disabled: 'critical', mem_h3_bad_page: 'critical', mem_h17_edac_ue: 'critical',
  mem_s1_dimm_missing: 'warning', mem_s3_capacity_drop: 'warning', mem_h15_bmc_health: 'warning',
  mem_h18_ce_growth: 'attention', mem_h19_sel_ce_repeat: 'warning',
  mem_h20_ue_growth: 'critical', mem_h21_page_growth: 'critical',
  rt_ue_increase: 'critical', rt_hw_corrupted_up: 'critical', rt_dimm_sensor_alarm: 'warning',
  rt_ce_burst_1h: 'warning', rt_sel_reset: 'attention',
};

type Risk = Pick<Memory, 'level' | 'hits'>;
type Baseline = Risk & Pick<Memory, 'presence' | 'disabled_now' | 'session_delta'> & {
  has_history?: boolean;
  review?: Pick<NonNullable<Memory['review']>, 'hits' | 'interval_delta'>;
};
type Correction = { ip: string; date: string; time: string; new?: number };
type SnapshotTime = Pick<Fleet, 'day' | 'collected_at' | 'generated_at'>;
export type HardwareFleetHead = SnapshotTime & Pick<Fleet, 'rule_version' | 'coverage' | 'summary'> & {
  memory_index?: { ips: string[]; rows: Record<string, Baseline>; corrections?: Correction[] };
};

function grade<T extends Risk>(m: T, additional: string[]): T {
  const hits = [...new Set([...m.hits, ...additional])];
  const level = (['critical', 'warning', 'attention'] as const).find(
    l => m.level === l || hits.some(h => memoryRuleLevels[h] === l)) || 'clear';
  return { ...m, hits, level };
}

// The overview and detail page use the same rules even on archived days.
function legacyRisk(m: Baseline): Risk {
  if (m.review) {
    const d = m.review.interval_delta;
    const extra: string[] = m.review.hits.filter(h => h === 'mem_h15_bmc_health');
    if (m.session_delta?.ce || d?.ce || m.review.hits.includes('edac_ce_growth')) extra.push('mem_h18_ce_growth');
    if (d?.ue && !m.session_delta?.ue) extra.push('mem_h20_ue_growth');
    if (d?.bad_kb && !m.session_delta?.bad_kb) extra.push('mem_h21_page_growth');
    return grade({ hits: m.hits, level: m.level }, extra);
  }
  if (m.has_history) {
    return grade({ hits: m.hits.filter(h => h !== 'mem_h3_bad_page'), level: 'clear' }, []);
  }
  const missing = m.presence?.some(p => p.code === 'mem_s1_dimm_missing' && Number(p.now) < Number(p.max_14d));
  const hits = [];
  if (missing && m.disabled_now) hits.push('mem_h2_disabled');
  if (missing) hits.push('mem_s1_dimm_missing');
  if (m.hits.includes('mem_s3_capacity_drop')) hits.push('mem_s3_capacity_drop');
  return grade({ hits, level: 'clear' }, []);
}

export function splitLegacyMemory(m: Memory): Memory {
  const risk = legacyRisk({ ...m, has_history: !!m.history });
  if (m.review) {
    const { review, ...base } = m;
    const issues = [...(m.dimm_issues || []), ...review.dimm_issues.filter(e => e.disabled_state !== 'current')];
    return { ...base, ...risk, interval_delta: review.interval_delta, dimm_issues: issues };
  }
  if (m.history) {
    const history = m.hw_corrupted_kb ? { ...m.history, hits: [...m.history.hits, 'isolated_pages'] } : m.history;
    return { ...m, ...risk, history };
  }
  const issues = m.dimm_issues || [];
  const { hits } = risk;
  const disabled = hits.includes('mem_h2_disabled') ? m.disabled_now : 0;
  const current = issues.filter(e => disabled && e.disabled_state === 'current');
  const past = m.hits.filter(h => !hits.includes(h) && h !== 'mem_s4_config' && h !== 'mem_h3_bad_page' && h !== 'mem_h2_disabled');
  if (past.includes('mem_h15_bmc_health')) past.splice(past.indexOf('mem_h15_bmc_health'), 1, 'redfish_health_history');
  if (m.hw_corrupted_kb) past.push('isolated_pages');
  if (m.mem_offline) past.push('kernel_page_offline');
  if (m.edac_mc?.ce || m.edac_mc?.ue) past.push('edac_mc_cumulative');
  if (m.disabled_30d && !disabled && !m.disabled_hist) past.push('dimm_disabled_30d');
  return {
    ...m, ...risk,
    disabled_now: disabled, bmc_dimm_sensors: undefined,
    dimm_issues: current, dimm_warnings: 0,
    history: { hits: past, dimm_issues: issues.filter(e => e.bmc_health || e.ue_total || e.ce_total || e.disabled_30d || e.disabled_days?.length || e.time_invalid) },
  };
}

function summarize(fleet: Fleet, memory: Memory[]) {
  const by_level = { critical: 0, warning: 0, attention: 0, clear: 0 };
  const by_rule: Record<string, number> = {};
  for (const m of memory) {
    by_level[m.level]++;
    for (const h of m.hits) by_rule[h] = (by_rule[h] || 0) + 1;
  }
  const summary = { ...fleet.summary.memory, by_level, by_rule };
  return { ...fleet, memory, summary: { ...fleet.summary, memory: summary } };
}

// Pre-v2.4 ledgers group SEL entries by date and slot. Use only newly seen
// events with valid timestamps inside the 24 hours ending at collection.
function correctionCounts(fleet: SnapshotTime, rows: Correction[]) {
  const counts = new Map<string, number>();
  const start = Date.parse(fleet.collected_at || fleet.generated_at);
  for (const e of rows) {
    const age = start - Date.parse(e.date + 'T' + e.time + '+08:00');
    if (e.new && age >= 0 && age < 86400_000) counts.set(e.ip, (counts.get(e.ip) || 0) + e.new);
  }
  return counts;
}

function freshCorrectionCounts(fleet: Fleet) {
  const replaced = new Set((fleet.events || []).filter(e => e.type === 'memory' && e.kind === 'replaced' && e.sn).map(e => e.ip + '/' + e.sn));
  return correctionCounts(fleet, (fleet.events || []).filter(e =>
    e.type === 'memory' && e.kind === 'ce' && e.source === 'sel' && !e.time_invalid && !replaced.has(e.ip + '/' + e.sn)));
}

export function memorySnapshot(fleet: Fleet): Fleet {
  if (fleet.rule_version === 'node-hw-rules-v2.4' || fleet.normalized) return fleet;
  const fresh = freshCorrectionCounts(fleet);
  const nodes = new Map((fleet.nodes || []).map(n => [n.ip, n]));
  const observability = { full: 0, limited: 0, blind: 0 };
  const memory = withLegacyUeSlots<Memory>(fleet.memory, fleet.events).map((row): Memory => {
    let m = splitLegacyMemory(row);
    const count = fresh.get(m.ip) || 0;
    if (count >= 2 && (m.edac_mc?.ce || Object.values(m.edac_entries || {}).some(c => c.ce))) {
      m = grade({ ...m, fresh_sel_ce: count }, ['mem_h19_sel_ce_repeat']);
    }
    if (row.review && row.observability) {
      observability[row.observability.level]++;
      nodes.delete(m.ip);
      return m;
    }
    const n = nodes.get(m.ip);
    nodes.delete(m.ip);
    const read = n?.status === 'ok' || (n?.status.startsWith('partial') &&
      (m.hostname || n.flags?.some(f => f.startsWith('stopped_in:') && f !== 'stopped_in:meta')));
    const level = read ? 'full' : 'limited';
    observability[level]++;
    return { ...m, observability: { codes: [], platform: '', ce_source: '', ceiling: '', ...m.observability, level } };
  });
  for (const n of nodes.values()) observability[n.status === 'missing' ? 'limited' : 'blind']++;
  const result = summarize(fleet, memory);
  result.summary.memory = { ...result.summary.memory, observability,
    history_nodes: memory.filter(hasHistory).length, quality: undefined };
  return { ...result, normalized: true };
}

export function matchesMemoryIssue(m: Memory, level: string, needle: string) {
  if (m.level === 'clear' || (level && m.level !== level)) return false;
  if (!needle) return true;
  const issues = m.dimm_issues || [];
  return [m.ip, m.host, m.hostname, ...issues.flatMap(e => [e.dmi_slot, e.slot, e.sn]), ...(m.bmc_dimm_sensors || [])]
    .some(v => v?.toLowerCase().includes(needle));
}

const liveSignals = new Set(['hw_corrupted_up', 'ue_increase', 'ce_burst_1h', 'dimm_sensor_alarm']);

// MEM-RT uses Shanghai wall time. Only supplement today's latest snapshot.
// SEL resets can distort deltas, so affected counter signals receive attention only.
function recentSignals(fleet: SnapshotTime, events: RtEvent[], now: number): Map<string, { recent: RtEvent[]; signals: string[] }> {
  const day = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  const start = Date.parse(fleet.collected_at || fleet.generated_at);
  if (day !== fleet.day || !Number.isFinite(start)) return new Map();
  const byIP = new Map<string, RtEvent[]>();
  const clears = new Map<string, number[]>();
  for (const e of events) {
    if (!e.time.startsWith(day + ' ')) continue;
    const time = Date.parse(e.time.replace(' ', 'T') + '+08:00');
    if (!(time <= now)) continue;
    if (e.signal === 'sel_cleared') clears.set(e.ip, [...(clears.get(e.ip) || []), time]);
    if (!liveSignals.has(e.signal) || time <= start) continue;
    const rows = byIP.get(e.ip) || [];
    rows.push(e);
    byIP.set(e.ip, rows);
  }
  const updates = new Map<string, { recent: RtEvent[]; signals: string[] }>();
  for (const [ip, recent] of byIP) {
    const signals = recent.map(e => {
      if (e.signal === 'ce_burst_1h' || e.signal === 'ue_increase') {
        const time = Date.parse(e.time.replace(' ', 'T') + '+08:00');
        const windowMs = e.signal === 'ce_burst_1h' ? 3600_000 : 1800_000;
        if (clears.get(ip)?.some(t => t <= time && time - t <= windowMs)) return 'rt_sel_reset';
      }
      return 'rt_' + e.signal;
    });
    updates.set(ip, { recent, signals });
  }
  return updates;
}

export function withRecentSignals(fleet: Fleet, events: RtEvent[], now = Date.now()): Fleet {
  const updates = recentSignals(fleet, events, now);
  if (!updates.size) return fleet;
  return summarize(fleet, fleet.memory.map(m => {
    const update = updates.get(m.ip);
    return update ? grade({ ...m, recent: update.recent }, update.signals) : m;
  }));
}

export function overviewMemory(head: HardwareFleetHead | Fleet, events: RtEvent[], now = Date.now()) {
  // Older servers return the full snapshot for unrecognised summary modes.
  if ('memory' in head) return withRecentSignals(memorySnapshot(head), events, now).summary.memory;
  const index = head.memory_index;
  if (!index) return head.summary.memory;
  const corrections = correctionCounts(head, index.corrections || []);
  const updates = recentSignals(head, events, now);
  const by_level = { critical: 0, warning: 0, attention: 0, clear: 0 };
  for (const ip of index.ips) {
    const row = index.rows[ip];
    const base: Risk = row ? (head.rule_version === 'node-hw-rules-v2.4' ? row : legacyRisk(row)) : { level: 'clear', hits: [] };
    const hits = updates.get(ip)?.signals || [];
    if ((corrections.get(ip) || 0) >= 2) hits.push('mem_h19_sel_ce_repeat');
    by_level[hits.length ? grade(base, hits).level : base.level]++;
  }
  return { ...head.summary.memory, by_level };
}
