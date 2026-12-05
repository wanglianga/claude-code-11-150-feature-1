import { useRef, useState } from 'react';
import type { Workbench } from '../core/workbench';
import type { SymmetryController } from '../core/symmetry-store';
import { runSymmetryChecks, type SymmetryCheckerReport } from '../core/symmetry-check';
import { quotientNeighborCount } from '../core/symmetry';
import { downloadTextFile } from '../core/codec';
import { ruleCode } from '../core/rule';
import { countLive } from '../core/patterns';
import {
  IconSymmetry, IconTarget, IconPlay, IconPause, IconStep, IconBack, IconFirst, IconLast,
  IconStop, IconDownload, IconUpload, IconFlask, IconCheck, IconCross, IconLayers,
  IconOrbit, IconGrid, IconRefresh,
} from './icons';

interface SymmetryPanelProps {
  wb: Workbench;
  sym: SymmetryController;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  pausePlayback: () => void;
  /** 进入画布点选代表模式（App 同时把工具切到「检视」以走点按流程）。 */
  onStartPick: () => void;
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  off: { text: '未启用', cls: 'badge-dead' },
  ineligible: { text: '非环面 · 撤资格', cls: 'badge-die' },
  ready: { text: '计划就绪', cls: 'badge-survive' },
  running: { text: '运行中', cls: 'badge-birth' },
  paused: { text: '已暂停', cls: 'badge-initial' },
  aborted: { text: '已中止', cls: 'badge-die' },
};

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9一-龥]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'symmetry';
}

function Stat({ label, value, title }: { label: string; value: React.ReactNode; title?: string }) {
  return (
    <div className="sym-stat" title={title}>
      <div className="sym-stat-value mono">{value}</div>
      <div className="sym-stat-label">{label}</div>
    </div>
  );
}

function SectionTitle({ icon, children, extra }: { icon?: React.ReactNode; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="sym-section-title">
      <h4>{icon}{children}</h4>
      {extra}
    </div>
  );
}

