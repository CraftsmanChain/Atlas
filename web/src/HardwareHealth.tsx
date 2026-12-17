import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, ListOrdered, Loader2, RefreshCw, Search, ServerCrash, ShieldAlert, X } from 'lucide-react';
import { dimmSlot, disableText, edacText, ueLocations, type EdacCounters } from './memoryEvidence';
import { useMemorySignals } from './useMemorySignals';
import { hasHistory, matchesMemoryIssue, memorySnapshot, memoryRuleLevels, withRecentSignals } from './memorySnapshot.ts';
import './HardwareFleet.css';


type Tx = (zh: string, en: string) => string;
type Level = 'critical' | 'warning' | 'attention' | 'clear';
type Disk = {
  ip: string; host: string; kind: string; dev: string; proto: string; model: string; serial: string; fw: string;
  cap_gb: number | null; poh: number | null; temp: number | null; passed: string; wear: number | null; spare: number | null;
  crit: number | null; media: number | null; errlog: number | null; realloc: number | null; unc: number | null; timeout: number | null;
  pending: number | null; offunc: number | null; crc: number | null; written_tb: number | null; delta: Record<string, number>;
  raid?: { slot: string; state: string; media_err: number | null; other_err: number | null; pred_fail: number | null };
  hits: string[]; level: Level; life_days?: number;
};
type CounterDelta = { ce?: number; ue?: number; bad_kb?: number };
export type Memory = {
  edac_entries?: Record<string, { entries: number; ce: number; ue: number }>;
  session_delta?: CounterDelta;
  review?: { hits: string[]; dimm_issues: DimmIssue[]; interval_delta?: CounterDelta }; // v2.3 archive only
  recent?: RtEvent[]; interval_delta?: CounterDelta; fresh_sel_ce?: number;
  hostname?: string; ce_total?: number;
  redfish_at?: string; history?: { hits: string[]; dimm_issues: DimmIssue[]; redfish?: { time?: string; slot?: string; sn?: string; health: string }[] }; disabled_unknown?: number;
  ip: string; host: string; kind: string; dimms: number; mem_gb: number; hw_corrupted_kb: number | null; edac: number; mce: number; mem_offline: number;
  ce_7d?: number; ce_30d?: number; ue_30d?: number; ue_total?: number; ue_last?: string; ce_last?: string; disabled_30d?: number; disabled_now?: number; disabled_hist?: number; limit_30d?: number; locs?: string[];
  edac_mc?: EdacCounters | null; dimm_issues?: DimmIssue[];
  hits: string[]; level: Level;
  // rules v2 (node-hw-rules-v2.1, memory plan v1.2)
  board?: string; observability?: Observability; presence?: { code: string; [k: string]: unknown }[]; dimm_warnings?: number;
  vendor_ue_30d?: number; time_invalid?: number; sel_unparsed?: Record<string, number>; notes?: string[]; quality?: string[]; bmc_dimm_sensors?: string[];
  speed_summary?: { pairs: { rated: string; configured: string; n: number }[]; platform_norm: Record<string, string>; below_rated_n: number; sizes: Record<string, number>; parts?: Record<string, number> };
};
type ObsLevel = 'full' | 'limited' | 'blind';
type Observability = { level: ObsLevel; codes: string[]; platform: string; ce_source: string; ceiling: string; sel_clears_7d?: { time: string; by: string; pre: string; post: string }[] };
type DimmIssue = { event_slots?: string[]; ue_slots_30d?: Record<string, number>; slot: string; sensor?: string; ce_30d: number; ue_30d: number; ue_total: number; ce_total: number; disabled_30d: number; first: string; last: string; mapped: boolean; dmi_slot?: string; sn?: string; part?: string; size?: string; vendor?: string; speed?: string;
  ce_7d?: number; first_ce?: string; ce_24h_max?: number; ce_days_14d?: number; hits?: string[]; replaced?: { date: string; reason: string; new_sn: string; censored: boolean }; suppressed?: string[]; bmc_health?: string; sources?: string;
  cfg_speed?: string; rank?: string; via?: string; time_invalid?: number;
  disabled_state?: 'current' | 'recovered' | 'replaced' | 'unknown'; disabled_days?: { date: string; n: number; slots?: string[] }[] };
type LedgerEvent = { type: 'memory' | 'disk'; ip: string; host: string; date: string; time: string; kind: string; count?: number; new?: number; slot: string; sn: string; part: string; size: string | number; first_seen: string; mapped: boolean; before?: number | string; after?: number | string;
  new_sn?: string; reason?: string; basis?: string; sn_match?: string; source?: string; by?: string; time_invalid?: boolean };
export type RtEvent = { time: string; ip: string; signal: string; before: string; after: string; detail?: string; by?: string };
type NodeRow = { ip: string; host: string; kind: string; status: string; flags: string[]; followup: string[]; node_exporter?: boolean | null; ipmi?: boolean | null };
type LevelCount = Record<Level, number>;
export type Fleet = {
  normalized?: boolean;
  schema: string; rule_version: string; day: string; previous_day: string | null; collected_at: string | null; generated_at: string;
  coverage: { nodes_total: number; collected: number; by_status: Record<string, number>; by_kind: Record<string, Record<string, number>>; flags: Record<string, number>; followup: Record<string, number>; smart_nodes: number; smart_disks: number; collected_without_smart: number; failed_not_in_vm: number | null; excluded?: number; excluded_by_reason?: Record<string, number> };
  summary: { disk: { total: number; by_level: LevelCount; by_rule: Record<string, number>; by_protocol: Record<string, number>; with_delta_baseline: number; models: [string, number][] }; memory: MemSummary };
  disks: Disk[]; memory: Memory[]; nodes: NodeRow[]; events?: LedgerEvent[]; ledger?: { version: string; mem_new?: number; mem_total?: number; disk_new?: number; kern_new?: number }; excluded_nodes?: { ip: string; kind: string; host: string; reason: string }[];
};

type MemSummary = { history_nodes?: number; nodes: number; by_level: LevelCount; by_rule: Record<string, number>; dimms: number;
  observability?: Record<ObsLevel, number>; observability_by_code?: Record<string, number>; ce_visible_nodes?: number; ce_visible_dimms?: number; ce_visible_ratio?: number | null;
  quality?: { comparable?: boolean; dimm_warnings: number; node_warnings: number; new_dimm_warnings: number; new_node_warnings: number; new_dimm_warnings_7d: number; new_node_warnings_7d: number };
  recon?: { compared: number; ok: number; mismatch: number } | null; platform_matrix?: string };

const rank: Record<Level, number> = { critical: 3, warning: 2, attention: 1, clear: 0 };
const statusOrder = ['ok', 'partial_timeout', 'ssh_auth_failed', 'ssh_unreachable', 'incomplete_rc255'];

