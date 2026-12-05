/**
 * SymmetryController —— 环面对称压缩运行的 React 无关状态 store（与 Workbench 同风格）。
 *
 * 生命周期/版本纪律（对应题目“初态、对称证明、商邻接及运行游标持版；任何修改先停止
 * 旧商运行并生成新初态，旧商不能继续套新图；规则改后重开运行但对称证明可重新核用；
 * 边界改非环面撤资格”）：
 * - 控制器订阅式快照（subscribe + revision），由 App 用 useSyncExternalStore 订阅；
 * - sync(wb) 在每次 Workbench 修订（分支/编辑/规则/边界/尺寸/载入）后调用：
 *   · 非环面 → status='ineligible'，停止自动播放，丢弃会话（撤资格）；
 *   · 初态字节变化（编辑/随机/样例/导入/切运行）→ 先 stopAuto/中止批量，再重建计划与会话，
 *     旧 SymmetryRun 及其商历史立即作废；
 *   · 初态字节相同但规则变化（本应用改规则会以当前显示格为新 Run 初态；游标 0 时字节相同）
 *     → 复用同一份 SymmetryPlan（证明/邻接），用新规则重开游标 0 的会话；
 * - 画布上的单格/整轨编辑经由 wb.commitEdit 生成全新初态分支，再 sync 重建；
 * - 自动播放用递归 setTimeout + 令牌，批量 runTo 用取消令牌；任何源变更都先停。
 */

import type { Workbench } from './workbench';
import { CONWAY_RULE, B0_EMPTY_RULE } from './bench';
import {
  buildSymmetryPlan,
  restoreSymmetryRun,
  serializeSymmetryRun,
  makeDiagonalStripeGrid,
  makeAllAliveGrid,
  makeAllEmptyGrid,
  orbitCellIndices,
  SymmetryRun,
  type SymmetryPlan,
  type SymViewMode,
} from './symmetry';
import type { CellGrid, Rule } from './types';

export type SymControllerStatus =
  | 'off'        // 功能未启用
  | 'ineligible' // 当前活动运行不是环面
  | 'ready'      // 计划已建，游标 0 / 暂停
  | 'running'    // 自动播放或批量运行中
  | 'paused'     // 已建立会话且暂停在某代
  | 'aborted';   // 批量被中止（会话仍保留已完成代）

export interface SymBulkProgress {
  done: number;
  target: number;
}