export function SymmetryPanel({ wb, sym, notify, pausePlayback, onStartPick }: SymmetryPanelProps) {
  const run = wb.activeRun;
  const cfg = run.config;
  const eligible = cfg.boundary === 'torus';
  const sess = sym.session;
  const plan = sess?.plan ?? null;
  const proof = plan?.proof ?? null;
  const repId = sym.selectedRepId;

  const [checking, setChecking] = useState(false);
  const [checkReport, setCheckReport] = useState<SymmetryCheckerReport | null>(null);
  const [checkProgress, setCheckProgress] = useState('');
  const [bulkTarget, setBulkTarget] = useState('1000');
  const [repInput, setRepInput] = useState('0');
  const [speed, setSpeedState] = useState(12);
  const [armOrbit, setArmOrbit] = useState<0 | 1 | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const status = STATUS_LABEL[sym.status] ?? STATUS_LABEL.off;
  const W = cfg.width;
  const H = cfg.height;
  const N = W * H;

  const fullLiveCurrent = sess
    ? (() => {
        let n = 0;
        for (let k = 0; k < sess.plan.repCount; k++) n += sess.q[k] * sess.plan.repOrbitSize[k];
        return n;
      })()
    : 0;
  const repLiveCurrent = sess ? [...sess.q].reduce((a, b) => a + b, 0) : 0;
  const neighborN = sess && repId >= 0 ? quotientNeighborCount(sess.q, sess.plan, repId) : null;
  const orbitCells = sym.selectedOrbitCells();

  const runChecker = async () => {
    if (checking) return;
    setChecking(true);
    setCheckReport(null);
    try {
      const report = await runSymmetryChecks((done, total, current) => setCheckProgress(`[${done}/${total}] ${current}`));
      setCheckReport(report);
      notify(report.allPassed ? 'success' : 'error',
        report.allPassed ? `对称独立检查器 ${report.checks.length}/${report.checks.length} 子项全部通过` : '对称检查存在失败子项，见面板');
    } catch (err) {
      notify('error', `对称检查运行异常：${(err as Error).message}`);
    } finally {
      setChecking(false);
      setCheckProgress('');
    }
  };

  const doExport = () => {
    const json = sym.exportJson(run.name);
    if (!json || !sess) {
      notify('error', '当前没有可导出的对称运行');
      return;
    }
    const filename = `symmetry_${slugify(run.name)}_R${sess.plan.repCount}_gen${sess.cursor}.json`;
    downloadTextFile(filename, json);
    notify('success', `已导出对称 JSON：完整初态 + 生成元 + 轨道/轴周期 + 第 ${sess.cursor} 代商历史（${(json.length / 1024).toFixed(1)} KB）`);
  };

  const doImportFile = async (file: File) => {
    const text = await file.text();
    pausePlayback();
    const res = sym.importJson(text, wb);
    if (res.ok) notify('success', '对称 JSON 重载成功：证明交叉核对通过，已恢复商游标并对齐主画布');
    else notify('error', res.error ?? '对称 JSON 导入失败');
  };

  const applyBoundaryTorus = () => {
    pausePlayback();
    wb.applyConfig({ boundary: 'torus' });
    sym.sync(wb);
    notify('info', '已切换到环面边界并建立新运行；对称压缩仅在环面下可用');
  };

  const loadSample = (kind: 'diag' | 'alive' | 'empty') => {
    pausePlayback();
    if (kind === 'diag') {
      sym.loadDiagonalSample(wb);
      notify('success', '已载入 64×64 斜向样例 (x−y mod 8=0)：全平移商 8 代表（轴矩形路线需 64 代表）');
    } else if (kind === 'alive') {
      sym.loadAllAliveSample(wb);
      notify('success', '已载入 16×16 全活环面：商仅 1 代表但保留 8 次活邻贡献');
    } else {
      sym.loadEmptyB0Sample(wb);
      notify('success', '已载入 16×16 全空 + B0/S∅：单代表也能出生');
    }
  };

  const startPick = () => {
    onStartPick();
    sym.setPicking(true);
  };

  const locateRep = () => {
    const k = Number.parseInt(repInput, 10);
    if (!Number.isInteger(k) || !sess || k < 0 || k >= sess.plan.repCount) {
      notify('error', `代表 id 必须是 0..${sess?.plan.repCount ? sess.plan.repCount - 1 : 0} 的整数`);
      return;
    }
    sym.selectRep(k);
  };

  const doOrbitEdit = (value: 0 | 1) => {
    if (repId < 0 || !sess) return;
    if (armOrbit !== value) {
      setArmOrbit(value);
      return;
    }
    const count = orbitCells.length;
    const ok = sym.editOrbit(wb, repId, value);
    if (ok) notify('success', `已把代表 #${repId} 的整个轨道 ${count} 格设为${value ? '活' : '死'}，并生成新初态分支重建商`);
    setArmOrbit(null);
  };

  const doSingleCellEdit = () => {
    const cell = sym.selectedCell;
    if (!cell) {
      notify('error', '请先在画布点选或输入代表 id 定位');
      return;
    }
    const ok = sym.editSingleCell(wb, cell);
    if (ok) notify('success', `已单格修改 (${cell.x},${cell.y})：平铺被破坏，旧商运行已停止并按新初态重建`);
  };

  const runBulk = () => {
    const n = Number.parseInt(bulkTarget, 10);
    if (!Number.isInteger(n) || n < 1 || n > 100000) {
      notify('error', '运行代数必须是 1..100000 的整数');
      return;
    }
    void sym.runToGenerations(n);
  };

  return (
    <div className="sym-panel">
      {/* 状态与启用 */}
      <section className="sym-card">
        <div className="sym-head">
          <div className="sym-title">
            <IconSymmetry width={17} height={17} />
            <strong>环面对称压缩运行</strong>
          </div>
          <span className={`badge ${status.cls}`}>{status.text}</span>
        </div>
        <p className="sym-lead">
          只接<b>基础环面模式</b>；完整初态始终是用户原始画布。检出保持平移子群与格轨道后，
          只演化少量代表，随时按轨道表展开检查整张世界，<b>压缩不改变任何一格的下一代</b>。
        </p>

        {!eligible && (
          <div className="sym-ineligible">
            <div className="small">当前活动运行是 <b>{cfg.boundary === 'fixed0' ? '固定域外 0' : cfg.boundary}</b>
              （{W}×{H} · {ruleCode(cfg.rule)}）。固定零边界没有平移商，对称压缩不适用、资格已撤销。</div>
            <button className="btn btn-primary btn-block" onClick={applyBoundaryTorus}>切换到「环面模宽高」并建立新运行</button>
          </div>
        )}

        <div className="sym-actions-row">
          {!sym.enabled ? (
            <button className="btn btn-primary" onClick={() => { sym.setEnabled(true, wb); if (eligible) notify('info', '已启用环面对称压缩，正在检出平移对称…'); }}>
              <IconSymmetry width={15} height={15} /> 启用对称压缩
            </button>
          ) : (
            <button className="btn" onClick={() => { sym.setEnabled(false); notify('info', '已停用对称压缩，画布恢复普通全域视图'); }}>
              停用对称压缩
            </button>
          )}
          {sess && (
            <button className="btn btn-mini" title="对当前活动运行的原始初态重新逐格核证" onClick={() => { sym.reverify(wb); notify('info', '已重新逐格核证对称证明'); }}>
              <IconRefresh width={13} height={13} /> 重新核证
            </button>
          )}
        </div>

        <div className="sym-sample-row">
          <span className="small muted">题目样例：</span>
          <button className="btn btn-mini" onClick={() => loadSample('diag')} title="64×64，当 x-y mod 8 = 0 时活；轴周期 8/8、矩形块 64 代表，全平移商仅 8 代表">
            <IconGrid width={13} height={13} /> 斜向 64²
          </button>
          <button className="btn btn-mini" onClick={() => loadSample('alive')} title="16×16 全活环面：商一代表，8 个邻槽全部映射到它，权重 8">全活一代表</button>
          <button className="btn btn-mini" onClick={() => loadSample('empty')} title="16×16 全空 + B0/S∅：唯一代表也能出生">全空 B0</button>
        </div>

        {sym.notice && eligible && <div className="sym-notice">{sym.notice}</div>}
        {sym.lastError && <div className="sym-error">{sym.lastError}</div>}
      </section>

      {sym.enabled && eligible && !sess && (
        <section className="sym-card">
          <p className="muted small">会话尚未建立。</p>
          <button className="btn btn-primary btn-block" onClick={() => sym.sync(wb)}>建立对称商计划</button>
        </section>
      )}

      {sess && plan && proof && (
        <>
          {/* 对称证明与证据 */}
          <section className="sym-card">
            <SectionTitle icon={<IconOrbit width={15} height={15} />}>对称证明（可核见证）</SectionTitle>
            <div className="sym-stat-grid">
              <Stat label="域 / 边界" value={`${W}×${H} 环`} />
              <Stat label="初态活格" value={countLive(plan.initial).toLocaleString()} />
              <Stat label="最小轴周期 px×py" value={`${proof.periodX}×${proof.periodY}`} title="整除宽/高的最小保持纯横/纵平移；矩形基本块按模展开" />
              <Stat label="轴矩形块代表" value={proof.axisBlockReps.toLocaleString()} title="px*py（轴路线代表数，不消斜向冗余）" />
              <Stat label="全平移轨道代表 R" value={plan.repCount.toLocaleString()} title="全部保持二维平移的格轨道，行优先最小代表" />
              <Stat label="保持子群 |G|" value={proof.subgroupSize.toLocaleString()} />
              <Stat label="每轨道格数" value={proof.orbitSize.toLocaleString()} />
              <Stat label="压缩比 N/R" value={`${(N / plan.repCount).toFixed(1)}×`} />
            </div>
            <div className="sym-gen-row">
              <span className="small muted">所选平移生成元：</span>
              {proof.generators.map(([gx, gy], i) => (
                <code key={i} className="sym-gen-chip" title={`生成元 ${i + 1}：平移 (${gx},${gy})；其闭包即全部 ${proof.subgroupSize} 个保持平移`}>
                  ({gx}, {gy})
                </code>
              ))}
            </div>
            <div className="sym-witness-line small">
              实际逐格比较：检验候选平移 <b>{proof.candidatesTested}</b> 个、累计比较 <b>{proof.cellComparisons.toLocaleString()}</b> 格次；
              轴块展开回查差异 <b className={proof.axisTilingMismatches === 0 ? 'sym-ok' : 'sym-bad'}>{proof.axisTilingMismatches}</b>；
              轨道初值不一致 <b className={proof.orbitUniformMismatches === 0 ? 'sym-ok' : 'sym-bad'}>{proof.orbitUniformMismatches}</b>。
            </div>
            <details className="sym-witness-details">
              <summary>关键平移逐格比较见证（{proof.witnesses.length} 条，完整全域比对）</summary>
              <table className="sym-table">
                <thead><tr><th>平移 (dx,dy)</th><th>保持</th><th>比较格数</th><th>不一致</th></tr></thead>
                <tbody>
                  {proof.witnesses.map((w, i) => (
                    <tr key={i}>
                      <td className="mono">({w.dx}, {w.dy}){w.dx === W ? ' ≡(0,0)' : ''}{w.dy === H ? ' ≡(0,0)' : ''}</td>
                      <td>{w.preserved ? <span className="sym-ok">是 ✓</span> : <span className="sym-bad">否 ✗</span>}</td>
                      <td className="mono">{w.cellsCompared.toLocaleString()}</td>
                      <td className="mono">{w.mismatches}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
            <div className="sym-bytes small">
              映射/邻接字节：完整初态 <b>{fmtBytes(plan.bytes.fullGrid)}</b> · 商状态 <b>{fmtBytes(plan.bytes.quotientState)}</b> ·
              格→代表表 <b>{fmtBytes(plan.bytes.cellRepTable)}</b> · 八邻槽表 <b>{fmtBytes(plan.bytes.adjSlotTable)}</b> ·
              子群表 <b>{fmtBytes(plan.bytes.subgroupTable)}</b>；每代展开绘制 RGBA <b>{fmtBytes(plan.bytes.expansionRgbaPerFrame)}</b>。
            </div>
          </section>

          {/* 视图联动 */}
          <section className="sym-card">
            <SectionTitle icon={<IconLayers width={15} height={15} />}>画布联动着色</SectionTitle>
            <div className="sym-mode-row" role="group" aria-label="对称视图模式">
              {([
                ['full', '完整画布', <IconGrid key="g" width={14} height={14} />],
                ['orbit', '轨道着色', <IconOrbit key="o" width={14} height={14} />],
                ['block', '基本块着色', <IconLayers key="b" width={14} height={14} />],
              ] as Array<[SymmetryController['viewMode'], string, React.ReactNode]>).map(([mode, label, icon]) => (
                <button
                  key={mode}
                  className={`btn btn-mini sym-mode-btn ${sym.viewMode === mode ? 'btn-primary' : ''}`}
                  onClick={() => sym.setViewMode(mode)}
                  title={
                    mode === 'full' ? '按当前商代展开回完整世界，活/死原色 + 选中轨道琥珀高亮'
                    : mode === 'orbit' ? '每个平移轨道一种稳定颜色（活轨道亮、死轨道暗），青点为代表'
                    : '按 px×py 轴周期基本块的平铺块着色，天蓝虚线框为左上基本块'
                  }
                >
                  {icon} {label}
                </button>
              ))}
            </div>
            <p className="muted small">中央画布始终显示<b>当前商游标代展开的完整世界</b>；三种着色只改变叠加配色，不改变任何格值。</p>
          </section>

          {/* 代表选择与八邻权重 */}
          <section className="sym-card">
            <SectionTitle
              icon={<IconTarget width={15} height={15} />}
              extra={
                <button className={`btn btn-mini ${sym.picking ? 'btn-danger' : ''}`} onClick={startPick}>
                  <IconTarget width={13} height={13} /> {sym.picking ? '点选模式中…点击画布' : '画布点选代表'}
                </button>
              }
            >
              代表判格与八邻权重
            </SectionTitle>
            <div className="sym-rep-locate">
              <label className="small muted">代表 #</label>
              <input
                className="input mono"
                type="number"
                min={0}
                max={plan.repCount - 1}
                value={repInput}
                onChange={(e) => setRepInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') locateRep(); }}
              />
              <button className="btn btn-mini btn-primary" onClick={locateRep}>定位</button>
              <span className="small muted">共 {plan.repCount.toLocaleString()} 个代表</span>
            </div>

            {repId >= 0 ? (
              <div className="sym-rep-detail">
                <div className="sym-rep-head">
                  <span className="mono strong">代表 #{repId}</span>
                  <span className="mono small muted">
                    坐标 ({plan.repCoords[repId][0]}, {plan.repCoords[repId][1]}) ·
                    轨道 {plan.repOrbitSize[repId]} 格 · 当前代值 {sess.q[repId] === 1 ? '活 1' : '死 0'}
                    {sym.selectedCell && ` · 点选格 (${sym.selectedCell.x},${sym.selectedCell.y})`}
                  </span>
                </div>
                <table className="sym-table sym-neighbor-table">
                  <thead><tr><th>槽</th><th>偏移 (dx,dy)</th><th>实际邻格</th><th>映射代表</th><th>代表现值</th><th>贡献</th></tr></thead>
                  <tbody>
                    {plan.adjSlotDetail[repId].map((d, s) => (
                      <tr key={s} className={d.rep === repId ? 'sym-self-slot' : ''}>
                        <td className="mono">{s + 1}</td>
                        <td className="mono">({d.dx},{d.dy})</td>
                        <td className="mono">({d.nx},{d.ny})</td>
                        <td className="mono">#{d.rep} ({plan.repCoords[d.rep][0]},{plan.repCoords[d.rep][1]})</td>
                        <td className="mono">{sess.q[d.rep]}</td>
                        <td className="mono sym-ok">{sess.q[d.rep] ? 1 : 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="sym-weight-line small">
                  聚合权重（<b>不去重</b>）：
                  {plan.adjWeights[repId].map((w) => (
                    <span key={w.rep} className="sym-weight-chip" title={`槽 ${w.slots.map((s) => s + 1).join(',')} 映射到代表 #${w.rep}`}>
                      代表#{w.rep}×{w.count}
                    </span>
                  ))}
                  <span className="sym-ncount">八邻活计数 n = <b>{neighborN}</b> / 8</span>
                </div>
                <p className="muted small">
                  8 个原邻位逐槽映射、重复次数保留：即使商只有 1 个代表，上表仍有 8 行、权重合计 8；
                  下一步该代表按 B/S 对 n 判格，B0 同样覆盖。
                </p>

                <details className="sym-orbit-cells">
                  <summary>修改整个轨道前，列出实际受影响格（{orbitCells.length.toLocaleString()} 格）</summary>
                  <div className="sym-cell-list mono">
                    {orbitCells.slice(0, 80).map((c) => `(${c.x},${c.y})`).join(' ')}
                    {orbitCells.length > 80 && ` … 等 ${orbitCells.length} 格`}
                  </div>
                </details>
                <div className="sym-edit-row">
                  <button className="btn btn-mini" onClick={doSingleCellEdit} title="只翻转点选的这一个完整格（若选中的是代表坐标则改代表格本身），平铺立即被破坏">
                    仅翻转选中格（破坏平铺）
                  </button>
                  <button
                    className={`btn btn-mini ${armOrbit === 1 ? 'btn-primary' : ''}`}
                    onClick={() => doOrbitEdit(1)}
                    title="把该轨道全部实际格设为活；第一次点击列出并武装，第二次确认提交新初态分支"
                  >
                    {armOrbit === 1 ? `确认：整轨 ${orbitCells.length} 格设活？` : `整轨设活（${orbitCells.length} 格）`}
                  </button>
                  <button
                    className={`btn btn-mini ${armOrbit === 0 ? 'btn-danger' : ''}`}
                    onClick={() => doOrbitEdit(0)}
                    title="把该轨道全部实际格设为死；第一次点击武装，第二次确认"
                  >
                    {armOrbit === 0 ? `确认：整轨 ${orbitCells.length} 格设死？` : `整轨设死（${orbitCells.length} 格）`}
                  </button>
                </div>
                <p className="muted small">任何修改都会先停止旧商自动播放/批量，并用修改后的完整画布生成<b>新初态分支</b>；旧商计划与游标立即作废，新图重新检出对称。</p>
              </div>
            ) : (
              <div className="panel-empty sym-empty">
                <IconTarget width={26} height={26} />
                <p>尚未选择代表</p>
                <p className="muted">点击「画布点选代表」后在中央画布点任意格，或输入代表 id 定位；这里显示它的 8 槽映射、重数权重与轨道成员。</p>
              </div>
            )}
          </section>

          {/* 运行控制与成本 */}
          <section className="sym-card">
            <SectionTitle icon={<IconPlay width={15} height={15} />}>压缩运行游标</SectionTitle>
            <div className="sym-transport">
              <button className="btn btn-icon" title="回到商代初态（第 0 代）" onClick={() => sym.seekStart()}><IconFirst width={16} height={16} /></button>
              <button className="btn btn-icon" title="上一商代" onClick={() => sym.seek(sess.cursor - 1)} disabled={sess.cursor <= 0}><IconBack width={16} height={16} /></button>
              <button className={`btn btn-play ${sym.playing ? 'btn-pause' : 'btn-primary'}`} onClick={() => sym.togglePlay()}>
                {sym.playing ? <IconPause width={17} height={17} /> : <IconPlay width={17} height={17} />}
                <span>{sym.playing ? '暂停' : '商播放'}</span>
              </button>
              <button className="btn btn-icon" title="商单步恰好一代" onClick={() => sym.stepOnce()}><IconStep width={16} height={16} /></button>
              <button className="btn btn-icon" title="跳到已记录最新商代" onClick={() => sym.seekLatest()}><IconLast width={16} height={16} /></button>
              <label className="sym-speed">速度
                <input type="range" min={1} max={120} value={speed}
                  onChange={(e) => { const v = Number(e.target.value); setSpeedState(v); sym.setSpeed(v); }} />
                <span className="mono small">{speed}/s</span>
              </label>
            </div>
            <input
              className="scrubber sym-scrubber"
              type="range" min={0} max={Math.max(0, sess.qHistory.length - 1)} value={sess.cursor}
              onChange={(e) => sym.seek(Number(e.target.value))} aria-label="对称商运行游标"
            />
            <div className="scrubber-label mono small">
              商游标 第 <strong>{sess.cursor}</strong> / {sess.qHistory.length - 1} 代 · 商活代表 <strong>{repLiveCurrent}</strong> / {plan.repCount} ·
              展开全域活 <strong>{fullLiveCurrent.toLocaleString()}</strong> / {N.toLocaleString()} · {ruleCode(sess.rule)}
            </div>

            <div className="sym-bulk-row">
              <input className="input mono" type="number" min={1} max={100000} value={bulkTarget} onChange={(e) => setBulkTarget(e.target.value)} />
              <button className="btn btn-primary" onClick={runBulk} disabled={sym.busyBulk}>
                <IconPlay width={13} height={13} /> 运行到第 {bulkTarget || '?'} 代
              </button>
              <button className="btn btn-danger" onClick={() => sym.abortBulk()} disabled={!sym.busyBulk} title="在代首中止批量；已完成代保留">
                <IconStop width={14} height={14} /> 中止
              </button>
            </div>
            {sym.busyBulk && sym.bulkProgress && (
              <div className="progress-block">
                <div className="progress-bar"><div className="progress-fill" style={{ width: `${Math.min(100, (sym.bulkProgress.done / Math.max(1, sym.bulkProgress.target)) * 100)}%` }} /></div>
                <div className="small muted mono">批量 {sym.bulkProgress.done} / {sym.bulkProgress.target} 代（可中止）</div>
              </div>
            )}

            {sess.lastTelemetry && (
              <div className="sym-cost-grid">
                <Stat label="最近代判代表" value={sess.lastTelemetry.repsJudged.toLocaleString()} title={`等价全域判格 ${sess.lastTelemetry.fullCellsEquivalent}`} />
                <Stat label="邻位槽（含重数）" value={sess.lastTelemetry.neighborSlots.toLocaleString()} />
                <Stat label="活邻累计 Σn" value={sess.lastTelemetry.neighborAccumulations.toLocaleString()} />
                <Stat label="本商代耗时" value={`${sess.lastTelemetry.elapsedMs.toFixed(2)}ms`} />
                <Stat label="累计商计算" value={`${sess.totals.steps} 代 / ${sess.totals.quotientMs.toFixed(1)}ms`} />
                <Stat label="展开绘制累计" value={`${sess.totals.expandCalls} 次 / ${sess.totals.expandMs.toFixed(1)}ms`} title="按游标代缓存；画布每帧复用展开网格" />
                <Stat label="展开格次 / RGBA" value={`${sess.totals.expandCells.toLocaleString()} / ${fmtBytes(sess.totals.expandRgbaBytes)}`} />
                <Stat label="商状态驻留" value={fmtBytes(plan.bytes.quotientState * sess.qHistory.length)} title="全部商历史 qHistory 字节数（每代 R 字节）" />
              </div>
            )}
            <p className="muted small">
              1000 代压缩计算的完整成本（商判定 vs 全域 dense vs 逐代展开 RGBA）由「运行对称独立检查器」实测并写入
              <code> docs/SYMMETRY-VERIFICATION.md</code> 与 <code>npm run verify:sym</code>；展开成本单列，不隐去。
            </p>
          </section>

          {/* 独立检查器 */}
          <section className="sym-card">
            <SectionTitle
              icon={<IconFlask width={15} height={15} />}
              extra={checkReport ? (
                <span className={`badge ${checkReport.allPassed ? 'badge-survive' : 'badge-die'}`}>
                  {checkReport.checks.filter((c) => c.passed).length}/{checkReport.checks.length} 通过
                </span>
              ) : undefined}
            >
              独立检查器
            </SectionTitle>
            <div className="verify-actions">
              <button className="btn btn-primary" onClick={() => void runChecker()} disabled={checking}>
                <IconFlask width={15} height={15} /> {checking ? '检查运行中…' : '运行 7 项对称独立核查'}
              </button>
              <span className="small muted">同源脚本 <code>npm run verify:sym</code></span>
            </div>
            {checking && <div className="small muted mono">{checkProgress}</div>}
            {checkReport && (
              <ul className="check-list sym-check-list">
                {checkReport.checks.map((c) => (
                  <li key={c.id} className={`check-item ${c.passed ? 'check-pass' : 'check-fail'}`}>
                    <div className="check-head">
                      {c.passed ? <IconCheck width={16} height={16} className="ok-icon" /> : <IconCross width={16} height={16} className="bad-icon" />}
                      <span className="check-name">{c.name}</span>
                      <span className="mono small muted">{c.durationMs.toFixed(0)}ms</span>
                    </div>
                    <div className="check-detail">{c.detail}</div>
                  </li>
                ))}
              </ul>
            )}
            {!checkReport && !checking && (
              <p className="muted small">
                独立循环逐格核对保持性、轨道、邻接重数，并用直接全域引擎逐代对照；覆盖无非平凡对称的种子随机图、
                斜向周期（含 1000 代成本）、全活一代表八邻、全空 B0 出生、单格破坏、计算中止与 JSON 重载。
              </p>
            )}
          </section>

          {/* 导出 / 导入 */}
          <section className="sym-card">
            <SectionTitle icon={<IconDownload width={15} height={15} />}>导出 / 重载对称运行</SectionTitle>
            <div className="sym-actions-row">
              <button className="btn btn-primary" onClick={doExport}>
                <IconDownload width={15} height={15} /> 导出对称 JSON
              </button>
              <button className="btn" onClick={() => fileRef.current?.click()}>
                <IconUpload width={15} height={15} /> 导入对称 JSON
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void doImportFile(f);
                  if (fileRef.current) fileRef.current.value = '';
                }}
              />
            </div>
            <p className="muted small">
              JSON 含：完整初态（base64 原始画布）、所选平移生成元、轴周期 px/py 与轨道/子群规模、
              8 槽邻接映射、运行代数与全部商代表历史；重载时重新检出计划并交叉核对，篡改即拒绝。
            </p>
          </section>
        </>
      )}
    </div>
  );
}