function ruleText(code: string, tx: Tx, disabledNow?: number): string {
  if (code === 'mem_h2_disabled' && disabledNow === undefined) {
    return tx('30 天内有禁用记录，在位状态未核实', 'Disable records in 30d, presence unverified');
  }
  const map: Record<string, [string, string]> = {
    smart_overall_failed: ['SMART 总体判定失败', 'SMART overall failed'], smart_read_error: ['SMART 读取失败', 'SMART unreadable'],
    nvme_critical_warning: ['NVMe 严重告警位', 'NVMe critical warning'], pending_sectors: ['待映射扇区', 'Pending sectors'],
    offline_uncorrectable: ['离线不可纠正扇区', 'Offline uncorrectable'], reported_uncorrectable: ['上报不可纠正错误', 'Reported uncorrectable'],
    nvme_spare_low: ['NVMe 备用块 ≤10%', 'NVMe spare ≤10%'], media_errors_new: ['介质错误新增', 'New media errors'],
    raid_predictive_failure: ['RAID 预测失败', 'RAID predictive failure'], reallocated_new: ['重映射扇区新增', 'New reallocations'],
    wear_ge_80: ['寿命消耗 ≥80%', 'Wear ≥80%'], media_errors_present: ['存在介质错误（未增长）', 'Media errors present (stable)'],
    scsi_defects: ['SCSI 缺陷/不可纠正', 'SCSI defects'], raid_media_error: ['RAID 介质错误', 'RAID media errors'],
    reallocated_present: ['存在重映射扇区（未增长）', 'Reallocations present (stable)'], wear_ge_50: ['寿命消耗 ≥50%', 'Wear ≥50%'],
    crc_new: ['链路 CRC 新增', 'New link CRC errors'], cmd_timeout_new: ['命令超时新增', 'New command timeouts'],
    nvme_errlog_new: ['NVMe 错误日志新增', 'New NVMe error-log entries'], temperature_ge_60: ['温度 ≥60°C', 'Temperature ≥60°C'],
    sel_ue_30d: ['30 天内不可纠正 ECC', 'Uncorrectable ECC in 30d'], hardware_corrupted: ['内核已隔离损坏内存页', 'Kernel isolated corrupted pages'],
    kernel_page_offline: ['内核内存页下线', 'Kernel page offline'], dimm_disabled_30d: ['30 天内内存条被禁用', 'DIMM disabled in 30d'],
    sel_ce_storm_7d: ['7 天可纠正 ECC ≥100', '≥100 corrected ECC in 7d'], sel_ce_limit_reached: ['可纠正 ECC 记录达上限', 'Corrected-ECC log limit reached'],
    kernel_edac_mce: ['内核 EDAC 内存错误', 'Kernel EDAC memory errors'], sel_ce_30d: ['30 天内可纠正 ECC', 'Corrected ECC in 30d'],
    sel_ue_history: ['历史不可纠正 ECC（>30 天）', 'Uncorrectable ECC >30d ago'], kernel_mce_logged: ['内核 MCE 记录（未解码）', 'Kernel MCE logged (undecoded)'],
    // node-hw-rules-v2.0 (memory plan v1.2)
    redfish_health_history: ['BMC 历史读数，当前状态未核实', 'Past BMC reading, current state unverified'],
    edac_mc_cumulative: ['EDAC 累计记录', 'Cumulative EDAC counters'],
    mem_h1_ue: ['30 天内不可纠正错误（SEL / 厂商日志）', 'Uncorrectable error in 30d (SEL / vendor log)'], mem_h2_disabled: ['内存条当前处于禁用状态', 'DIMM currently disabled'],
    isolated_pages: ['已隔离坏页', 'Isolated pages'],
    mem_h18_ce_growth: ['EDAC 新增 CE', 'EDAC CE increased'],
    mem_h19_sel_ce_repeat: ['SEL 持续出现 CE，EDAC 同时有 CE 记录', 'Recurring SEL CE with EDAC corrections'],
    mem_h20_ue_growth: ['较昨日新增 UE', 'New UE since yesterday'],
    mem_h21_page_growth: ['较昨日新增隔离坏页', 'New page isolation since yesterday'],
    rt_ue_increase: ['监控发现新增 UE', 'New UE detected'],
    rt_hw_corrupted_up: ['监控发现新增隔离坏页', 'New page isolation detected'],
    rt_ce_burst_1h: ['一小时内 CE 增加至少 50 次', 'At least 50 new CE in one hour'],
    rt_sel_reset: ['SEL 清理后 ECC 计数上升', 'ECC count rose after an SEL clear'],
    rt_dimm_sensor_alarm: ['BMC 内存传感器告警', 'BMC DIMM sensor alarm'],
    mem_h17_edac_ue: ['采集期间新增 UE', 'New UE during collection'],
    mem_h3_bad_page: ['采集期间新增隔离坏页', 'Newly isolated pages during collection'], mem_h4_ce_storm: ['CE 风暴（单条 24 小时 ≥50 或 7 天 ≥100）', 'CE storm (one DIMM ≥50/24h or ≥100/7d)'],
    mem_h5_ce_limit: ['CE 记录达上限', 'CE logging limit reached'], mem_h6_ce_persistent: ['CE 持续（14 天内 ≥3 天有 CE）', 'Persistent CE (≥3 days in 14)'],
    mem_h7_channel_multi: ['同通道多条内存有 CE', 'Several DIMMs on one channel with CE'], mem_h8_ce_after_swap: ['换条后新条仍有 CE', 'CE on the replacement DIMM'],
    mem_h9_edac: ['内核 EDAC 内存错误', 'Kernel EDAC memory errors'], mem_h10_ce_rising: ['CE 上升（7 天为前 7 天 2 倍以上）', 'CE rising (7d > 2× previous 7d)'],
    mem_h11_ce: ['30 天内有 CE', 'CE in 30d'], mem_h12_ue_history: ['历史不可纠正错误（>30 天）', 'Uncorrectable error >30d ago'],
    mem_h13_mce_undecoded: ['内核 MCE 记录（未解码）', 'Kernel MCE logged (undecoded)'], mem_h14_platform_ce: ['平台型 CE（同日 ≥8 根、跨两颗 CPU）', 'Platform-wide CE (≥8 DIMMs, both CPUs)'],
    mem_h15_bmc_health: ['BMC 判定内存条异常', 'BMC reports a DIMM unhealthy'], mem_s1_dimm_missing: ['内存条缺失', 'DIMM missing'],
    mem_s3_capacity_drop: ['总容量下降', 'Memory capacity dropped'], mem_h16_disabled_recovered: ['30 天内被禁用过，现已恢复在位', 'Disabled in 30d, back in place now'], mem_s4_config: ['配置异常（混插 / 降速运行）', 'Configuration (mixed / below rated speed)'],
  };
  const v = map[code];
  return v ? tx(v[0], v[1]) : code;
}
function statusText(code: string, tx: Tx): string {
  const map: Record<string, [string, string]> = {
    ok: ['已采集', 'Collected'], partial_timeout: ['部分采集（超时）', 'Partial (timeout)'], ssh_auth_failed: ['SSH 认证失败', 'SSH auth failed'],
    ssh_unreachable: ['SSH 不可达', 'SSH unreachable'], incomplete_rc255: ['连接中断', 'Connection reset'], missing: ['无记录', 'No record'],
  };
  const v = map[code];
  return v ? tx(v[0], v[1]) : code;
}
function followText(code: string, tx: Tx): string {
  const map: Record<string, [string, string]> = {
    collect_failed: ['采集失败', 'Collection failed'], collect_partial: ['部分采集', 'Partial collection'], device_access_hang: ['设备访问卡住（lsblk/lspci/storcli）', 'Device access hang'],
    sel_full: ['SEL 已满', 'SEL full'], sel_unreadable: ['SEL 无法读取', 'SEL unreadable'], smartmontools_missing: ['未安装 smartctl', 'smartctl missing'],
    smartmontools_pkg_broken: ['smartmontools 安装不完整', 'smartmontools half-installed'],
    sel_incomplete: ['SEL 读取不完整', 'SEL listing incomplete'],
  };
  const v = map[code];
  return v ? tx(v[0], v[1]) : code;
}
function obsCodeText(code: string, tx: Tx): string {
  const map: Record<string, [string, string]> = {
    mem_o1_sel_full: ['SEL 已满', 'SEL full'], mem_o2_platform_no_ce: ['SEL 未确认可记录 CE', 'SEL CE support unconfirmed'],
    mem_o3_slot_unresolved: ['槽位无法定位到 SN', 'Slot not resolvable to a serial'], mem_o4_bmc_time_invalid: ['BMC 时间无效（按首次看到计）', 'Invalid BMC time (first-seen used)'],
    mem_o8_inventory_unverified: ['内存条在位状态未核实', 'DIMM presence unverified'],
    mem_o5_sel_unreadable: ['SEL 不可读 / 读取不完整', 'SEL unreadable / incomplete'], mem_o6_sel_cleared: ['近 7 天 SEL 被清', 'SEL cleared in 7d'],
    mem_o7_redfish_unreadable: ['Redfish 读数缺失或过期', 'Redfish missing or stale'],
  };
  const v = map[code];
  return v ? tx(v[0], v[1]) : code;
}
// Short tag only; the reasons go into the tooltip and the row detail (2026-12-01: the long form was cut off).
function ObsTag({ o, tx }: { o?: Observability; tx: Tx }) {
  if (!o) return null;
  const label = { full: tx('SSH 只读正常', 'SSH reads OK'), limited: tx('SSH 未核实', 'SSH unverified'), blind: tx('SSH 不可用', 'SSH unavailable') }[o.level];
  const why = o.codes.length ? tx('数据源提示 ', 'Source notes ') + o.codes.map(c => obsCodeText(c, tx)).join('、') : '';
  return <small className={`hf-obs hf-obs-${o.level}`} title={[o.platform, why].filter(Boolean).join(' · ')}>{label}</small>;
}
const ceSourceText = (s: string, tx: Tx) => ({ sel_inband: tx('带内 SEL 逐条记录 CE', 'in-band SEL logs every CE'), none: tx('SEL 不记录 CE', 'SEL does not log CE'), unproven: tx('未见正例，未证实', 'unproven (no positive example)'), unlisted: tx('未登记平台', 'platform not in matrix') }[s] || s);
const mtsNum = (s?: string) => { const m = (s || '').match(/(\d+)\s*(MT\/s|MHz)/); return m ? Number(m[1]) : null; };
const gbShort = (s?: string) => (s || '').replace(/\s*GB$/i, 'G').replace(/\s*TB$/i, 'T');
const vendorShort = (s?: string) => (s || '').replace(/\b(Technology|Electronics|Co\.?,?\s*Ltd\.?|Inc\.?|Corporation)\b/gi, '').replace(/\s+/g, ' ').trim();
const mmdd = (d?: string) => (d && /^\d{4}-\d\d-\d\d/.test(d) ? d.slice(5, 10) : d || '');
function snShort(sn?: string) { if (!sn) return '—'; return sn.length <= 14 ? sn : `${sn.slice(0, 6)}…${sn.slice(-5)}`; }
function selClearSummary(clears: { time: string; by: string }[], tx: Tx) {
  if (!clears.length) return '';
  const ext = clears.filter(c => c.by !== 'atlas').length;
  const last = [...clears].sort((a, b) => a.time.localeCompare(b.time)).pop()!;
  const parts = [ext ? tx(`外部 ${ext}`, `external ${ext}`) : '', clears.length - ext ? tx(`Atlas 轮转 ${clears.length - ext}`, `Atlas ${clears.length - ext}`) : ''].filter(Boolean).join(' · ');
  return tx(`7 天被清 ${clears.length} 次（${parts}），最近 ${mmdd(last.time)} ${last.time.slice(11, 16)}`, `cleared ${clears.length}× in 7d (${parts}), last ${last.time.slice(5, 16)}`);
}
const s4ReasonText = (r: string, tx: Tx) => ({ mixed_size: tx('容量混插', 'mixed capacity'), mixed_rated: tx('标称速率混插', 'mixed rated speed'), configured_uneven: tx('运行速率不一致', 'uneven configured speed'), below_platform_norm: tx('运行速率低于同平台常见值', 'configured below platform norm'), unsupported_population: tx('插法不受支持（Lenovo）', 'unsupported population (Lenovo)') }[r] || r);
type SpeedPair = { rated: string; configured: string; n: number };
function SpeedCompare({ m, tx, compact }: { m: Memory; tx: Tx; compact?: boolean }) {
  const s4 = (m.presence || []).find(p => p.code === 'mem_s4_config') as (Record<string, unknown> & { code: string }) | undefined;
  const ss = m.speed_summary;
  const pairs = ((s4?.pairs as SpeedPair[] | undefined) || ss?.pairs || []).filter(p => p.rated || p.configured);
  if (!pairs.length) return null;
  const norm = (s4?.platform_norm as Record<string, string> | undefined) || ss?.platform_norm || {};
  const sizes = (s4?.sizes as Record<string, number> | undefined) || ss?.sizes || {};
  const reasons = (s4?.reasons as string[] | undefined) || [];
  return <div className={`hf-speed${s4 ? ' warn' : ''}${compact ? ' compact' : ''}`}>
    {s4 && <div className="hf-speed-head"><b>{tx('混插 / 降速', 'Mixed / down-clocked')}</b><span>{reasons.length ? reasons.map(r => s4ReasonText(r, tx)).join('、') : (s4.below_rated_n ? tx('运行低于标称', 'below rated') : '')}</span></div>}
    <table><thead><tr><th>{compact ? tx('标称 Speed', 'Speed') : tx('标称速率 Speed', 'Rated (Speed)')}</th><th>{compact ? tx('运行 Configured', 'Configured') : tx('运行速率 Configured Memory Speed', 'Configured Memory Speed')}</th><th className="num">{tx('条数', 'DIMMs')}</th><th>{tx('同平台常见', 'Platform norm')}</th></tr></thead>
      <tbody>{pairs.map(p => { const slow = (mtsNum(p.configured) || 0) < (mtsNum(p.rated) || 0); const n = norm[p.rated]; const belowNorm = n && (mtsNum(p.configured) || 0) < (mtsNum(n) || 0);
        return <tr key={`${p.rated}-${p.configured}`}><td>{p.rated || '—'}</td><td className={belowNorm ? 'bad' : slow ? 'muted-warn' : ''}>{p.configured || '—'}{slow && <small>{tx(`−${(mtsNum(p.rated) || 0) - (mtsNum(p.configured) || 0)}`, `−${(mtsNum(p.rated) || 0) - (mtsNum(p.configured) || 0)}`)}</small>}</td><td className="num">{p.n}</td><td className={belowNorm ? 'bad' : ''}>{n || '—'}</td></tr>; })}</tbody></table>
    {Object.keys(sizes).length > 1 && <p>{tx('容量：', 'Sizes: ')}{Object.entries(sizes).map(([k, v]) => `${k} × ${v}`).join('，')}</p>}
    {!s4 && !compact && pairs.some(p => (mtsNum(p.configured) || 0) < (mtsNum(p.rated) || 0)) && <p className="muted">{tx('全节点统一降到同平台常见速率，属 CPU / 每通道条数限速，不判异常。', 'Uniformly at the platform norm: CPU / DIMMs-per-channel cap, not flagged.')}</p>}
  </div>;
}
function LevelTag({ level, tx }: { level: Level; tx: Tx }) {
  const label = { critical: tx('严重', 'Critical'), warning: tx('警告', 'Warning'), attention: tx('关注', 'Attention'), clear: tx('未命中', 'Clear') }[level];
  return <span className={`hf-level hf-${level}`}><i />{label}</span>;
}
const fmt = (v: number | null | undefined, unit = '') => (v === null || v === undefined ? '—' : `${v}${unit}`);
function lifeText(days: number | undefined, tx: Tx) {
  if (days === undefined) return '—';
  if (days > 3650) return tx('>10 年', '>10 y');
  if (days > 365) return tx(`${(days / 365).toFixed(1)} 年`, `${(days / 365).toFixed(1)} y`);
  return tx(`${days} 天`, `${days} d`);
}
function delta(d: Disk) {
  const parts = Object.entries(d.delta).filter(([k, v]) => k !== 'wear' && v !== 0).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`);
  return parts.length ? parts.join(' · ') : '';
}

function Pager({ total, page, size, setPage }: { total: number; page: number; size: number; setPage: (n: number) => void }) {
  const last = Math.max(0, Math.ceil(total / size) - 1);
  return <div className="hf-pager"><span>{total ? page * size + 1 : 0}–{Math.min(total, (page + 1) * size)} / {total}</span><button className="icon-btn" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="previous"><ChevronLeft size={15} /></button><button className="icon-btn" disabled={page >= last} onClick={() => setPage(page + 1)} aria-label="next"><ChevronRight size={15} /></button></div>;
}

// Drill-down from a statistic: a label plus a row predicate. Memory drills
// test memory rows, disk drills test disk rows.
type Drill = { label: string; inventory?: boolean; ssh?: ObsLevel; mem?: (m: Memory) => boolean; disk?: (d: Disk) => boolean };
const byIP = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const uniqueIPs = (ips: string[]) => [...new Set(ips)].sort(byIP);

function IpListButton({ ips, title, tx }: { ips: string[]; title: string; tx: Tx }) {
  const [open, setOpen] = useState(false);
  const list = uniqueIPs(ips);
  return <>
    <button type="button" className="hf-ipbtn" disabled={!list.length} onClick={() => setOpen(true)} title={tx('列出所有节点 IP，一行一个', 'List all node IPs, one per line')}><ListOrdered size={14} />{tx(`统计 IP（${list.length}）`, `IPs (${list.length})`)}</button>
    {open && <IpListModal ips={list} title={title} tx={tx} onClose={() => setOpen(false)} />}
  </>;
}
function IpListModal({ ips, title, tx, onClose }: { ips: string[]; title: string; tx: Tx; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = ips.join('\n');
  useEffect(() => { const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    const area = areaRef.current;
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else { area?.select(); document.execCommand('copy'); }
      setCopied(true); window.setTimeout(() => setCopied(false), 1500);
    } catch { area?.select(); }
  };
  return <div className="hf-modal-layer" role="dialog" aria-modal="true" aria-label={title}>
    <button type="button" className="hf-modal-bg" onClick={onClose} aria-label={tx('关闭', 'Close')} />
    <div className="hf-modal">
      <header><div><b>{title}</b><small>{tx(`${ips.length} 个节点，一行一个`, `${ips.length} nodes, one per line`)}</small></div><button type="button" className="icon-btn" onClick={onClose} aria-label={tx('关闭', 'Close')}><X size={16} /></button></header>
      <textarea ref={areaRef} readOnly value={text} rows={Math.min(18, Math.max(4, ips.length))} onFocus={e => e.currentTarget.select()} spellCheck={false} />
      <footer><button type="button" className="hf-ipbtn primary" onClick={() => void copy()}><Copy size={14} />{copied ? tx('已复制', 'Copied') : tx('复制全部', 'Copy all')}</button></footer>
    </div>
  </div>;
}

export type HardwareKind = 'memory' | 'disk' | 'coverage';
export default function HardwareHealth({ tx, kind, view }: { tx: Tx; lang?: string; kind: HardwareKind; view?: string }) {
  const [snapshot, setSnapshot] = useState<Fleet | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [day, setDay] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [drill, setDrill] = useState<Drill | null>(null);
  const requestKey = `${day}|${reload}`;
  const [doneKey, setDoneKey] = useState('');
  const loading = doneKey !== requestKey;
  const latestMemory = kind === 'memory' && view !== 'history' && view !== 'events' && !day;
  const monitor = useMemorySignals(latestMemory, reload);
  const fleet = useMemo(() => snapshot && latestMemory && monitor
    ? withRecentSignals(snapshot, monitor.events) : snapshot, [snapshot, latestMemory, monitor]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/v1/hardware/fleet${day ? `?day=${day}` : ''}`, { signal: controller.signal })
      .then(async response => { const body = await response.json().catch(() => null); if (!response.ok) throw new Error(body?.error?.message || `HTTP ${response.status}`); return body; })
      .then(body => {
        if (controller.signal.aborted) return;
        if (body?.data?.schema !== 'node-hw-fleet-v1') throw new Error('unsupported snapshot schema');
        setSnapshot(memorySnapshot(body.data));
        setDays(body.available_days || []);
        setError('');
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { if (!controller.signal.aborted) setDoneKey(requestKey); });
    return () => controller.abort();
  }, [day, requestKey]);


  return <div className="hf-page" aria-busy={loading}>
    <div className="hf-source">
      <p>{fleet ? tx(`采集 ${fleet.day} · 规则 ${fleet.rule_version}${fleet.previous_day ? ` · 对比 ${fleet.previous_day}` : ''}`, `Collected ${fleet.day} · rules ${fleet.rule_version}${fleet.previous_day ? ` · vs ${fleet.previous_day}` : ''}`) : tx('读取中', 'Loading')}</p>
      <div className="hf-source-actions">
        {days.length > 1 && <select aria-label={tx('采集日期', 'Collection day')} value={day || fleet?.day || ''} onChange={event => { setDrill(null); setDay(event.target.value === days[0] ? '' : event.target.value); }}>{days.map(value => <option key={value} value={value}>{value}</option>)}</select>}
        <button className="icon-btn" onClick={() => setReload(value => value + 1)} title={tx('重新读取', 'Reload')} aria-label={tx('重新读取', 'Reload')}>{loading ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}</button>
      </div>
    </div>
    {latestMemory && monitor && <p className="hf-note">{monitor.incomplete
      ? tx('近实时数据不完整，请结合日报和事件台账核查。', 'Incomplete live data. Check the snapshot and event ledger.')
      : tx(`监控更新至 ${monitor.last_run?.slice(0, 19).replace('T', ' ')}（北京时间）`, `Monitoring through ${monitor.last_run?.slice(0, 19).replace('T', ' ')} (UTC+8)`)}</p>}
    {error && <div className="hf-error" role="alert"><AlertTriangle size={16} /><div><b>{tx('未能读取机队硬件快照', 'Fleet hardware snapshot unavailable')}</b><span>{error}</span></div></div>}
    {fleet && kind !== 'coverage' && (kind !== 'memory' || view === 'hits' || !view) && <Overview fleet={fleet} tx={tx} kind={kind} drill={drill} setDrill={setDrill} />}
    {!fleet ? <div className="hf-empty">{loading ? <Loader2 size={18} className="spin" /> : tx('暂无数据', 'No data')}</div>
      : kind === 'coverage' ? <CoverageView fleet={fleet} tx={tx} />
      : kind === 'memory' && view === 'history' ? <MemoryHistory fleet={fleet} tx={tx} />
      : drill?.inventory && kind === 'memory' && (view === 'hits' || !view) ? <>
        <div className="hf-drillbar"><span>{tx('在位清单', 'Inventory')} · {drill.label}</span>
          <button type="button" className="hf-link" onClick={() => setDrill(null)}>{tx('返回当前故障', 'Back to current faults')}</button></div>
        {drill.ssh && <MissingReads fleet={fleet} level={drill.ssh} />}
        {drill.ssh !== 'blind' && <MemoryTable key={drill.label} fleet={{ ...fleet, memory: fleet.memory.filter(m => drill.mem?.(m)) }} tx={tx} />}
      </>
      : drill && (kind !== 'memory' || view === 'hits' || !view) ? <RiskList key={drill.label} fleet={fleet} tx={tx} kind={kind} drill={drill} clearDrill={() => setDrill(null)} />
      : view === 'events' ? <EventLedger fleet={fleet} tx={tx} kind={kind} />
      : view === 'list' ? (kind === 'disk' ? <DiskTable fleet={fleet} tx={tx} /> : <MemoryTable fleet={fleet} tx={tx} />)
      : <RiskList fleet={fleet} tx={tx} kind={kind} />}
  </div>;
}

