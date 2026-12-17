import { useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Copy, Eraser, Search } from 'lucide-react';
import './OpsTools.css';

// 运维工具 / 信息查询 (2026-12-02): read-only lookups over POST /api/v1/tools/lookup.
// Batch input is one item per line; the output keeps the input order, one line per input, so it can be pasted
// next to the input column in a spreadsheet. Misses keep their line (placeholder) instead of shifting rows.
type Tx = (zh: string, en: string) => string;
type Mode = 'hostname_to_os_ip' | 'os_ip_to_bmc_ip';
type Result = { input: string; status: 'ok' | 'not_found' | 'ambiguous' | 'invalid'; values: string[]; sources?: string[]; resolved_ip?: string };
type Response = { results: Result[]; summary: Record<string, number>; index: { monitoring: string; hostnames: number; bmc_mappings: number; built_at: string } };

const MAX_LINES = 5000;

const modes = (tx: Tx): { id: Mode; label: string; from: string; to: string; placeholder: string }[] => [
  { id: 'hostname_to_os_ip', label: tx('系统主机名 → OS IP', 'Hostname → OS IP'), from: tx('系统主机名', 'Hostname'), to: 'OS IP', placeholder: 'demo-cpu01\ndemo-cpu02\ndemo-cpu03' },
  { id: 'os_ip_to_bmc_ip', label: tx('OS IP → BMC IP', 'OS IP → BMC IP'), from: 'OS IP', to: 'BMC IP', placeholder: '192.0.2.20\n192.0.2.21\n192.0.2.22' },
];

const sourceText = (s: string, tx: Tx) => ({
  node_exporter: tx('监控 node_exporter', 'node_exporter'), ipmi_exporter: tx('监控 ipmi_exporter', 'ipmi_exporter'),
  atlas_node: tx('Atlas 节点表', 'Atlas nodes'), asset_ops_host: tx('资产 运维主机', 'Asset ops_host'),
  asset_machine: tx('资产 机器台账', 'Asset machine'), ipmi_target: tx('IPMI 采集目标', 'IPMI target'),
}[s] || s);

async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return; }
  // plain-HTTP deployments have no async clipboard: copy through a selected textarea
  const area = Object.assign(document.createElement('textarea'), { value: text });
  area.style.position = 'fixed'; area.style.opacity = '0'; document.body.appendChild(area);
  area.select(); document.execCommand('copy');
  area.remove();
}

function CopyButton({ text, tx, label, primary }: { text: string; tx: Tx; label?: string; primary?: boolean }) {
  const [done, setDone] = useState(false);
  return <button type="button" className={`ot-btn${primary ? ' primary' : ''}`} disabled={!text} onClick={() => { void copyText(text).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1500); }); }}>
    {done ? <Check size={14} /> : <Copy size={14} />}{done ? tx('已复制', 'Copied') : label || tx('复制', 'Copy')}
  </button>;
}

export default function OpsTools({ tx, view }: { tx: Tx; view?: string }) {
  if (view && view !== 'lookup') return null;
  return <InfoLookup tx={tx} />;
}