/** 内容指纹（FNV-1a 32 + 长度 + 活格数），仅用于“字节相同初态”的证明复用缓存键。 */
function gridFingerprint(grid: CellGrid): string {
  let h = 0x811c9dc5;
  let live = 0;
  for (let i = 0; i < grid.length; i++) {
    live += grid[i];
    h ^= grid[i] & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return `${grid.length}:${live}:${(h >>> 0).toString(16)}`;
}

function ruleSame(a: Rule, b: Rule): boolean {
  return (
    a.birth.length === b.birth.length &&
    a.survival.length === b.survival.length &&
    [...a.birth].sort((x, y) => x - y).every((v, i) => v === [...b.birth].sort((x, y) => x - y)[i]) &&
    [...a.survival].sort((x, y) => x - y).every((v, i) => v === [...b.survival].sort((x, y) => x - y)[i])
  );
}

export class SymmetryController {
  enabled = false;
  viewMode: SymViewMode = 'full';
  /** 画布点选代表模式（开启后下一次点画布选中格而不是走普通检视/绘制）。 */
  picking = false;
  /** 当前选中的完整格坐标（可能是任意被点格；其轨道代表由 plan.cellRep 推出）。 */
  selectedCell: { x: number; y: number } | null = null;

  session: SymmetryRun | null = null;
  status: SymControllerStatus = 'off';
  notice: string | null = null;
  lastError: string | null = null;

  playing = false;
  speed = 12;
  busyBulk = false;
  bulkProgress: SymBulkProgress | null = null;

  version = 0;
  private listeners = new Set<() => void>();
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private autoToken = 0;
  private bulkToken: { cancelled: boolean } | null = null;

  private boundRunId: string | null = null;
  private initialKey = '';
  /** 指纹 → 计划缓存（规则变化等字节相同场景复用对称证明；LRU 上限 8）。 */
  private planCache = new Map<string, SymmetryPlan>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /* ---------------- 启用 / 视图 / 选择 ---------------- */

  setEnabled(on: boolean, wb?: Workbench): void {
    this.enabled = on;
    this.lastError = null;
    if (!on) {
      this.stopAuto();
      this.abortBulk();
      this.session = null;
      this.status = 'off';
      this.notice = null;
      this.selectedCell = null;
      this.picking = false;
      this.initialKey = '';
      this.boundRunId = null;
      this.emit();
      return;
    }
    this.emit();
    if (wb) this.sync(wb);
  }

  setViewMode(mode: SymViewMode): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.emit();
  }

  setPicking(on: boolean): void {
    this.picking = on;
    if (on) this.stopAuto();
    this.emit();
  }

  /** 画布点选一个完整格：记录精确格并退出点选模式。 */
  selectCell(cell: { x: number; y: number }): void {
    this.selectedCell = { x: cell.x, y: cell.y };
    this.picking = false;
    this.emit();
  }

  /** 直接按商代表 id 选中（下拉/输入定位），选中坐标取代表 canonical 坐标。 */
  selectRep(repId: number): void {
    const s = this.session;
    if (!s || repId < 0 || repId >= s.plan.repCount) return;
    const [x, y] = s.plan.repCoords[repId];
    this.selectedCell = { x, y };
    this.picking = false;
    this.emit();
  }

  /** 当前选中格对应的商代表 id（无会话/无选择时 -1）。 */
  get selectedRepId(): number {
    const s = this.session;
    const c = this.selectedCell;
    if (!s || !c) return -1;
    const W = s.plan.width;
    if (c.x < 0 || c.y < 0 || c.x >= W || c.y >= s.plan.height) return -1;
    return s.plan.cellRep[c.y * W + c.x];
  }

  /** 选中轨道的全部实际格坐标（面板列受影响格/整轨编辑用）。 */
  selectedOrbitCells(): Array<{ x: number; y: number }> {
    const s = this.session;
    const rep = this.selectedRepId;
    if (!s || rep < 0) return [];
    const W = s.plan.width;
    return orbitCellIndices(s.plan, rep).map((i) => ({ x: i % W, y: (i / W) | 0 }));
  }

  /* ---------------- 与 Workbench 同步（版本/资格/初态持版） ---------------- */

  /**
   * 按当前活动 Workbench Run 对齐对称会话。App 在每次 wb 修订与挂载时调用。
   * 返回 true 表示会话被（重新）建立或重置。
   */
  sync(wb: Workbench): boolean {
    if (!this.enabled) return false;
    const run = wb.activeRunSafe;
    if (!run) return false;
    const cfg = run.config;

    if (cfg.boundary !== 'torus') {
      const changed = this.status !== 'ineligible' || this.session !== null;
      this.stopAuto();
      this.abortBulk();
      this.session = null;
      this.status = 'ineligible';
      this.notice =
        '固定零边界不适用环面对称压缩（平移商与环面取模绑定）。请在左侧「域与边界」切换到「环面模宽高」，' +
        '系统会以新环面运行的原始画布重新建立对称证明。';
      this.boundRunId = run.id;
      this.initialKey = '';
      this.selectedCell = null;
      if (changed) this.emit();
      return true;
    }

    const initial = run.history[0];
    const key = `${cfg.width}x${cfg.height}:${gridFingerprint(initial)}`;

    // 同一数组引用（同一 Run 的普通修订，如主播放步进不改变 history[0]）：无需动作。
    if (this.session && this.session.plan.initial === initial && this.boundRunId === run.id) {
      return false;
    }

    // 字节相同的新分支（典型：仅改规则，新 Run 初态 = 原 Run 游标 0 的初态）：复用证明。
    if (this.session && this.initialKey === key && this.session.plan.width === cfg.width && this.session.plan.height === cfg.height) {
      this.boundRunId = run.id;
      if (!ruleSame(this.session.rule, cfg.rule)) {
        this.stopAuto();
        this.abortBulk();
        this.session = this.session.restartWithRule(cfg.rule);
        this.status = 'ready';
        this.selectedCell = null;
        this.notice = null;
        this.emit();
      }
      return false;
    }

    // 新初态：旧商运行立即停止并作废，重建计划与游标 0 的新会话。
    this.stopAuto();
    this.abortBulk();
    this.busyBulk = false;
    this.bulkProgress = null;
    this.lastError = null;

    let plan = this.planCache.get(key);
    if (!plan || plan.width !== cfg.width || plan.height !== cfg.height) {
      plan = buildSymmetryPlan(initial, cfg.width, cfg.height);
      this.planCache.set(key, plan);
      if (this.planCache.size > 8) {
        const oldest = this.planCache.keys().next().value;
        if (oldest !== undefined) this.planCache.delete(oldest);
      }
    }

    this.session = new SymmetryRun(plan, cfg.rule);
    this.initialKey = key;
    this.boundRunId = run.id;
    this.selectedCell = null;
    this.status = 'ready';
    this.notice = plan.compressed
      ? `检出 ${plan.proof.orbitCount} 个平移轨道代表（子群 |G|=${plan.proof.subgroupSize}，轴周期 ${plan.proof.periodX}×${plan.proof.periodY}）；商引擎逐代精确等价全域。`
      : '初态无非平凡平移对称：压不动，已保全域代表 R=W×H（商邻接退化为八邻实映射，仍走同一套带重数槽表）。';
    this.emit();
    return true;
  }

  /** 强制对当前活动初态重新核证（清空缓存重建）。 */
  reverify(wb: Workbench): void {
    const run = wb.activeRunSafe;
    if (!run || run.config.boundary !== 'torus') {
      this.sync(wb);
      return;
    }
    const initial = run.history[0];
    const key = `${run.config.width}x${run.config.height}:${gridFingerprint(initial)}`;
    this.planCache.delete(key);
    this.initialKey = '';
    this.sync(wb);
  }

  /* ---------------- 播放 / 单步 / 游标 / 批量 ---------------- */

  setSpeed(n: number): void {
    this.speed = Math.max(1, Math.min(120, Math.round(n)));
  }

  /** 对称商单步：先停自动播放，恰好前进一代。 */
  stepOnce(): void {
    const s = this.session;
    if (!s) return;
    this.stopAuto();
    s.stepOnce();
    s.status = 'paused';
    this.status = 'paused';
    this.emit();
  }

  seek(generation: number): void {
    const s = this.session;
    if (!s) return;
    this.stopAuto();
    s.seek(generation);
    s.status = 'paused';
    this.status = 'paused';
    this.emit();
  }

  seekStart(): void {
    this.seek(0);
  }

  seekLatest(): void {
    const s = this.session;
    if (s) this.seek(s.qHistory.length - 1);
  }

  play(): void {
    const s = this.session;
    if (!s || this.playing) return;
    this.playing = true;
    this.status = 'running';
    const myToken = ++this.autoToken;
    const scheduleNext = () => {
      const delay = 1000 / this.speed;
      this.autoTimer = setTimeout(() => {
        if (myToken !== this.autoToken || !this.playing) return;
        const cur = this.session;
        if (!cur) return;
        cur.stepOnce();
        cur.status = 'running';
        this.emit();
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    this.emit();
  }

  pause(): void {
    this.stopAuto();
    if (this.session && this.status === 'running') {
      this.session.status = 'paused';
      this.status = 'paused';
    }
    this.emit();
  }

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** 停止自动播放定时器并使令牌失效（不触发 emit；调用方按需 emit）。 */
  stopAuto(): void {
    this.autoToken++;
    this.playing = false;
    if (this.autoTimer !== null) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
  }

  /** 批量运行到 targetGeneration；可通过 abortBulk() 中止，已完成代保留。 */
  async runToGenerations(target: number): Promise<void> {
    const s = this.session;
    if (!s || this.busyBulk) return;
    this.stopAuto();
    this.busyBulk = true;
    this.bulkProgress = { done: s.cursor, target };
    this.status = 'running';
    const token = { cancelled: false };
    this.bulkToken = token;
    this.emit();
    try {
      await s.runTo({
        targetGeneration: target,
        cancelToken: token,
        yieldEvery: 50,
        onProgress: (done, t) => {
          // 节流 React 通知：每 10 代或到终点/中止时刷新。
          if (done === t || done % 10 === 0 || token.cancelled) {
            this.bulkProgress = { done, target: t };
            this.emit();
          }
        },
      });
    } finally {
      this.busyBulk = false;
      this.bulkProgress = null;
      this.bulkToken = null;
      this.status = s.status === 'aborted' ? 'aborted' : 'paused';
      this.emit();
    }
  }

  abortBulk(): void {
    if (this.bulkToken) this.bulkToken.cancelled = true;
    this.session?.abortBulk();
    if (this.busyBulk) {
      this.bulkProgress = this.bulkProgress ? { ...this.bulkProgress } : null;
    }
  }

  /* ---------------- 编辑（生成新初态分支；旧商运行先停并作废） ---------------- */

  /**
   * 单格修改：只翻转/设置活动 Run 原始初态中的一个完整格，破坏平铺。
   * 提交为新 Workbench 分支后 sync 重建商计划。
   */
  editSingleCell(wb: Workbench, cell?: { x: number; y: number }, value?: 0 | 1): boolean {
    const run = wb.activeRunSafe;
    if (!run || run.config.boundary !== 'torus') {
      this.lastError = '仅环面运行可使用对称编辑';
      this.emit();
      return false;
    }
    const target = cell ?? this.selectedCell;
    if (!target) {
      this.lastError = '请先在画布点选或在面板选择一个格/代表';
      this.emit();
      return false;
    }
    const W = run.config.width;
    const H = run.config.height;
    if (target.x < 0 || target.y < 0 || target.x >= W || target.y >= H) {
      this.lastError = '所选格超出当前域';
      this.emit();
      return false;
    }
    this.stopAuto();
    this.abortBulk();
    const draft = run.history[0].slice();
    const i = target.y * W + target.x;
    const next: 0 | 1 = value ?? (draft[i] === 1 ? 0 : 1);
    draft[i] = next;
    wb.commitEdit(draft, {
      kind: 'stroke',
      label: `对称单格修改 (${target.x},${target.y})→${next}（破坏平铺）`,
    });
    this.sync(wb);
    return true;
  }

  /**
   * 整轨修改：把当前选中代表轨道上的全部实际格（面板已列出坐标与数量）设为 value，
   * 提交为新初态分支；新计划会重新检出（可能出现新的/更少的轨道）。
   */
  editOrbit(wb: Workbench, repId: number, value: 0 | 1): boolean {
    const s = this.session;
    const run = wb.activeRunSafe;
    if (!s || !run || run.config.boundary !== 'torus') {
      this.lastError = '没有可用的环面对称会话';
      this.emit();
      return false;
    }
    if (repId < 0 || repId >= s.plan.repCount) return false;
    this.stopAuto();
    this.abortBulk();
    const cells = orbitCellIndices(s.plan, repId);
    const draft = run.history[0].slice();
    for (const i of cells) draft[i] = value;
    wb.commitEdit(draft, {
      kind: 'stroke',
      label: `整轨修改 代表#${repId}→${value ? '活' : '死'}（实际 ${cells.length} 格）`,
    });
    this.sync(wb);
    return true;
  }

  /* ---------------- 题目样例 / 导出 / 导入 ---------------- */

  /** 载入题目规定的 64×64 斜向重复样例 (x-y mod 8 = 0) 并立即建立商运行。 */
  loadDiagonalSample(wb: Workbench): void {
    this.enabled = true;
    this.emit();
    const grid = makeDiagonalStripeGrid(64, 64, 8);
    wb.createRun({
      name: '斜向重复样例 · x−y≡0 (mod 8) 64² 环面',
      config: { width: 64, height: 64, boundary: 'torus', rule: { birth: [...CONWAY_RULE.birth], survival: [...CONWAY_RULE.survival] } },
      initial: grid,
      editKind: 'pattern',
      editLabel: '题目斜向样例 x-y mod8=0（64×64）',
    });
    this.sync(wb);
  }

  /** 载入 16×16 全活环面（商一代表、8 活邻）样例。 */
  loadAllAliveSample(wb: Workbench): void {
    this.enabled = true;
    this.emit();
    const grid = makeAllAliveGrid(16, 16);
    wb.createRun({
      name: '全活环面样例 · 商一代表八邻',
      config: { width: 16, height: 16, boundary: 'torus', rule: { birth: [...CONWAY_RULE.birth], survival: [...CONWAY_RULE.survival] } },
      initial: grid,
      editKind: 'pattern',
      editLabel: '全活 16×16 环面',
    });
    this.sync(wb);
  }

  /** 载入 16×16 全空 + B0/S∅（商一代表也能出生）样例。 */
  loadEmptyB0Sample(wb: Workbench): void {
    this.enabled = true;
    this.emit();
    const grid = makeAllEmptyGrid(16, 16);
    wb.createRun({
      name: '全空 B0/S∅ 样例 · 一代表出生',
      config: { width: 16, height: 16, boundary: 'torus', rule: { birth: [...B0_EMPTY_RULE.birth], survival: [...B0_EMPTY_RULE.survival] } },
      initial: grid,
      editKind: 'pattern',
      editLabel: '全空 16×16 + B0/S∅',
    });
    this.sync(wb);
  }

  /** 导出当前对称运行的自描述 JSON 字符串。 */
  exportJson(name: string): string | null {
    if (!this.session) return null;
    return serializeSymmetryRun(this.session, { name });
  }

  /**
   * 导入对称 JSON：重载并交叉核对计划，同时把完整初态写入 Workbench 为新环面运行，
   * 使主画布/autosave/运行分支与该对称会话对齐（游标与商历史恢复）。
   */
  importJson(text: string, wb: Workbench): { ok: boolean; error?: string } {
    try {
      this.stopAuto();
      this.abortBulk();
      const restored = restoreSymmetryRun(text);
      this.enabled = true;
      wb.createRun({
        name: `对称载入 · ${restored.plan.width}×${restored.plan.height} 环面`,
        config: {
          width: restored.plan.width,
          height: restored.plan.height,
          boundary: 'torus',
          rule: { birth: [...restored.rule.birth], survival: [...restored.rule.survival] },
        },
        initial: restored.plan.initial,
        editKind: 'import',
        editLabel: '导入对称 JSON',
      });
      this.session = restored;
      this.initialKey = `${restored.plan.width}x${restored.plan.height}:${gridFingerprint(restored.plan.initial)}`;
      this.boundRunId = wb.activeRunId;
      this.selectedCell = null;
      this.picking = false;
      this.busyBulk = false;
      this.bulkProgress = null;
      this.status = restored.status === 'aborted' ? 'aborted' : 'paused';
      this.notice = `已从对称 JSON 重载：R=${restored.plan.repCount} 代表，游标第 ${restored.cursor} 代，证明/邻接交叉核对通过。`;
      this.lastError = null;
      this.emit();
      return { ok: true };
    } catch (err) {
      this.lastError = `对称 JSON 导入失败：${(err as Error).message}`;
      this.emit();
      return { ok: false, error: this.lastError };
    }
  }

  dispose(): void {
    this.stopAuto();
    this.abortBulk();
    this.listeners.clear();
  }
}