function CoverageView({ fleet, tx }: { fleet: Fleet; tx: Tx }) {
  const [filter, setFilter] = useState('failed');
  return <><CoverageHead fleet={fleet} tx={tx} filter={filter} setFilter={setFilter} /><Coverage fleet={fleet} tx={tx} filter={filter} setFilter={setFilter} /></>;
}
function CoverageHead({ fleet, tx, filter, setFilter }: { fleet: Fleet; tx: Tx; filter: string; setFilter: (v: string) => void }) {
  const c = fleet.coverage;
  const segments = statusOrder.map(id => ({ id, n: c.by_status[id] || 0 })).concat(Object.entries(c.by_status).filter(([k]) => !statusOrder.includes(k)).map(([id, n]) => ({ id, n }))).filter(s => s.n > 0);
  return <section className="hf-coverage">
    <header><h2>{tx(`${c.collected} / ${c.nodes_total} 节点已采集`, `${c.collected} / ${c.nodes_total} nodes collected`)}</h2></header>
    <div className="hf-bar" role="img" aria-label={segments.map(s => `${statusText(s.id, tx)} ${s.n}`).join(', ')}>{segments.map(s => <span key={s.id} className={`hf-seg hf-seg-${s.id}`} style={{ flexGrow: s.n }} title={`${statusText(s.id, tx)} ${s.n}`} />)}</div>
    <ul className="hf-legend">{segments.map(s => <li key={s.id}><button type="button" className={filter === s.id ? 'active' : ''} onClick={() => setFilter(s.id)} title={tx('查看这些节点', 'Show these nodes')}><i className={`hf-seg-${s.id}`} />{statusText(s.id, tx)}<b>{s.n}</b></button></li>)}</ul>
    <p>{tx(`SMART ${c.smart_disks} 块盘 / ${c.smart_nodes} 节点 · 无 SMART ${c.collected_without_smart} 节点${c.excluded ? ` · 范围外 ${c.excluded} 节点` : ''}`, `SMART ${c.smart_disks} disks / ${c.smart_nodes} nodes · no SMART ${c.collected_without_smart} nodes${c.excluded ? ` · ${c.excluded} out of scope` : ''}`)}</p>
  </section>;
}