function InfoLookup({ tx }: { tx: Tx }) {
  const all = modes(tx);
  const [mode, setMode] = useState<Mode>('os_ip_to_bmc_ip');
  const [batch, setBatch] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [token, setToken] = useState('');
  const [invalid, setInvalid] = useState(false);
  const openToken = () => { setInvalid(false); setToken(''); dialog.current?.showModal(); };
  const batchAccess = async (submit = false) => {
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/v1/tools/lookup/batch-access', submit
        ? { method: 'POST', headers: { 'X-Atlas-Lookup-Token': token }, cache: 'no-store' }
        : { cache: 'no-store' });
      if (r.status === 401) {
        if (submit) { setInvalid(true); setToken(''); } else openToken();
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      dialog.current?.close(); setToken(''); setBatch(true); setRes(null);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const [single, setSingle] = useState('');
  const [text, setText] = useState('');
  const [missing, setMissing] = useState<'dash' | 'blank' | 'keep'>('dash');
  const [res, setRes] = useState<Response | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const m = all.find(x => x.id === mode)!;

  const lines = useMemo(() => (batch ? text : single).split(/\r?\n/).map(s => s.trim()).filter(Boolean), [batch, text, single]);
  const run = async () => {
    if (!lines.length) return;
    if (lines.length > MAX_LINES) { setError(tx(`一次最多 ${MAX_LINES} 行`, `At most ${MAX_LINES} lines`)); return; }
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/v1/tools/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, batch, items: lines }), signal: AbortSignal.timeout(60000) });
      const body = await r.json().catch(() => ({}));
      if (r.status === 401 && batch) { setBatch(false); setRes(null); openToken(); return; }
      if (!r.ok) throw new Error(body?.error?.message || `HTTP ${r.status}`);
      setRes(body.data);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setRes(null); } finally { setBusy(false); }
  };
  const switchMode = (id: Mode) => { setMode(id); setRes(null); setError(''); };

  const results = res?.results || [];
  const outLine = (r: Result) => r.status === 'ok' ? r.values[0] : r.status === 'ambiguous' ? r.values.join(',')
    : missing === 'blank' ? '' : missing === 'keep' ? `${r.input} ${tx('未找到', 'not found')}` : '-';
  const output = results.map(outLine).join('\n');
  const pairs = results.map(r => `${r.input}\t${outLine(r)}`).join('\n');
  const hits = results.filter(r => r.status === 'ok' || r.status === 'ambiguous').map(r => r.values.join(',')).join('\n');
  const misses = results.filter(r => r.status === 'not_found' || r.status === 'invalid').map(r => r.input).join('\n');
  const statusText = (s: Result['status']) => ({ ok: tx('命中', 'Found'), not_found: tx('未找到', 'Not found'), ambiguous: tx('多个结果', 'Ambiguous'), invalid: tx('输入无效', 'Invalid') }[s]);
  const s = res?.summary || {};

  return <div className="ot">
    <dialog ref={dialog} className="ot-token" aria-labelledby="lookup-token-title" onCancel={e => { if (busy) e.preventDefault(); }} onClose={() => setToken('')}>
      <form onSubmit={e => { e.preventDefault(); void batchAccess(true); }}>
        <label id="lookup-token-title" htmlFor="lookup-token">{tx('请输入接口 Token', 'Enter API Token')}</label>
        <input id="lookup-token" type="password" value={token} autoComplete="off" onChange={e => setToken(e.target.value)} required />
        {invalid && <span role="alert">{tx('Token 无效', 'Invalid token')}</span>}
        <div><button className="ot-btn" type="button" disabled={busy} onClick={() => dialog.current?.close()}>{tx('取消', 'Cancel')}</button>
        <button className="ot-btn primary" disabled={busy || !token}>{tx('确认', 'Confirm')}</button></div>
      </form>
    </dialog>
    <section className="ot-panel">
      <div className="ot-head"><div><h2>{tx('信息查询', 'Info lookup')}</h2></div></div>
      <div className="ot-controls">
        <div className="ot-seg" role="tablist" aria-label={tx('查询类型', 'Lookup type')}>{all.map(x => <button key={x.id} type="button" role="tab" aria-selected={mode === x.id} className={mode === x.id ? 'active' : ''} onClick={() => switchMode(x.id)}>{x.label}</button>)}</div>
        <div className="ot-seg small" role="tablist" aria-label={tx('单条 / 批量', 'Single / batch')}>
          <button type="button" className={!batch ? 'active' : ''} disabled={busy} onClick={() => { setBatch(false); setRes(null); }}>{tx('单条', 'Single')}</button>
          <button type="button" className={batch ? 'active' : ''} disabled={busy} onClick={() => { if (!batch) void batchAccess(); }}>{tx('批量', 'Batch')}</button>
        </div>
      </div>

      {!batch ? <form className="ot-single" onSubmit={e => { e.preventDefault(); void run(); }}>
        <input value={single} onChange={e => setSingle(e.target.value)} placeholder={m.placeholder.split('\n')[0]} spellCheck={false} autoFocus aria-label={m.from} />
        <button type="submit" className="ot-btn primary" disabled={busy || !lines.length}><Search size={14} />{busy ? tx('查询中…', 'Looking up…') : tx('查询', 'Look up')}</button>
      </form> : <>
        <div className="ot-io">
          <label className="ot-col"><span>{tx(`输入：${m.from}，一行一个`, `Input: ${m.from}, one per line`)}<small>{lines.length ? tx(`${lines.length} 行`, `${lines.length} lines`) : ''}</small></span>
            <textarea value={text} onChange={e => setText(e.target.value)} placeholder={m.placeholder} spellCheck={false} rows={12} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void run(); }} /></label>
          <div className="ot-mid"><ArrowRight size={18} /></div>
          <label className="ot-col"><span>{tx(`结果：${m.to}，与输入逐行对应`, `Result: ${m.to}, line by line`)}<small>{results.length ? tx(`${results.length} 行`, `${results.length} lines`) : ''}</small></span>
            <textarea readOnly value={output} rows={12} spellCheck={false} onFocus={e => e.currentTarget.select()} placeholder={tx('查询后在这里显示', 'Results appear here')} /></label>
        </div>
        <div className="ot-actions">
          <button type="button" className="ot-btn primary" disabled={busy || !lines.length} onClick={() => void run()}><Search size={14} />{busy ? tx('查询中…', 'Looking up…') : tx('查询（⌘/Ctrl + Enter）', 'Look up (⌘/Ctrl+Enter)')}</button>
          <button type="button" className="ot-btn" disabled={!text} onClick={() => { setText(''); setRes(null); }}><Eraser size={14} />{tx('清空', 'Clear')}</button>
          <label className="ot-opt">{tx('未找到的行', 'Missing lines')}
            <select value={missing} onChange={e => setMissing(e.target.value as typeof missing)}>
              <option value="dash">{tx('显示 -', 'show -')}</option><option value="blank">{tx('留空行', 'blank line')}</option><option value="keep">{tx('输入 + 未找到', 'input + not found')}</option>
            </select></label>
          <span className="ot-spacer" />
          <CopyButton text={output} tx={tx} label={tx('一键复制结果', 'Copy results')} primary />
          <CopyButton text={pairs} tx={tx} label={tx('复制 输入⇥结果', 'Copy input⇥result')} />
          <CopyButton text={hits} tx={tx} label={tx('只复制命中', 'Copy hits only')} />
          <CopyButton text={misses} tx={tx} label={tx('复制未找到', 'Copy misses')} />
        </div>
      </>}
      {error && <p className="ot-error">{tx('查询失败：', 'Lookup failed: ')}{error}</p>}
    </section>

    {res && <section className="ot-panel">
      <div className="ot-summary">
        <span className="ok">{tx('命中', 'Found')} <b>{s.ok || 0}</b></span>
        <span className="warn">{tx('多个结果', 'Ambiguous')} <b>{s.ambiguous || 0}</b></span>
        <span className="bad">{tx('未找到', 'Not found')} <b>{(s.not_found || 0) + (s.invalid || 0)}</b></span>
        <small>{res.index.monitoring === 'ok' ? tx('监控源正常', 'monitoring ok') : tx(`监控源不可用，仅用 Atlas 资产表（${res.index.monitoring}）`, `monitoring unavailable, Atlas tables only (${res.index.monitoring})`)} · {tx(`索引 ${res.index.hostnames} 个主机名 / ${res.index.bmc_mappings} 个 BMC 对应`, `index ${res.index.hostnames} hostnames / ${res.index.bmc_mappings} BMC mappings`)}</small>
      </div>
      <div className="ot-scroll"><table className="ot-table"><thead><tr><th className="num">#</th><th>{m.from}</th><th>{m.to}</th><th>{tx('状态', 'Status')}</th><th>{tx('来源', 'Source')}</th><th /></tr></thead>
        <tbody>{results.map((r, i) => <tr key={`${r.input}-${i}`} className={r.status}>
          <td className="num">{i + 1}</td><td><code>{r.input}</code>{r.resolved_ip && <small>{tx(` → OS IP ${r.resolved_ip}`, ` → OS IP ${r.resolved_ip}`)}</small>}</td>
          <td>{r.values.length ? r.values.map(v => <code key={v}>{v}</code>) : <span className="muted">—</span>}</td>
          <td><span className={`ot-tag ${r.status}`}>{statusText(r.status)}</span></td>
          <td className="muted">{(r.sources || []).map(x => sourceText(x, tx)).join('、') || (r.status === 'invalid' ? tx('不是 IP，也不是已知主机名', 'neither an IP nor a known hostname') : '—')}</td>
          <td>{r.values.length > 0 && <CopyButton text={r.values.join(',')} tx={tx} />}</td>
        </tr>)}</tbody></table></div>
      {(s.ambiguous || 0) > 0 && <p className="ot-note">{tx('多个结果：同一个主机名在资产表 / 监控里对应多个 IP（例如重名的 ubuntu），结果栏用逗号列出全部，请人工确认。', 'Ambiguous: the name maps to several IPs (e.g. duplicate "ubuntu"); all are listed comma-separated.')}</p>}
    </section>}
  </div>;
}
