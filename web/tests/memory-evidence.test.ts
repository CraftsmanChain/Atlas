import assert from 'node:assert/strict';
import test from 'node:test';
import { dimmSlot, disableText, edacText, ueLocations, withLegacyUeSlots } from '../src/memoryEvidence.ts';

const zh = (s: string) => s;
const en = (_: string, s: string) => s;

test('EDAC zero, no counters and legacy snapshots remain distinct from event history', () => {
  assert.equal(edacText({ controllers: 4, ce: 0, ue: 0 }, zh), 'CE 0 · UE 0 · 4 个控制器');
  assert.equal(edacText(null, zh), '无控制器读数');
  assert.equal(edacText(undefined, en), 'No controller readings');
});

test('a recorded slot does not imply current presence even when a serial was mapped', () => {
  const legacy = { slot: 'CPU2_DIMM_B5', dmi_slot: 'DIMM B5', mapped: true };
  assert.equal(dimmSlot(legacy, zh), '记录槽位 DIMM B5');
  const moved = { ...legacy, event_slots: ['CPU2_DIMM_B5'], dmi_slot: 'DIMM A2', ue_slots_30d: { CPU2_DIMM_B5: 6 } };
  assert.equal(dimmSlot(moved, zh), 'DIMM A2');
  assert.equal(ueLocations(moved), 'CPU2_DIMM_B5 × 6');
  assert.equal(dimmSlot({ ...moved, dmi_slot: '' }, en), 'Recorded slot CPU2_DIMM_B5');
});

test('disable records count entries and distinguish unknown, present, replaced and disabled', () => {
  const row = { disabled_30d: 4 };
  assert.equal(disableText(row, zh), '禁用记录 4');
  assert.equal(disableText({ ...row, disabled_state: 'recovered' }, zh), '禁用记录 4 · 已在位');
  assert.equal(disableText({ ...row, disabled_state: 'replaced' }, zh), '禁用记录 4 · 已换下');
  assert.equal(disableText({ ...row, disabled_state: 'current' }, en), 'Disabled');
});

test('old snapshots recover UE slots only for the same node and serial with matching totals', () => {
  const issue = { slot: 'B5', dmi_slot: 'DIMM B5', mapped: true, sn: 'S1', ue_30d: 6 };
  const memory = [{ ip: 'one', dimm_issues: [issue] }];
  const event = { type: 'memory', ip: 'one', kind: 'ue', sn: 'S1', slot: 'DIMM A2', count: 6 };
  const [node] = withLegacyUeSlots(memory, [event, { ...event, ip: 'two' }, { ...event, sn: 'S2' }, { ...event, time_invalid: true }]);
  assert.equal(ueLocations(node.dimm_issues[0]), 'DIMM A2 × 6');
  assert.equal(dimmSlot(node.dimm_issues[0], zh), '在位槽位未核实');
  assert.equal(ueLocations(withLegacyUeSlots(memory, [{ ...event, count: 3 }])[0].dimm_issues[0]), '');
});