function Kpi({ label, value, tone, active, onClick }: { label: string; value: number | string; tone?: string; active?: boolean; onClick?: () => void }) {
  const cls = `hf-kpi${tone ? ` hf-kpi-${tone}` : ''}${active ? ' active' : ''}`;
  if (!onClick || !value) return <div className={cls}><span>{label}</span><strong>{value}</strong></div>;
  return <button type="button" className={`${cls} clickable`} onClick={onClick} aria-pressed={active} title={label}><span>{label}</span><strong>{value}</strong></button>;
}
function Overview({ fleet, tx, kind, drill, setDrill }: { fleet: Fleet; tx: Tx; kind: 'memory' | 'disk'; drill: Drill | null; setDrill: (d: Drill | null) => void }) {
  const pick = (d: Drill) => setDrill(drill?.label === d.label ? null : d);
  const on = (label: string) => drill?.label === label;
  if (kind === 'disk') {
    const d = fleet.summary.disk.by_level;
    const wearValues = fleet.disks.map(x => x.wear).filter((x): x is number => x !== null);
    const buckets = [[0, 10], [10, 30], [30, 50], [50, 80], [80, 101]].map(([lo, hi]) => wearValues.filter(v => v >= lo && v < hi).length);
    const max = Math.max(1, ...buckets);
    const grown = fleet.disks.filter(x => Object.entries(x.delta || {}).some(([k, v]) => k !== 'wear' && v > 0)).length;
    const diskRules = Object.entries(fleet.summary.disk.by_rule).sort((a, b) => b[1] - a[1]);
    const diskMax = Math.max(1, ...diskRules.map(r => r[1]));
    return <section className="hf-overview">
      <div className="hf-kpis">
        {([
          [tx('磁盘', 'Disks'), fleet.summary.disk.total, undefined, null],
          [tx('严重', 'Critical'), d.critical, 'critical', (x: Disk) => x.level === 'critical'],
          [tx('警告', 'Warning'), d.warning, 'warning', (x: Disk) => x.level === 'warning'],
          [tx('关注', 'Attention'), d.attention, 'attention', (x: Disk) => x.level === 'attention'],
          [tx('寿命 ≥50%', 'Wear ≥50%'), buckets[3] + buckets[4], undefined, (x: Disk) => (x.wear ?? -1) >= 50],
          [tx('日新增错误', 'New errors (1d)'), grown, 'warning', (x: Disk) => Object.entries(x.delta || {}).some(([k, v]) => k !== 'wear' && v > 0)],
        ] as [string, number, string | undefined, ((x: Disk) => boolean) | null][]).map(([label, n, tone, test]) => <Kpi key={label} label={label} value={n} tone={n ? tone : undefined} active={on(label)} onClick={test ? () => pick({ label, disk: test }) : undefined} />)}
      </div>
      <div className="hf-chart"><h3>{tx('寿命消耗分布', 'Wear distribution')}<small>{tx(`${wearValues.length} 块有磨损指标`, `${wearValues.length} with wear indicator`)}</small></h3>
        <div className="hf-hist">{buckets.map((n, i) => { const [lo, hi] = [[0, 10], [10, 30], [30, 50], [50, 80], [80, 101]][i]; const label = tx(`寿命消耗 ${['0–10', '10–30', '30–50', '50–80', '≥80'][i]}%`, `Wear ${['0–10', '10–30', '30–50', '50–80', '≥80'][i]}%`); return <button type="button" key={i} disabled={!n} className={on(label) ? 'active' : ''} onClick={() => pick({ label, disk: x => x.wear !== null && x.wear >= lo && x.wear < hi })} title={label}><b>{n}</b><i className={i >= 3 ? 'hot' : ''} style={{ height: `${Math.max(2, n / max * 100)}%` }} /><em>{['0–10', '10–30', '30–50', '50–80', '≥80'][i]}%</em></button>; })}</div></div>
      {diskRules.length > 0 && <div className="hf-chart hf-span"><h3>{tx('规则命中分布', 'Rule hits')}<small>{tx('按磁盘计，点击查看', 'disks per rule, click to drill')}</small></h3>
        <div className="hf-hbars">{diskRules.map(([code, n]) => { const label = ruleText(code, tx); return <button type="button" key={code} className={on(label) ? 'active' : ''} onClick={() => pick({ label, disk: x => x.hits.includes(code) })}><span>{label}</span><i style={{ width: `${n / diskMax * 100}%` }} /><b>{n}</b></button>; })}</div></div>}
    </section>;
  }
  const ms = fleet.summary.memory;
  const m = ms.by_level;
  const isolated = fleet.memory.filter(x => (x.hw_corrupted_kb || 0) > 0).length;
  const isolatedLabel = tx('已隔离坏页节点', 'Nodes with isolated pages');
  const rules = Object.entries(fleet.summary.memory.by_rule).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...rules.map(r => r[1]));
  const obs = ms.observability;
  const obsTotal = obs ? Math.max(1, obs.full + obs.limited + obs.blind) : 1;
  const obsCodes = Object.entries(ms.observability_by_code || {}).sort((a, b) => b[1] - a[1]);
  const obsMax = Math.max(1, ...obsCodes.map(r => r[1]));
  const kpi = (label: string, n: number, tone: string | undefined, test: ((x: Memory) => boolean) | null) => <Kpi key={label} label={label} value={n} tone={n ? tone : undefined} active={on(label)} onClick={test ? () => pick({ label, mem: test }) : undefined} />;
  return <section className="hf-overview hf-overview-mem">
    <p className="hf-note hf-span">{tx('新增 UE、隔离坏页或确认禁用列为严重。持续 SEL 纠错并有 EDAC 记录、BMC 异常、缺条或容量下降列为警告。新增 CE 至少列为关注。历史日志和未增长的累计读数见「历史故障」。', 'New UEs, newly isolated pages and confirmed disablements are critical. Recurring SEL corrections with EDAC evidence, BMC alarms and inventory losses produce warnings. New CE receives at least attention. See Fault history for older records.')}</p>
    <div className="hf-kpis hf-kpis-strip hf-span">
      {kpi(tx('节点数', 'Nodes'), ms.nodes, undefined, null)}
      {kpi(tx('内存条数', 'DIMMs'), ms.dimms, undefined, null)}
      <i className="hf-kpi-sep" aria-hidden="true" />
      {kpi(tx('严重', 'Critical'), m.critical, 'critical', x => x.level === 'critical')}
      {kpi(tx('警告', 'Warning'), m.warning, 'warning', x => x.level === 'warning')}
      {kpi(tx('关注', 'Attention'), m.attention, 'attention', x => x.level === 'attention')}
      {kpi(tx('历史故障节点', 'Nodes with history'), ms.history_nodes ?? 0, undefined, null)}
      <i className="hf-kpi-sep" aria-hidden="true" />
      <Kpi label={isolatedLabel} value={isolated} active={on(isolatedLabel)}
        onClick={() => pick({ label: isolatedLabel, inventory: true, mem: x => (x.hw_corrupted_kb || 0) > 0 })} />
    </div>
    <div className="hf-chart"><h3>{tx('规则命中分布', 'Rule hits')}<small>{tx('按节点计，点击筛选', 'nodes per rule, click to filter')}</small></h3>
      <div className="hf-hbars">{rules.map(([code, n]) => { const label = ruleText(code, tx, fleet.memory[0]?.disabled_now); return <button type="button" key={code} title={label} className={on(label) ? 'active' : ''} onClick={() => pick({ label, mem: x => x.hits.includes(code) })}><span>{label}</span><i style={{ width: `${n / max * 100}%` }} /><b>{n}</b></button>; })}{rules.length === 0 && <span className="hf-zero">{tx('无命中', 'No hits')}</span>}</div></div>
    {obs && <div className="hf-chart"><h3>{tx('SSH 可观测性', 'SSH observability')}<small>{tx('能通过 SSH 执行只读命令即为正常', 'Successful read-only commands confirm SSH access')}</small></h3>
      <div className="hf-bar hf-obsbar" role="img" aria-label={tx(`正常 ${obs.full}，未核实 ${obs.limited}，不可用 ${obs.blind}`, `OK ${obs.full}, unverified ${obs.limited}, unavailable ${obs.blind}`)}>{(['full', 'limited', 'blind'] as ObsLevel[]).filter(k => obs[k] > 0).map(k => <span key={k} className={`hf-seg hf-obsseg-${k}`} style={{ flexGrow: obs[k] / obsTotal }} />)}</div>
      <ul className="hf-legend">{(['full', 'limited', 'blind'] as ObsLevel[]).map(k => { const name = { full: tx('正常', 'OK'), limited: tx('未核实', 'Unverified'), blind: tx('不可用', 'Unavailable') }[k]; const lab = tx(`可观测性：${name}`, `Observability: ${name}`); return <li key={k}><button type="button" className={on(lab) ? 'active' : ''} disabled={!obs[k]} onClick={() => pick({ label: lab, inventory: true, ssh: k, mem: x => x.observability?.level === k })}><i className={`hf-obsseg-${k}`} />{name}<b>{obs[k]}</b></button></li>; })}</ul>
      <p className="hf-obs-hint">{tx(`数据源提示（不影响 SSH 判定）· SEL 可记录 CE 的节点 ${ms.ce_visible_nodes ?? 0} 台`, `Source notes (independent of SSH) · SEL CE support on ${ms.ce_visible_nodes ?? 0} nodes`)}</p>
      <div className="hf-hbars">{obsCodes.map(([code, n]) => { const label = obsCodeText(code, tx); return <button type="button" key={code} title={label} className={on(label) ? 'active' : ''} onClick={() => pick({ label, inventory: true, mem: x => (x.observability?.codes || []).includes(code) })}><span>{label}</span><i className="hf-bar-muted" style={{ width: `${n / obsMax * 100}%` }} /><b>{n}</b></button>; })}</div></div>}
    {ms.quality?.comparable && <p className="hf-note hf-span">{tx(`告警质量：条级警告较上一快照新增 ${ms.quality.new_dimm_warnings}（7 天 ${ms.quality.new_dimm_warnings_7d}，目标每周 ≤5）；节点级警告/严重新增 ${ms.quality.new_node_warnings}（7 天 ${ms.quality.new_node_warnings_7d}，目标每周 ≤10）${ms.recon ? `；BMC 计数对账 ${ms.recon.ok}/${ms.recon.compared} 一致` : ''}${ms.platform_matrix ? ` · 可见性矩阵 ${ms.platform_matrix}` : ''}`, `Alert quality: new DIMM warnings ${ms.quality.new_dimm_warnings} (7d ${ms.quality.new_dimm_warnings_7d}, target ≤5/week); new node warnings ${ms.quality.new_node_warnings} (7d ${ms.quality.new_node_warnings_7d}, target ≤10/week)${ms.recon ? `; BMC counter reconciliation ${ms.recon.ok}/${ms.recon.compared} match` : ''}`)}</p>}
  </section>;
}

const capText = (gb: number | null) => (gb ? (gb >= 1000 ? `${(gb / 1000).toFixed(gb >= 10000 ? 0 : 1)} TB` : `${gb} GB`) : '—');
function slotOf(d: Disk) {
  if (d.raid?.slot) return d.raid.slot;
  const m = d.dev.match(/megaraid,(\d+)/); if (m) return `RAID PD ${m[1]}`;
  return d.dev.replace(/ .*/, '');
}
function diskEvidence(d: Disk, tx: Tx) {
  const p: [string, string | number][] = [];
  if (d.wear !== null) p.push([tx('寿命消耗', 'Wear'), `${d.wear}%`]);
  if (d.proto === 'NVMe') { if (d.media) p.push([tx('介质错误', 'Media errors'), d.media]); if (d.spare !== null) p.push([tx('备用块', 'Spare'), `${d.spare}%`]); if (d.errlog) p.push([tx('错误日志', 'Error log'), d.errlog]); }
  else { if (d.realloc) p.push([tx('重映射扇区', 'Reallocated'), d.realloc]); if (d.pending) p.push([tx('待映射', 'Pending'), d.pending]); if (d.unc) p.push([tx('不可纠正', 'Uncorrectable'), d.unc]); if (d.timeout) p.push([tx('命令超时', 'Cmd timeouts'), d.timeout]); }
  if (d.raid?.media_err) p.push([tx('RAID 介质错误', 'RAID media errors'), d.raid.media_err]);
  if (d.temp !== null && d.temp >= 55) p.push([tx('温度', 'Temp'), `${d.temp}°C`]);
  Object.entries(d.delta).filter(([k, v]) => k !== 'wear' && v > 0).forEach(([k, v]) => p.push([tx(`日增 ${k}`, `+1d ${k}`), `+${v}`]));
  return p;
}
// 异常数据 (default view): key numbers only, one line per kind; long / repetitive items (each SEL clear, invalid BMC
// time, unparsed records) are summarised here and listed in the row detail.
type Fact = [string, string | number, ('bad' | 'warn' | 'muted')?];
function edacSnapshot(m: Memory, tx: Tx) {
  const entries = Object.entries(m.edac_entries || {}).map(([kind, v]) =>
    `${kind === 'legacy' ? tx('旧记录', 'Legacy') : kind} × ${v.entries} · CE ${v.ce} · UE ${v.ue}`);
  return [edacText(m.edac_mc, tx), ...entries].join(' / ');
}

function memAnomaly(m: Memory, tx: Tx): Fact[] {
  const p: Fact[] = [];
  if (m.disabled_now) p.push([tx('当前禁用', 'Disabled now'), tx(`${m.disabled_now} 根`, `${m.disabled_now} DIMM(s)`), 'bad']);
  if (m.session_delta?.bad_kb) p.push([tx('新增隔离坏页', 'Newly isolated'), `+${m.session_delta.bad_kb} kB`, 'bad']);
  if (m.session_delta?.ue) p.push([tx('新增 UE', 'New UE'), `+${m.session_delta.ue}`, 'bad']);
  p.push([tx('EDAC 累计', 'EDAC totals'), edacSnapshot(m, tx)]);
  for (const pr of m.presence || []) {
    if (pr.code === 'mem_s1_dimm_missing') p.push([tx('在位条数', 'DIMMs present'), tx(`${pr.now}（14 天最多 ${pr.max_14d}）`, `${pr.now} (max 14d ${pr.max_14d})`), 'warn']);
    if (pr.code === 'mem_s3_capacity_drop') p.push([tx('总容量', 'MemTotal'), `${Math.round(Number(pr.now_kb) / 1048576)} / ${Math.round(Number(pr.max_14d_kb) / 1048576)} GB`, 'warn']);
  }
  const o = m.observability;
  const sel = [o?.codes.includes('mem_o1_sel_full') ? tx('已满', 'full') : '', o?.codes.includes('mem_o5_sel_unreadable') ? tx('读取不完整', 'incomplete read') : '', selClearSummary(o?.sel_clears_7d || [], tx)].filter(Boolean).join(' · ');
  if (sel) p.push(['SEL', sel, o?.codes.includes('mem_o1_sel_full') ? 'warn' : 'muted']);
  return p;
}
function Facts({ items }: { items: (Fact | [string, string | number])[] }) {
  if (!items.length) return <span className="hf-zero">—</span>;
  return <dl className="hf-facts">{items.map(([k, v, tone]) => <div key={k}><dt>{k}</dt><dd className={tone ? `hf-fact-${tone}` : undefined} title={String(v)}>{v}</dd></div>)}</dl>;
}
function dimmCount(e: DimmIssue, tx: Tx) {
  const ue = e.ue_30d ? tx(`30 天 UE ${e.ue_30d}`, `30d UE ${e.ue_30d}`) : e.ue_total ? tx(`历史 UE ${e.ue_total}`, `Past UE ${e.ue_total}`) : '';
  const ce = e.ce_30d ? tx(`30 天 CE ${e.ce_30d}`, `30d CE ${e.ce_30d}`) : e.ce_total ? tx(`历史 CE ${e.ce_total}`, `Past CE ${e.ce_total}`) : '';
  return [ue, disableText(e, tx), ce].filter(Boolean).join(' · ') || tx('历史记录', 'History');
}
function dimmSpecShort(e: DimmIssue) {
  const sp = mtsNum(e.speed); const cf = mtsNum(e.cfg_speed);
  const speed = sp ? (cf && cf !== sp ? `${sp}→${cf}` : String(sp)) : '';
  return [gbShort(e.size), speed, vendorShort(e.vendor)].filter(Boolean).join(' · ');
}
// 问题内存条 (default view): slot + count, then SN (short) · size · speed · vendor · dates. Full SN / part number /
// BMC slot text / per-DIMM rules are in the row detail.
function DimmList({ m, tx, history = false }: { m: Memory; tx: Tx; history?: boolean }) {
  const [all, setAll] = useState(false);
  const issues = m.dimm_issues || [];
  const s4 = !history && (m.presence || []).some(p => p.code === 'mem_s4_config');
  if (history && !issues.length) return <span>—</span>;
  if (!issues.length) return <>{s4 && <SpeedCompare m={m} tx={tx} compact />}{!s4 && <p className="hf-nolocate">{(m.session_delta?.bad_kb || m.session_delta?.ue) ? tx('内核侧信号，未定位到具体内存条', 'Kernel-side signal; no DIMM named') : tx('未定位到具体内存条', 'No DIMM named')}</p>}</>;
  const LIMIT = 3;
  const shown = all ? issues : issues.slice(0, LIMIT);
  return <div className="hf-parts">{s4 && <SpeedCompare m={m} tx={tx} compact />}{shown.map((e, i) => {
    const spec = dimmSpecShort(e);
    const ueSlots = history ? ueLocations(e) : '';
    const full = [dimmSlot(e, tx), e.sn && `SN ${e.sn}`, e.vendor, e.part, e.size, e.speed && `${tx('标称', 'rated')} ${e.speed}`, e.cfg_speed && `${tx('运行', 'configured')} ${e.cfg_speed}`].filter(Boolean).join(' / ');
    return <div className={`hf-part hf-dimm${!history && e.disabled_state === 'current' ? ' hot' : ''}`} key={`${e.slot}-${e.sensor}-${e.sn}-${i}`} title={full}>
      <div className="hf-part-head"><b>{dimmSlot(e, tx)}</b><span className="hf-part-count">{history ? dimmCount(e, tx) : e.disabled_state === 'current' ? tx('当前禁用', 'Disabled now') : tx('BMC 健康异常', 'BMC health alert')}</span></div>
      {e.mapped ? <div className="hf-part-spec"><span>SN <code>{snShort(e.sn)}</code></span>{spec && <span>{spec}</span>}{history && <span className="hf-part-date">{e.first === e.last ? mmdd(e.last) : `${mmdd(e.first)} → ${mmdd(e.last)}`}</span>}</div>
        : <div className="hf-part-spec muted"><span>{(e.sources || '').includes('redfish') ? tx('厂商日志记录，未带 SN', 'Vendor log entry without SN') : e.slot ? tx('BMC 槽位名缺通道，无法对应 SN', 'BMC slot lacks channel; SN unknown') : tx('只有传感器号，无法对应槽位', 'Sensor number only')}</span>{history && <span className="hf-part-date">{e.first === e.last ? mmdd(e.last) : `${mmdd(e.first)} → ${mmdd(e.last)}`}</span>}</div>}
      {ueSlots && <div className="hf-part-spec">{tx('UE 记录槽位', 'UE log slots')} · {ueSlots}</div>}
      {(e.replaced || e.bmc_health) ? <div className="hf-part-tags">{e.bmc_health && <span className="hf-rule">{tx(`BMC 健康 ${e.bmc_health}`, `BMC health ${e.bmc_health}`)}</span>}{e.replaced && <span className="hf-rule">{tx(`已换下 ${e.replaced.date}`, `Replaced ${e.replaced.date}`)}</span>}</div> : null}
    </div>;
  })}{issues.length > LIMIT && <button type="button" className="hf-link hf-more" onClick={() => setAll(v => !v)}>{all ? tx('收起', 'Show less') : tx(`还有 ${issues.length - LIMIT} 根，展开`, `${issues.length - LIMIT} more`)}</button>}</div>;
}

