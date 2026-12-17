type Tx = (zh: string, en: string) => string;
type Location = {
  dmi_slot?: string; slot: string; sensor?: string; mapped: boolean;
  event_slots?: string[]; ue_slots_30d?: Record<string, number>;
};
export type EdacCounters = { controllers: number; ce: number; ue: number };

export function edacText(mc: EdacCounters | null | undefined, tx: Tx) {
  if (!mc) return tx('无控制器读数', 'No controller readings');
  return `CE ${mc.ce} · UE ${mc.ue} · ${tx(`${mc.controllers} 个控制器`, `${mc.controllers} MCs`)}`;
}

export function dimmSlot(e: Location, tx: Tx) {
  // Legacy dmi_slot was copied from the first event for this serial.
  if (e.event_slots && e.dmi_slot) return e.dmi_slot;
  if (!e.event_slots && e.ue_slots_30d) return tx('在位槽位未核实', 'Snapshot slot unverified');
  const loc = e.event_slots ? e.slot : e.dmi_slot || e.slot;
  if (loc) return tx(`记录槽位 ${loc}`, `Recorded slot ${loc}`);
  return e.sensor ? tx(`传感器 ${e.sensor}`, `Sensor ${e.sensor}`) : tx('未知槽位', 'Unknown slot');
}

export function ueLocations(e: Location) {
  return Object.entries(e.ue_slots_30d || {}).map(([slot, count]) => `${slot} × ${count}`).join(' · ');
}

export function disableText(e: { disabled_30d: number; disabled_state?: 'current' | 'recovered' | 'replaced' | 'unknown' }, tx: Tx) {
  if (!e.disabled_30d) return '';
  if (e.disabled_state === 'current') return tx('当前禁用', 'Disabled');
  const records = tx(`禁用记录 ${e.disabled_30d}`, `${e.disabled_30d} disable records`);
  if (e.disabled_state === 'replaced') return tx(`${records} · 已换下`, `${records} · replaced`);
  if (e.disabled_state === 'recovered') return tx(`${records} · 已在位`, `${records} · present`);
  return records;
}

type LogEvent = { type: string; ip: string; kind: string; sn: string; slot: string; count?: number; time_invalid?: boolean };
type Issue = Location & { sn?: string; ue_30d: number };

// Older snapshots retained the per-day UE locations in the ledger even when
// the issue card showed only the first slot ever seen for the serial.
export function withLegacyUeSlots<T extends { ip: string; dimm_issues?: Issue[] }>(memory: T[], events: LogEvent[] = []): T[] {
  if (!memory.some(m => m.dimm_issues?.some(e => e.ue_30d && !e.event_slots))) return memory;
  const slots = new Map<string, Map<string, number>>();
  for (const e of events) {
    if (e.type !== 'memory' || e.kind !== 'ue' || !e.count || e.time_invalid || !e.sn || !e.slot) continue;
    const key = JSON.stringify([e.ip, e.sn]);
    const counts = slots.get(key) || new Map<string, number>();
    counts.set(e.slot, (counts.get(e.slot) || 0) + e.count);
    slots.set(key, counts);
  }
  return memory.map(m => ({ ...m, dimm_issues: m.dimm_issues?.map(e => {
    if (!e.ue_30d || e.event_slots || !e.sn) return e;
    const counts = slots.get(JSON.stringify([m.ip, e.sn]));
    if (!counts || [...counts.values()].reduce((n, v) => n + v, 0) !== e.ue_30d) return e;
    return { ...e, ue_slots_30d: Object.fromEntries(counts) };
  }) }));
}