// Row detail: everything the default view leaves out.
function MemDetail({ m, tx, history = false }: { m: Memory; tx: Tx; history?: boolean }) {
  const o = m.observability;
  const issues = m.dimm_issues || [];
  const suppressed = [...new Set(issues.flatMap(e => e.suppressed || []))];
  const clears = [...(o?.sel_clears_7d || [])].sort((a, b) => b.time.localeCompare(a.time));
  const other: [string, string][] = [];
  if (m.time_invalid) other.push([tx('BMC 时间无效记录', 'Records with invalid BMC time'), tx(`${m.time_invalid} 条（按 Atlas 首次看到的日期入账，不进时间窗口）`, `${m.time_invalid} (booked on first-seen day)`)]);
  if (m.sel_unparsed && Object.keys(m.sel_unparsed).length) other.push([tx('未解析的内存类 SEL', 'Unparsed memory SEL'), Object.entries(m.sel_unparsed).map(([k, v]) => `${k} ${v}`).join(' · ')]);
  for (const n of m.notes || []) other.push([tx('备注', 'Note'), n.startsWith('bmc_ecc_sensor_sticky:') ? tx(`BMC 汇总 ECC 传感器常亮：${n.slice(22)}（不定级）`, `sticky BMC ECC sensor: ${n.slice(22)}`) : n]);
  for (const q of m.quality || []) other.push([tx('数据质量', 'Data quality'), q === 'bmc_sensor_mapping_unstable' ? tx('BMC 传感器名称不稳定，不告警', 'BMC sensor mapping unstable, not alerted') : q]);
  return <div className="hf-detail">
    {!history && (m.recent || m.interval_delta || m.fresh_sel_ce || m.session_delta?.ce) && <section><h4>{tx('新增记录', 'New readings')}</h4><SignalEvidence m={m} tx={tx} /></section>}
    <section><h4>{history ? tx('历史记录', 'History') : tx('判定依据（命中规则）', 'Rule hits')}</h4>
      {m.hits.length ? <ul className="hf-rulelist">{m.hits.map(h => <li key={h}>{!history && <LevelTag level={memoryRuleLevels[h] || 'attention'} tx={tx} />}<span>{ruleText(h, tx, m.disabled_now)}</span><code>{h}</code></li>)}</ul> : <p className="muted">{tx('无', 'None')}</p>}
      {suppressed.length > 0 && <p className="muted">{tx('已被平台型 CE 抑制的条级规则：', 'DIMM rules suppressed by platform-wide CE: ')}{suppressed.map(h => ruleText(h, tx)).join('、')}</p>}
    </section>
    <section><h4>{tx('可观测性', 'Observability')}</h4>
      <dl className="hf-facts">{(history || o?.level !== 'full') && <div><dt>{tx('等级', 'Level')}</dt><dd><ObsTag o={o} tx={tx} /></dd></div>}<div><dt>{tx('平台', 'Platform')}</dt><dd>{o?.platform || m.board || '—'}</dd></div><div><dt>{tx('平台 CE 来源', 'Platform CE source')}</dt><dd>{o ? ceSourceText(o.ce_source, tx) : '—'}</dd></div><div><dt>{tx('平台能力上限', 'Platform ceiling')}</dt><dd>{o?.ceiling || '—'}</dd></div>
        {o && o.codes.length > 0 && <div><dt>{tx('数据源提示', 'Source notes')}</dt><dd>{o.codes.map(c => obsCodeText(c, tx)).join('；')}</dd></div>}</dl>
    </section>
    <section><h4>SEL</h4>
      {clears.length === 0 && !o?.codes.includes('mem_o1_sel_full') ? <p className="muted">{tx('近 7 天未满、未被清', 'Not full, not cleared in 7d')}</p> : <>
        {o?.codes.includes('mem_o1_sel_full') && <p className="hf-fact-warn">{tx('SEL 已满：新记录可能覆盖最旧记录或不再写入；Atlas 每日 01:50 自动轮转（先归档入台账、校验后再清）。', 'SEL full: new records overwrite the oldest or are dropped; Atlas rotates daily at 01:50 (archive → ledger → verify → clear).')}</p>}
        {clears.length > 0 && <table className="hf-mini"><thead><tr><th>{tx('时间', 'Time')}</th><th>{tx('谁清的', 'By')}</th><th className="num">{tx('条数 前→后', 'Entries')}</th></tr></thead>
          <tbody>{clears.map((c, i) => <tr key={`${c.time}-${i}`}><td>{c.time.slice(5, 16)}</td><td>{c.by === 'atlas' ? tx('Atlas 轮转（已归档）', 'Atlas rotation (archived)') : tx('外部（未归档）', 'external (not archived)')}</td><td className="num">{c.pre} → {c.post}</td></tr>)}</tbody></table>}
      </>}
    </section>
    <section><h4>{tx('速率配置', 'Speed configuration')}</h4><SpeedCompare m={m} tx={tx} /></section>
    {history && issues.some(e => e.disabled_days?.length) && <section className="wide"><h4>{tx('内存条状态历史（禁用记录）', 'DIMM state history (disable records)')}</h4>
      <table className="hf-mini"><thead><tr><th>{tx('采集时槽位', 'Snapshot slot')}</th><th>SN</th><th>{tx('被禁用（BMC SEL / 厂商日志）', 'Disabled (BMC SEL / vendor log)')}</th><th>{tx('采集时', 'At collection')}</th></tr></thead>
        <tbody>{issues.filter(e => e.disabled_days?.length).map((e, i) => <tr key={`${e.sn}-${e.slot}-${i}`}><td><b>{dimmSlot(e, tx)}</b></td><td><code>{e.sn || '—'}</code></td>
          <td>{(e.disabled_days || []).map(d => [tx(`${mmdd(d.date)}（${d.n} 条）`, `${mmdd(d.date)} (${d.n})`), ...(d.slots || [])].join(' ')).join(' → ')}</td>
          <td className={e.disabled_state === 'current' ? 'hf-fact-bad' : undefined}>{e.disabled_state === 'current' ? tx('仍未在位（dmidecode 看不到）', 'still out (not in dmidecode)') : e.disabled_state === 'replaced' ? tx('已换下', 'replaced') : e.disabled_state === 'recovered' ? tx('已恢复在位', 'present again') : tx('未核实', 'unverified')}</td></tr>)}</tbody></table>
    </section>}
    {history && issues.length > 0 && <section className="wide"><h4>{tx(`内存条明细（${issues.length} 根）`, `DIMMs (${issues.length})`)}</h4>
      <div className="hf-scroll"><table className="hf-mini"><thead><tr><th>{tx('采集时槽位', 'Slot at collection')}</th><th>{tx('BMC 记录槽位', 'BMC slot text')}</th><th>SN</th><th>{tx('厂商 / 型号', 'Vendor / part')}</th><th>{tx('容量', 'Size')}</th><th>{tx('标称 → 运行', 'Rated → configured')}</th><th className="num">CE 7d / 30d / {tx('累计', 'total')}</th><th className="num">{tx('历史 UE 30 天 / 累计', 'Past UE 30d / total')}</th><th>{tx('首次 → 最近', 'First → last')}</th><th>{tx('条级规则', 'DIMM rules')}</th></tr></thead>
        <tbody>{issues.map((e, i) => <tr key={`${e.sn}-${e.slot}-${i}`}><td><b>{e.event_slots && e.dmi_slot || '—'}</b></td><td>{e.event_slots?.join(' · ') || e.slot || e.sensor || '—'}</td><td><code>{e.sn || '—'}</code></td><td>{[e.vendor, e.part].filter(Boolean).join(' / ') || '—'}</td><td>{e.size || '—'}</td><td>{e.speed || '—'}{e.cfg_speed && e.cfg_speed !== e.speed ? ` → ${e.cfg_speed}` : ''}</td><td className="num">{e.ce_7d || 0} / {e.ce_30d} / {e.ce_total}</td><td className="num">{e.ue_30d || e.ue_total ? `${e.ue_30d} / ${e.ue_total}` : '—'}</td><td>{e.first} → {e.last}</td><td>{[...(e.hits || []).map(h => ruleText(h, tx)), e.replaced ? tx(`已换下 ${e.replaced.date}${e.replaced.censored ? '（删失）' : ''}`, `replaced ${e.replaced.date}`) : ''].filter(Boolean).join('、') || '—'}</td></tr>)}</tbody></table></div>
    </section>}
    {other.length > 0 && <section className="wide"><h4>{tx('其他', 'Other')}</h4><dl className="hf-facts">{other.map(([k, v], i) => <div key={`${k}-${i}`}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>}
  </div>;
}
function DiskPart({ d, tx }: { d: Disk; tx: Tx }) {
  return <div className="hf-parts"><div className={`hf-part${d.level === 'critical' ? ' hot' : ''}`}>
    <div className="hf-part-id"><b>{slotOf(d)}</b><small>{d.proto}{d.raid ? ` · RAID ${d.raid.state}` : ''}</small></div>
    <div className="hf-part-spec"><span>SN <code>{d.serial || '—'}</code></span><span>{[d.model, capText(d.cap_gb), d.fw && `FW ${d.fw}`].filter(Boolean).join(' / ')}</span></div>
    <div className="hf-part-count">{d.poh !== null ? tx(`通电 ${Math.round(d.poh / 24)} 天`, `${Math.round(d.poh / 24)} d powered`) : ''}<small>{d.life_days !== undefined ? tx(`估计剩余 ${lifeText(d.life_days, tx)}`, `est. ${lifeText(d.life_days, tx)} left`) : ''}</small></div>
  </div></div>;
}

function RiskList({ fleet, tx, kind, drill, clearDrill }: { fleet: Fleet; tx: Tx; kind: 'memory' | 'disk'; drill?: Drill; clearDrill?: () => void }) {
  const [level, setLevel] = useState('');
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const mem = useMemo(() => fleet.memory.filter(m => matchesMemoryIssue(m, level, needle) && (!drill?.mem || drill.mem(m)))
    .sort((a, b) => rank[b.level] - rank[a.level] || signalPriority(b) - signalPriority(a) || byIP(a.ip, b.ip)), [fleet, level, needle, drill]);
  const disks = useMemo(() => fleet.disks.filter(d => (drill?.disk ? drill.disk(d) : d.level !== 'clear') && (!level || d.level === level) && (!needle || [d.ip, d.host, d.serial, d.model].some(v => v.toLowerCase().includes(needle))))
    .sort((a, b) => rank[b.level] - rank[a.level] || a.ip.localeCompare(b.ip, undefined, { numeric: true })), [fleet, level, needle, drill]);
  const n = kind === 'disk' ? disks.length : mem.length;
  const ips = kind === 'disk' ? disks.map(d => d.ip) : mem.map(m => m.ip);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (ip: string) => setOpen(prev => { const next = new Set(prev); if (next.has(ip)) next.delete(ip); else next.add(ip); return next; });
  const title = drill ? drill.label : kind === 'disk' ? tx('规则命中磁盘', 'Disks with rule hits') : tx('当前故障', 'Current faults');
  return <section className="hf-panel">
    {drill && <div className="hf-drillbar"><span>{tx('筛选', 'Filter')}<b>{drill.label}</b>{kind === 'disk' ? tx(`${n} 块盘 / ${uniqueIPs(ips).length} 节点`, `${n} disks / ${uniqueIPs(ips).length} nodes`) : tx(`${n} 节点`, `${n} nodes`)}</span><button type="button" className="hf-link" onClick={clearDrill}><X size={13} />{tx('清除筛选', 'Clear filter')}</button></div>}
    <div className="hf-toolbar">{kind === 'memory' && <b>{title}</b>}<label className="hf-search"><Search size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={kind === 'disk' ? tx('节点、型号、SN', 'Node, model, SN') : tx('节点、槽位、SN', 'Node, slot, SN')} /></label><select value={level} onChange={e => setLevel(e.target.value)} aria-label={tx('等级', 'Level')}><option value="">{tx('全部等级', 'All levels')}</option><option value="critical">{tx('严重', 'Critical')}</option><option value="warning">{tx('警告', 'Warning')}</option><option value="attention">{tx('关注', 'Attention')}</option></select><span>{tx(`${n} 项`, `${n} items`)}</span><IpListButton ips={ips} title={title} tx={tx} /></div>
    {n === 0 ? <div className="hf-empty"><ShieldAlert size={20} />{kind === 'memory' ? tx('没有匹配的当前故障', 'No matching current faults') : tx('没有命中规则的项', 'No rule hits')}</div> :
    <div className="hf-scroll">{kind === 'disk' ? <table className="hf-table hf-hits"><colgroup><col style={{ width: 72 }} /><col style={{ width: 190 }} /><col style={{ width: 210 }} /><col /><col style={{ width: 280 }} /></colgroup>
      <thead><tr><th>{tx('等级', 'Level')}</th><th>{tx('节点', 'Node')}</th><th>{tx('命中规则', 'Rule hits')}</th><th>{tx('问题硬盘（槽位 / SN / 型号与容量）', 'Disk (slot / SN / model & size)')}</th><th>{tx('异常数据', 'Abnormal data')}</th></tr></thead>
      <tbody>{disks.map(d => <tr key={`${d.ip}-${d.serial}-${d.dev}`}><td><LevelTag level={d.level} tx={tx} /></td><td><b>{d.ip}</b><small>{d.host}</small></td><td>{d.hits.map(h => <span key={h} className="hf-rule">{ruleText(h, tx)}</span>)}</td><td><DiskPart d={d} tx={tx} /></td><td><Facts items={diskEvidence(d, tx)} /></td></tr>)}</tbody></table>
      : <table className="hf-table hf-hits hf-memhits"><colgroup><col style={{ width: 76 }} /><col style={{ width: 200 }} /><col /><col style={{ width: 340 }} /></colgroup>
      <thead><tr><th>{tx('等级', 'Level')}</th><th>{tx('节点', 'Node')}</th><th>{tx('判定依据与涉及内存条', 'Evidence and DIMMs')}</th><th>{tx('日报采集读数', 'Snapshot readings')}</th></tr></thead>
      <tbody>{mem.map(m => { const isOpen = open.has(m.ip); return <Fragment key={m.ip}>
        <tr className={isOpen ? 'hf-open' : undefined}><td>
          <LevelTag level={m.level} tx={tx} />
        </td>
          <td><b>{m.ip}</b><small>{m.host}</small>{m.hostname && m.hostname !== m.host && <small>{m.hostname}</small>}<small>{tx(`${m.dimms} 根 · ${m.mem_gb} GB`, `${m.dimms} DIMMs · ${m.mem_gb} GB`)}</small>{m.observability?.level !== 'full' && <ObsTag o={m.observability} tx={tx} />}<button type="button" className="hf-link hf-detail-btn" aria-expanded={isOpen} onClick={() => toggle(m.ip)}>{isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}{isOpen ? tx('收起详情', 'Hide detail') : tx('详情', 'Detail')}</button></td>
          <td>{m.hits.map(h => <div key={h}>{ruleText(h, tx, m.disabled_now)}</div>)}
            {!!m.dimm_issues?.length && <DimmList m={m} tx={tx} />}
            <SignalEvidence m={m} tx={tx} /></td><td><Facts items={memAnomaly(m, tx)} /></td></tr>
        {isOpen && <tr className="hf-detail-row"><td colSpan={4}><MemDetail m={m} tx={tx} /></td></tr>}
      </Fragment>; })}</tbody></table>}</div>}
  </section>;
}

function MissingReads({ fleet, level }: { fleet: Fleet; level: ObsLevel }) {
  if (level === 'full') return null;
  const missing = fleet.nodes.filter(n => n.status !== 'ok' && !n.status.startsWith('partial') &&
    (n.status === 'missing' ? 'limited' : 'blind') === level);
  return missing.length ? <section className="hf-panel">{missing.map(n =>
    <p key={n.ip} className="hf-note">{n.ip} · {n.host} · {n.status}</p>)}</section> : null;
}

function signalPriority(m: Memory) {
  return m.recent?.some(e => e.signal === 'ue_increase' || e.signal === 'hw_corrupted_up') ? 1 : 0;
}

function signalText(e: RtEvent, tx: Tx) {
  if (e.signal === 'hw_corrupted_up') return tx('隔离坏页', 'Isolated pages') + ` ${Number(e.before) / 1024} → ${Number(e.after) / 1024} kB`;
  if (e.signal === 'dimm_sensor_alarm') return tx('BMC 传感器异常', 'BMC sensor alarm') + ' ' + (e.detail || '');
  return `${e.signal === 'ue_increase' ? 'UE' : 'CE'} · SEL ${e.before} → ${e.after}`;
}

function SignalEvidence({ m, tx }: { m: Memory; tx: Tx }) {
  const d = m.interval_delta;
  return <>
    {m.recent?.map((e, i) => <div key={i}>{e.time.slice(11)} · {signalText(e, tx)}</div>)}
    {m.hits.includes('rt_sel_reset') && <small>{tx('统计时段内 SEL 已清理，请核实计数变化。', 'SEL was cleared during this interval. Verify the counter change.')}</small>}
    {!!m.fresh_sel_ce && <div>{tx(`近 24 小时新增 SEL 纠错 ${m.fresh_sel_ce} 次`, `${m.fresh_sel_ce} new SEL corrections in 24h`)}</div>}
    {m.bmc_dimm_sensors?.length ? <div>{m.bmc_dimm_sensors.join(', ')}</div> : null}
    {m.redfish_at && m.hits.includes('mem_h15_bmc_health') && <small>Redfish · {m.redfish_at}</small>}
    {!!m.session_delta?.ce && <div>{tx('采集期间', 'During collection')} CE +{m.session_delta.ce}</div>}
    {d && <div>{tx('较昨日采集', 'Since yesterday')} {[d.ce && `CE +${d.ce}`, d.ue && `UE +${d.ue}`,
      d.bad_kb && tx(`隔离坏页 +${d.bad_kb} kB`, `Isolated +${d.bad_kb} kB`)].filter(Boolean).join(' · ')}</div>}
  </>;
}

function historyFacts(m: Memory, tx: Tx): Fact[] {
  const facts: Fact[] = [];
  for (const [i, r] of (m.history?.redfish || []).entries()) {
    facts.push([`Redfish #${i + 1}`, [r.time, r.slot, r.sn, r.health].filter(Boolean).join(' · ')]);
  }
  if (m.ue_total) facts.push(['UE', tx(`30 天 ${m.ue_30d || 0} · 累计 ${m.ue_total}`, `30d ${m.ue_30d || 0} · total ${m.ue_total}`)]);
  if (m.ue_last) facts.push([tx('最近 UE', 'Last UE'), m.ue_last]);
  if (m.ce_total || m.ce_30d) facts.push(['CE', tx(`30 天 ${m.ce_30d || 0} · 累计 ${m.ce_total ?? '—'}`, `30d ${m.ce_30d || 0} · total ${m.ce_total ?? '—'}`)]);
  if (m.ce_last) facts.push([tx('最近 CE', 'Last CE'), m.ce_last]);
  if (m.disabled_30d) facts.push([tx('30 天禁用记录', 'Disable records (30d)'), m.disabled_30d]);
  if (m.limit_30d) facts.push([tx('CE 达上限', 'CE limit'), m.limit_30d]);
  if (m.edac || m.mce || m.mem_offline) facts.push([tx('内核日志', 'Kernel log'), `EDAC ${m.edac} · MCE ${m.mce} · ${tx('下线', 'offline')} ${m.mem_offline}`]);
  if (m.hw_corrupted_kb) facts.push([tx('已隔离坏页', 'Isolated pages'), `${m.hw_corrupted_kb} kB`]);
  facts.push([tx('EDAC 累计', 'EDAC totals'), edacSnapshot(m, tx)]);
  return facts;
}

function MemoryHistory({ fleet, tx }: { fleet: Fleet; tx: Tx }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState('');
  const needle = q.trim().toLowerCase();
  const rows = fleet.memory.filter(hasHistory).filter(m => {
    const issues = m.history?.dimm_issues || [];
    const counters = [m.edac_mc, ...Object.values(m.edac_entries || {})];
    if (filter === 'ue' && !m.ue_total && !counters.some(c => c?.ue)) return false;
    if (filter === 'ce' && !m.ce_total && !m.ce_30d && !counters.some(c => c?.ce)) return false;
    if (filter === 'disabled' && !m.disabled_30d && !issues.some(e => e.disabled_days?.length)) return false;
    if (filter === 'bmc' && !m.history?.hits.includes('redfish_health_history')) return false;
    if (filter === 'kernel' && !(m.edac || m.mce || m.mem_offline || m.hw_corrupted_kb || m.history?.hits.includes('edac_mc_cumulative'))) return false;
    return !needle || [m.ip, m.host, m.hostname, ...(m.history?.redfish || []).flatMap(r => [r.sn, r.slot]), ...issues.flatMap(e => [e.slot, e.dmi_slot, e.sn, ...(e.event_slots || [])])]
      .some(v => v?.toLowerCase().includes(needle));
  }).sort((a, b) => (b.ue_last || '').localeCompare(a.ue_last || '') || (b.ce_last || '').localeCompare(a.ce_last || ''));
  return <section className="hf-panel">
    <p className="hf-note">{tx('这里保留历史事件和累计读数。节点是否仍有故障，请查看「当前故障」。换槽期间，事件槽位对应的序列号需结合当时的清单核实。', 'Logs and cumulative counters are retained here. Check Current faults for active issues. For moved DIMMs, verify serials against the inventory at the time of the event.')}</p>
    <div className="hf-toolbar">
      <label className="hf-search"><Search size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={tx('节点、槽位、SN', 'Node, slot, SN')} /></label>
      <select value={filter} onChange={e => setFilter(e.target.value)} aria-label={tx('记录类型', 'Record type')}>
        <option value="">{tx('全部记录', 'All records')}</option><option value="ue">UE</option><option value="ce">CE</option>
        <option value="disabled">{tx('禁用记录', 'Disable records')}</option><option value="bmc">BMC</option><option value="kernel">{tx('内核与控制器', 'Kernel and controllers')}</option>
      </select><span>{tx(`${rows.length} 台`, `${rows.length} nodes`)}</span>
    </div>
    {!rows.length ? <div className="hf-empty">{tx('没有匹配的历史故障', 'No matching history')}</div> :
      <div className="hf-scroll"><table className="hf-table hf-hits hf-memhits"><colgroup><col style={{ width: 235 }} /><col /><col style={{ width: 325 }} /></colgroup>
        <thead><tr><th>{tx('节点', 'Node')}</th><th>{tx('内存条与事件槽位', 'DIMMs and recorded slots')}</th><th>{tx('历史记录', 'History')}</th></tr></thead>
        <tbody>{rows.map(m => {
          const expanded = open === m.ip;
          const past = { ...m, ...m.history };
          return <Fragment key={m.ip}><tr>
            <td><b>{m.ip}</b><small>{m.host}</small>{m.hostname && m.hostname !== m.host && <small>{m.hostname}</small>}
              <button type="button" className="hf-link hf-detail-btn" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : m.ip)}>{expanded ? tx('收起详情', 'Hide detail') : tx('详情', 'Detail')}</button>
            </td>
            <td><DimmList m={past} tx={tx} history /></td><td><Facts items={historyFacts(m, tx)} /></td>
          </tr>{expanded && <tr className="hf-detail-row"><td colSpan={3}><MemDetail m={past} tx={tx} history /></td></tr>}</Fragment>;
        })}</tbody>
      </table></div>}
  </section>;
}

function EventLedger({ fleet, tx, kind }: { fleet: Fleet; tx: Tx; kind: 'memory' | 'disk' }) {
  const [q, setQ] = useState('');
  const [k, setK] = useState('');
  const needle = q.trim().toLowerCase();
  const all = (fleet.events || []).filter(e => e.type === kind);
  const rows = all.filter(e => (!k || e.kind === k) && (!needle || [e.ip, e.host, e.slot, e.sn, e.part].some(v => String(v || '').toLowerCase().includes(needle))));
  const kindText: Record<string, [string, string, Level]> = {
    ue: ['不可纠正 ECC', 'Uncorrectable ECC', 'critical'], disabled: ['内存条被禁用', 'DIMM disabled', 'critical'], ce: ['可纠正 ECC', 'Correctable ECC', 'attention'],
    replaced: ['换条', 'DIMM replaced', 'clear'], sel_clear: ['SEL 被清', 'SEL cleared', 'attention'],
    realloc: ['重映射扇区增加', 'Reallocated +', 'warning'], pending: ['待映射扇区增加', 'Pending +', 'critical'], media: ['介质错误增加', 'Media errors +', 'critical'], unc: ['不可纠正增加', 'Uncorrectable +', 'critical'],
    offunc: ['离线不可纠正增加', 'Offline uncorrectable +', 'critical'], errlog: ['NVMe 错误日志增加', 'NVMe error log +', 'attention'], crc: ['链路 CRC 增加', 'Link CRC +', 'attention'], timeout: ['命令超时增加', 'Command timeouts +', 'attention'],
  };
  const kinds = Array.from(new Set(all.map(e => e.kind)));
  const days = new Set(all.map(e => e.date)).size;
  const located = all.filter(e => e.mapped).length;
  if (!fleet.events) return <div className="hf-empty">{tx('该日快照没有事件台账（台账从 2026-11-24 起生成）', 'No ledger in this snapshot (ledger starts 2026-11-24)')}</div>;
  return <section className="hf-panel">
    {kind === 'memory' && <RtEvents tx={tx} />}
    <p className="hf-note">{kind === 'memory'
      ? tx(`近 30 天，按"节点 + 内存条 + 类型 + 日期"合并。不可纠正与禁用全部列出；可纠正只列当天新出现的。台账跨天累计，BMC 日志写满被覆盖后也不会丢。${all.length} 条，${located} 条已定位到 SN。`, `Last 30 days, merged per node + DIMM + type + day. ${all.length} rows, ${located} located to a serial.`)
      : tx(`近 30 天，SMART / RAID 错误计数比前一天增加的硬盘。${all.length} 条，涉及 ${days} 天。`, `Last 30 days, disks whose SMART / RAID error counters grew day over day. ${all.length} rows over ${days} days.`)}</p>
    <div className="hf-toolbar"><label className="hf-search"><Search size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={tx('节点、槽位、SN', 'Node, slot, SN')} /></label>
      <select value={k} onChange={e => setK(e.target.value)} aria-label={tx('类型', 'Type')}><option value="">{tx('全部类型', 'All types')}</option>{kinds.map(x => <option key={x} value={x}>{kindText[x] ? tx(kindText[x][0], kindText[x][1]) : x}</option>)}</select><span>{tx(`${rows.length} 条`, `${rows.length} rows`)}</span></div>
    {rows.length === 0 ? <div className="hf-empty"><ShieldAlert size={20} />{tx('近 30 天没有事件', 'No events in the last 30 days')}</div> :
    <div className="hf-scroll"><table className="hf-table hf-hits"><colgroup><col style={{ width: 104 }} /><col style={{ width: 150 }} /><col style={{ width: 190 }} /><col /><col style={{ width: 150 }} /><col style={{ width: 110 }} /></colgroup>
      <thead><tr><th>{tx('发生日期', 'Date')}</th><th>{tx('类型', 'Type')}</th><th>{tx('节点', 'Node')}</th><th>{kind === 'memory' ? tx('内存条（槽位 / SN / 规格）', 'DIMM (slot / SN / spec)') : tx('硬盘（槽位 / SN / 型号）', 'Disk (slot / SN / model)')}</th><th className="num">{kind === 'memory' ? tx('次数', 'Count') : tx('计数变化', 'Counter')}</th><th>{tx('首次看到', 'First seen')}</th></tr></thead>
      <tbody>{rows.map((e, i) => { const kt = kindText[e.kind]; return <tr key={`${e.ip}-${e.sn}-${e.kind}-${e.date}-${i}`}>
        <td><b>{e.date}</b>{e.time && <small>{e.time}</small>}</td>
        <td>{kt && kind === 'disk' ? <LevelTag level={kt[2]} tx={tx} /> : null}<small>{kt ? tx(kt[0], kt[1]) : e.kind}</small></td>
        <td><b>{e.ip}</b><small>{e.host}</small></td>
        <td>{e.kind === 'replaced' ? <div className="hf-ledger-part"><b>{e.slot || '—'}</b><span>SN <code>{e.sn}</code> → <code>{e.new_sn || '?'}</code></span><span>{[e.source, e.reason && tx(`原因 ${e.reason}`, `reason ${e.reason}`), e.basis && tx(`依据 ${e.basis}`, `basis ${e.basis}`), e.sn_match && e.sn_match !== 'unknown' && tx(`SN 核对 ${e.sn_match}`, `SN match ${e.sn_match}`)].filter(Boolean).join(' · ')}</span></div>
          : e.kind === 'sel_clear' ? <div className="hf-ledger-part"><b>{e.by === 'atlas' ? tx('Atlas 轮转', 'Atlas rotation') : tx('外部清空', 'Cleared externally')}</b><span className="muted">{tx(`来源 ${e.source}`, `seen via ${e.source}`)}</span></div>
          : e.mapped ? <div className="hf-ledger-part"><b>{e.slot}</b><span>SN <code>{e.sn}</code></span><span>{[e.part, e.size && (e.type === 'disk' ? capText(Number(e.size)) : e.size), e.source === 'redfish' && tx('厂商日志', 'vendor log')].filter(Boolean).join(' / ')}</span></div>
          : <div className="hf-ledger-part"><b>{e.slot || tx('未知槽位', 'Unknown slot')}</b><span className="muted">{tx('无法对应到具体内存条', 'Not resolvable to a DIMM')}</span></div>}</td>
        <td className="num">{e.type === 'disk' || e.kind === 'sel_clear' ? `${e.before ?? ''} → ${e.after ?? ''}` : <>{e.count}{e.new ? <small>{tx(`新增 ${e.new}`, `${e.new} new`)}</small> : null}{e.time_invalid ? <small>{tx('BMC 时间无效', 'invalid BMC time')}</small> : null}</>}</td>
        <td>{e.first_seen}</td></tr>; })}</tbody></table></div>}
  </section>;
}

function RtEvents({ tx }: { tx: Tx }) {
  const [rows, setRows] = useState<RtEvent[] | null>(null);
  const [meta, setMeta] = useState<{ enabled?: boolean; last_run?: string; last_error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/hardware/memory/rt-events?hours=48', { signal: controller.signal }).then(r => r.json())
      .then(body => { setRows(body.events || []); setMeta({ enabled: body.enabled, last_run: body.last_run, last_error: body.last_error }); })
      .catch(() => { if (!controller.signal.aborted) setRows([]); });
    return () => controller.abort();
  }, []);
  const text: Record<string, [string, string, Level]> = {
    ue_increase: ['不可纠正错误新增', 'New uncorrectable error', 'critical'], ce_burst_1h: ['1 小时 CE ≥50', '≥50 CE within 1h', 'warning'],
    sel_cleared: ['SEL 被清', 'SEL cleared', 'attention'], hw_corrupted_up: ['坏页增加', 'Bad pages increased', 'critical'], dimm_sensor_alarm: ['BMC 内存传感器告警', 'BMC DIMM sensor alarm', 'warning'],
  };
  if (rows === null) return null;
  const list = [...rows].reverse();
  return <div className="hf-rt">
    <p className="hf-note">{meta.enabled === false ? tx('近实时检测（MEM-RT）未启用。', 'Near-real-time detection (MEM-RT) is disabled.') : tx(`最近事件（近实时，每 5 分钟查一次监控，48 小时 ${rows.length} 条${meta.last_run ? `，最近一次 ${meta.last_run.slice(11, 16)}` : ''}${meta.last_error ? `，最近一次出错：${meta.last_error}` : ''}）。只读，不做处置；次日日采集会把对应记录写入下方台账。`, `Recent events (near-real-time, VictoriaMetrics every 5 min; ${rows.length} in 48 h). Read-only.`)}</p>
    {list.length > 0 && <div className="hf-scroll"><table className="hf-table hf-hits"><thead><tr><th>{tx('时间', 'Time')}</th><th>{tx('信号', 'Signal')}</th><th>{tx('节点', 'Node')}</th><th className="num">{tx('前 → 后', 'Before → after')}</th><th>{tx('说明', 'Detail')}</th></tr></thead>
      <tbody>{list.slice(0, 50).map((e, i) => { const t = text[e.signal]; return <tr key={`${e.time}-${e.ip}-${e.signal}-${i}`}><td><b>{e.time.slice(5, 16)}</b></td><td>{t ? <LevelTag level={t[2]} tx={tx} /> : null}<small>{t ? tx(t[0], t[1]) : e.signal}</small></td><td><b>{e.ip}</b></td><td className="num">{e.before} → {e.after}</td><td>{[e.detail, e.by && (e.by === 'atlas' ? tx('Atlas 轮转', 'Atlas rotation') : tx('外部', 'external'))].filter(Boolean).join(' · ')}</td></tr>; })}</tbody></table></div>}
  </div>;
}

function DiskTable({ fleet, tx }: { fleet: Fleet; tx: Tx }) {
  const [q, setQ] = useState('');
  const [proto, setProto] = useState('');
  const [level, setLevel] = useState('');
  const [sort, setSort] = useState('risk');
  const [page, setPage] = useState(0);
  const size = 50;
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = fleet.disks.filter(d => (!proto || d.proto === proto) && (!level || d.level === level) && (!needle || [d.ip, d.host, d.model, d.serial, d.fw].some(v => v.toLowerCase().includes(needle))));
    const key: Record<string, (d: Disk) => number> = { risk: d => rank[d.level] * 1000 + (d.wear || 0), wear: d => d.wear ?? -1, life: d => -(d.life_days ?? 1e9), temp: d => d.temp ?? -1, poh: d => d.poh ?? -1 };
    return list.sort((a, b) => key[sort](b) - key[sort](a) || a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  }, [fleet, q, proto, level, sort]);
  const visible = rows.slice(page * size, (page + 1) * size);
  return <section className="hf-panel">
    <div className="hf-toolbar"><label className="hf-search"><Search size={14} /><input value={q} onChange={e => { setQ(e.target.value); setPage(0); }} placeholder={tx('节点、型号、序列号', 'Node, model, serial')} /></label>
      <select value={proto} onChange={e => { setProto(e.target.value); setPage(0); }} aria-label={tx('协议', 'Protocol')}><option value="">{tx('全部协议', 'All protocols')}</option>{Object.entries(fleet.summary.disk.by_protocol).map(([p, n]) => <option key={p} value={p}>{p} ({n})</option>)}</select>
      <select value={level} onChange={e => { setLevel(e.target.value); setPage(0); }} aria-label={tx('等级', 'Level')}><option value="">{tx('全部等级', 'All levels')}</option><option value="critical">{tx('严重', 'Critical')}</option><option value="warning">{tx('警告', 'Warning')}</option><option value="attention">{tx('关注', 'Attention')}</option><option value="clear">{tx('未命中', 'Clear')}</option></select>
      <select value={sort} onChange={e => { setSort(e.target.value); setPage(0); }} aria-label={tx('排序', 'Sort')}><option value="risk">{tx('风险优先', 'Risk first')}</option><option value="wear">{tx('寿命消耗最高', 'Highest wear')}</option><option value="life">{tx('剩余寿命最短', 'Shortest remaining life')}</option><option value="temp">{tx('温度最高', 'Hottest')}</option><option value="poh">{tx('通电时间最长', 'Longest power-on')}</option></select>
      <IpListButton ips={rows.map(d => d.ip)} title={tx('全部磁盘（当前筛选）', 'All disks (current filter)')} tx={tx} />
    </div>
    <div className="hf-scroll"><table className="hf-table"><thead><tr><th>{tx('等级', 'Level')}</th><th>{tx('节点', 'Node')}</th><th>{tx('槽位 / 型号 / SN', 'Slot / model / SN')}</th><th className="num">{tx('容量', 'Size')}</th><th className="num">{tx('通电', 'Power-on')}</th><th className="num">{tx('温度', 'Temp')}</th><th className="num">{tx('寿命消耗', 'Wear')}</th><th className="num">{tx('估计剩余', 'Est. left')}</th><th>{tx('错误计数 / 日增量', 'Error counters / daily delta')}</th></tr></thead>
      <tbody>{visible.map(d => <tr key={`${d.ip}-${d.serial}-${d.dev}`}><td><LevelTag level={d.level} tx={tx} />{d.hits.map(h => <small key={h}>{ruleText(h, tx)}</small>)}</td><td><b>{d.ip}</b><small>{d.host}</small></td><td><b>{d.model || '—'}</b><small>{slotOf(d)} · {d.proto}{d.raid ? ` · RAID ${d.raid.state}` : ''}</small><small>SN {d.serial || '—'}</small></td><td className="num">{capText(d.cap_gb)}</td><td className="num">{d.poh !== null ? tx(`${Math.round(d.poh / 24)} 天`, `${Math.round(d.poh / 24)} d`) : '—'}</td><td className="num">{fmt(d.temp, '°C')}</td><td className="num"><span className="hf-wearcell"><i style={{ width: `${Math.min(100, d.wear ?? 0)}%` }} className={(d.wear ?? 0) >= 50 ? 'hot' : ''} />{fmt(d.wear, '%')}</span></td><td className="num">{lifeText(d.life_days, tx)}</td><td><code>{[d.proto === 'NVMe' ? `media ${fmt(d.media)} · spare ${fmt(d.spare, '%')} · errlog ${fmt(d.errlog)}` : `realloc ${fmt(d.realloc)} · pending ${fmt(d.pending)} · crc ${fmt(d.crc)}`, delta(d) && `Δ ${delta(d)}`].filter(Boolean).join('  ')}</code></td></tr>)}</tbody></table></div>
    <Pager total={rows.length} page={page} size={size} setPage={setPage} />
  </section>;
}

function MemoryTable({ fleet, tx }: { fleet: Fleet; tx: Tx }) {
  const [q, setQ] = useState('');
  const [level, setLevel] = useState('');
  const [page, setPage] = useState(0);
  const size = 50;
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return fleet.memory.filter(m => (!level || m.level === level) && (!needle || [m.ip, m.host, m.hostname || ''].some(v => v.toLowerCase().includes(needle))))
      .sort((a, b) => rank[b.level] - rank[a.level] || a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  }, [fleet, q, level]);
  const visible = rows.slice(page * size, (page + 1) * size);
  return <section className="hf-panel">
    <div className="hf-toolbar"><label className="hf-search"><Search size={14} /><input value={q} onChange={e => { setQ(e.target.value); setPage(0); }} placeholder={tx('节点 IP 或主机名', 'Node IP or hostname')} /></label><select value={level} onChange={e => { setLevel(e.target.value); setPage(0); }} aria-label={tx('等级', 'Level')}><option value="">{tx('全部等级', 'All levels')}</option><option value="critical">{tx('严重', 'Critical')}</option><option value="warning">{tx('警告', 'Warning')}</option><option value="clear">{tx('未命中', 'Clear')}</option></select><IpListButton ips={rows.map(m => m.ip)} title={tx('全部节点（当前筛选）', 'All nodes (current filter)')} tx={tx} /></div>
    <div className="hf-scroll"><table className="hf-table"><thead><tr><th>{tx('等级', 'Level')}</th><th>{tx('节点', 'Node')}</th><th className="num">{tx('内存', 'Memory')}</th><th className="num">{tx('历史 CE 7 天', 'Past CE 7d')}</th><th className="num">{tx('历史 CE 30 天', 'Past CE 30d')}</th><th className="num">{tx('历史 UE 30 天 / 累计', 'Past UE 30d / total')}</th><th className="num">{tx('已隔离坏页', 'Isolated pages')}</th><th className="num">{tx('内核日志 EDAC / MCE', 'Kernel log EDAC / MCE')}</th><th>{tx('涉及槽位', 'Slots named')}</th><th>{tx('可观测性', 'Observability')}</th></tr></thead>
      <tbody>{visible.map(m => <tr key={m.ip}><td><LevelTag level={m.level} tx={tx} />{m.hits.map(h => <small key={h}>{ruleText(h, tx, m.disabled_now)}</small>)}</td><td><b>{m.ip}</b><small>{m.host}</small>{m.hostname && m.hostname !== m.host && <small>{m.hostname}</small>}</td><td className="num">{m.dimms ? `${m.dimms} × · ${m.mem_gb} GB` : '—'}{m.presence?.some(p => p.code === 'mem_s4_config') && <SpeedCompare m={m} tx={tx} compact />}</td><td className="num">{fmt(m.ce_7d ?? 0)}</td><td className="num">{fmt(m.ce_30d ?? 0)}</td><td className="num">{m.ue_30d || 0} / {m.ue_total || 0}{m.ue_last && <small>{m.ue_last}</small>}</td><td className="num">{m.hw_corrupted_kb === null ? '—' : `${m.hw_corrupted_kb} kB`}</td><td className="num">{m.edac} / {m.mce}<small>EDAC · {edacSnapshot(m, tx)}</small>{m.mem_offline ? <small>offline {m.mem_offline}</small> : null}</td><td>{m.dimm_issues?.length ? m.dimm_issues.slice(0, 3).map((e, i) => <small key={i}>{e.mapped ? `${dimmSlot(e, tx)} · SN ${e.sn}` : dimmSlot(e, tx)}</small>) : '—'}</td><td><ObsTag o={m.observability} tx={tx} /></td></tr>)}</tbody></table></div>
    <Pager total={rows.length} page={page} size={size} setPage={setPage} />
  </section>;
}

function Coverage({ fleet, tx, filter: status, setFilter }: { fleet: Fleet; tx: Tx; filter: string; setFilter: (v: string) => void }) {
  const [page, setPage] = useState(0);
  const setStatus = (v: string) => { setFilter(v); setPage(0); };
  const size = 50;
  const shown = (f: string[]) => f.filter(k => k !== 'smartd_active');
  const followup = Object.entries(fleet.coverage.followup).filter(([k]) => k !== 'smartd_active');
  const rows = fleet.nodes.filter(n => status === 'failed' ? !(n.status === 'ok' || n.status.startsWith('partial')) : status === 'issues' ? shown(n.followup).length > 0 : status.startsWith('follow:') ? n.followup.includes(status.slice(7)) : n.status === status);
  const filterLabel = status === 'failed' ? tx('未采集节点', 'Uncollected nodes') : status === 'issues' ? tx('有待处理项的节点', 'Nodes with follow-ups') : status === 'excluded' ? tx('已移出范围', 'Out of scope') : status.startsWith('follow:') ? followText(status.slice(7), tx) : statusText(status, tx);
  const vmKnown = fleet.nodes.some(n => n.node_exporter !== undefined);
  const excluded = fleet.excluded_nodes || [];
  return <section className="hf-panel">
    <div className="hf-follow">{followup.sort((a, b) => b[1] - a[1]).map(([k, n]) => <button type="button" key={k} className={status === `follow:${k}` ? 'active' : ''} onClick={() => setStatus(status === `follow:${k}` ? 'issues' : `follow:${k}`)} title={tx('查看这些节点', 'Show these nodes')}><b>{n}</b><span>{followText(k, tx)}</span></button>)}</div>
    <div className="hf-toolbar"><select value={status} onChange={e => setStatus(e.target.value)} aria-label={tx('节点筛选', 'Node filter')}><option value="failed">{tx('未采集节点', 'Uncollected nodes')}</option><option value="issues">{tx('有待处理项的节点', 'Nodes with follow-ups')}</option>{followup.map(([k, n]) => <option key={k} value={`follow:${k}`}>{tx('待处理：', 'Follow-up: ')}{followText(k, tx)} ({n})</option>)}{Object.keys(fleet.coverage.by_status).map(s => <option key={s} value={s}>{statusText(s, tx)} ({fleet.coverage.by_status[s]})</option>)}{excluded.length > 0 && <option value="excluded">{tx(`已移出范围 (${excluded.length})`, `Out of scope (${excluded.length})`)}</option>}</select><span>{tx(`${status === 'excluded' ? excluded.length : rows.length} 个节点`, `${status === 'excluded' ? excluded.length : rows.length} nodes`)}</span><IpListButton ips={status === 'excluded' ? excluded.map(n => n.ip) : rows.map(n => n.ip)} title={filterLabel} tx={tx} /></div>
    {status === 'excluded' ? <><div className="hf-scroll"><table className="hf-table"><thead><tr><th>{tx('节点', 'Node')}</th><th>{tx('类型', 'Kind')}</th><th>{tx('移出原因', 'Reason')}</th></tr></thead>
      <tbody>{excluded.slice(page * size, (page + 1) * size).map(n => <tr key={n.ip}><td><b>{n.ip}</b><small>{n.host}</small></td><td>{n.kind === 'gpu_node' ? 'GPU' : 'CPU'}</td><td>{n.reason}</td></tr>)}</tbody></table></div>
      <Pager total={excluded.length} page={page} size={size} setPage={setPage} /></>
    : rows.length === 0 ? <div className="hf-empty"><ServerCrash size={20} />{tx('没有节点', 'No nodes')}</div> : <>
    <div className="hf-scroll"><table className="hf-table"><thead><tr><th>{tx('节点', 'Node')}</th><th>{tx('类型', 'Kind')}</th><th>{tx('采集状态', 'Collection')}</th>{vmKnown && <th>{tx('VM 监控', 'In VM')}</th>}<th>{tx('待处理 / 缺项', 'Follow-ups / gaps')}</th></tr></thead>
      <tbody>{rows.slice(page * size, (page + 1) * size).map(n => <tr key={n.ip}><td><b>{n.ip}</b><small>{n.host}</small></td><td>{n.kind === 'gpu_node' ? 'GPU' : 'CPU'}</td><td><span className={`hf-st hf-st-${n.status}`}>{statusText(n.status, tx)}</span></td>{vmKnown && <td>{n.node_exporter === true ? tx('在线', 'Up') : n.node_exporter === false ? tx('在册但 down', 'Down') : tx('仅 IPMI', 'IPMI only')}</td>}<td>{shown(n.followup).map(f => <span key={f} className="hf-rule">{followText(f, tx)}</span>)}{n.flags.length > 0 && <small><code>{n.flags.join(', ')}</code></small>}</td></tr>)}</tbody></table></div>
    <Pager total={rows.length} page={page} size={size} setPage={setPage} /></>}
  </section>;
}
