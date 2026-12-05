/**
 * 环面对称空间商（Torus Symmetry Quotient）—— 与 React / Workbench / Canvas 无关的纯核心。
 *
 * 数学事实（题目要求的可核见证，而非“看起来重复”）：
 * 1. 环面 Z_W × Z_H 上的平移 T_(dx,dy): (x,y) → ((x+dx) mod W, (y+dy) mod H)。
 *    初态 g0 被某平移保持，当且仅当逐格比较 g0[i] === g0[T(i)] 全部成立；
 *    所有保持平移构成平移群的有限子群 G（保持性对复合/逆封闭）。
 * 2. G 自由作用于全部 W*H 个格（非恒等环面平移必移动每一格），故每个轨道恰有 |G| 格，
 *    轨道数 R = W*H/|G|；同一轨道初值必然相同。
 * 3. B/S 局部规则只依赖八邻计数，与环面平移可交换：若两代状态在 G 下不变，
 *    则下一代也在 G 下不变。因此只需对 R 个轨道代表同步换代，再按轨道表展开即得完整世界，
 *    与直接全域引擎逐格一致（见 symmetry-check.ts 的逐代对照）。
 *
 * 发现路线（两种题目允许路线的并集，应用不要求用户先选算法）：
 * - 轴周期路线：求整除 W/H 的最小保持横/纵周期 px/py，px×py 矩形基本块按模展开
 *   （轴路线代表数 px*py，不消斜向冗余）；
 * - 全平移商路线：在 px×py 基本块上枚举其全部保持平移（带早停的逐格比较），
 *   再按轴周期提升为 W×H 上的完整子群，按格轨道取行优先最小代表（代表数 R 最小）。
 * 两条路线产出同一完整世界的精确演化；本模块的商引擎使用 R 个全轨道代表，
 * 同时把 px/py 与矩形块代表数作为证据一并记录。
 *
 * 关键正确性细节：每个代表的 8 个原邻位逐一映射到商代表，邻接槽表保留 8 个槽的
 * 重复次数（adjSlots[k*8+s]），绝不把映射后的代表集合去重 —— 商即使只有 1 个代表，
 * 仍有 8 次邻接贡献；B0 规则同样对全部 R 个代表逐一代判定。
 */

import { NEIGHBOR_OFFSETS, type CellGrid, type Rule } from './types';

/** 画布对称视图着色模式：完整展开 / 轨道着色 / 轴基本块着色。 */
export type SymViewMode = 'full' | 'orbit' | 'block';

/* ============================== 基础工具 ============================== */

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** 非负模（结果恒在 [0,n)）。 */
export function modN(v: number, n: number): number {
  const r = v % n;
  return r < 0 ? r + n : r;
}

function makeCountSets(rule: Rule): { birth: Uint8Array; survival: Uint8Array } {
  const birth = new Uint8Array(9);
  const survival = new Uint8Array(9);
  for (const n of rule.birth) if (n >= 0 && n <= 8) birth[n] = 1;
  for (const n of rule.survival) if (n >= 0 && n <= 8) survival[n] = 1;
  return { birth, survival };
}

/** n 的全部正约数，升序（周期必须整除宽/高，矩形块才能恰好平铺环面）。 */
export function divisorsAsc(n: number): number[] {
  const out: number[] = [];
  for (let d = 1; d <= n; d++) if (n % d === 0) out.push(d);
  return out;
}

/* ============================== 平移逐格比较见证 ============================== */

/** 一次平移核对的完整证据（可写入导出 JSON / 面板）。 */
export interface TranslationWitness {
  dx: number;
  dy: number;
  /** 初态是否被该平移逐格保持。 */
  preserved: boolean;
  /** 实际逐格比较的格数（早停时小于全域格数）。 */
  cellsCompared: number;
  /** 不一致格数；保持时必为 0。 */
  mismatches: number;
  /** 不一致格的行优先索引样本（最多 8 个，供人工/检查器复核）。 */
  mismatchSample: number[];
  /** 是否在完整全域上逐格比较（关键见证恒为 true）。 */
  fullDomain: boolean;
}

export interface TranslationCheckOptions {
  /** true = 比对完全部格并收集不一致样本；false = 遇首个不一致即早停（发现阶段用）。 */
  full?: boolean;
  maxMismatchSample?: number;
}

/**
 * 逐格核对 T_(dx,dy) 是否保持 grid（环面模 W/H）。
 * 比较语义：对每个格 i=(x,y)，检查 grid[i] === grid[(x+dx mod W, y+dy mod H)]。
 * 这是“实际平移逐格比较”的唯一证据来源，不依赖图样外观。
 */
export function checkTranslation(
  grid: CellGrid,
  width: number,
  height: number,
  dx: number,
  dy: number,
  opts: TranslationCheckOptions = {},
): TranslationWitness {
  const full = opts.full ?? false;
  const maxSample = opts.maxMismatchSample ?? 8;
  const wdx = modN(dx, width);
  const hdy = modN(dy, height);
  let compared = 0;
  let mismatches = 0;
  const mismatchSample: number[] = [];

  for (let y = 0; y < height; y++) {
    const ty = modN(y + hdy, height);
    const rowBase = y * width;
    const shiftedRowBase = ty * width;
    for (let x = 0; x < width; x++) {
      const tx = modN(x + wdx, width);
      compared++;
      if (grid[rowBase + x] !== grid[shiftedRowBase + tx]) {
        mismatches++;
        if (mismatchSample.length < maxSample) mismatchSample.push(rowBase + x);
        if (!full) {
          return { dx, dy, preserved: false, cellsCompared: compared, mismatches, mismatchSample, fullDomain: false };
        }
      }
    }
  }
  return { dx, dy, preserved: mismatches === 0, cellsCompared: compared, mismatches, mismatchSample, fullDomain: full };
}

/* ============================== 对称计划（证明 + 轨道 + 商邻接） ============================== */

export interface AdjacentSlotDetail {
  dx: number;
  dy: number;
  /** 该邻位在完整环面上的实际坐标。 */
  nx: number;
  ny: number;
  /** 该邻位所属商代表的紧凑 id。 */
  rep: number;
}

export interface AggregatedWeight {
  rep: number;
  /** 8 个原邻位槽中映射到该代表的槽数（重数，不去重）。 */
  count: number;
  /** 命中的槽序号（0..7，对应 NEIGHBOR_OFFSETS）。 */
  slots: number[];
}

export interface SymmetryProof {
  width: number;
  height: number;
  /** 最小整除 width 的保持横周期 px（T_(px,0) 保持初态）。 */
  periodX: number;
  /** 最小整除 height 的保持纵周期 py。 */
  periodY: number;
  /** 轴周期矩形基本块代表数 = px*py（轴路线，可能含斜向冗余）。 */
  axisBlockReps: number;
  /** px×py 基本块按模展开回全域后的不一致格数（必须 0）。 */
  axisTilingMismatches: number;
  /** 初态轨道值不一致格数（必须 0；构造上由保持性保证，这里独立计数留证）。 */
  orbitUniformMismatches: number;
  /** 完整保持平移子群 |G|（含轴提升与斜向平移）。 */
  subgroupSize: number;
  /** 全平移商轨道数 = 商代表数 R。 */
  orbitCount: number;
  /** 每条轨道的格数 = W*H/R（G 自由作用，所有轨道等大）。 */
  orbitSize: number;
  /** 选定的一组生成元（完整 W×H 坐标，模宽高）；其闭包即全部保持平移。 */
  generators: Array<[number, number]>;
  /** 全部保持平移，扁平 Int32Array：长度 2*|G|，每对 [dx,dy] 连续存放。 */
  subgroupFlat: Int32Array;
  /** 发现阶段检验过的平移候选数（轴约数 + 块枚举）。 */
  candidatesTested: number;
  /** 发现阶段实际逐格比较的格次累计（含早停的部分比较）。 */
  cellComparisons: number;
  /** 关键平移（恒等/轴周期/生成元）在完整全域上的逐格比较见证。 */
  witnesses: TranslationWitness[];
}

export interface SymmetryPlanBytes {
  /** 完整初态网格字节数 = W*H。 */
  fullGrid: number;
  /** 商状态字节数 = R（每代表 1 字节）。 */
  quotientState: number;
  /** 全域格→代表映射表字节数 = W*H*4（Int32）。 */
  cellRepTable: number;
  /** 商邻接 8 槽表字节数 = R*8*4。 */
  adjSlotTable: number;
  /** 保持平移子群表字节数 = |G|*2*4。 */
  subgroupTable: number;
  /** 计划常驻 TypedArray 合计（不含初态网格引用）。 */
  planResident: number;
  /** 每代展开回完整世界需写入的 RGBA 字节数 = W*H*4（Canvas ImageData 口径）。 */
  expansionRgbaPerFrame: number;
}

export interface SymmetryPlan {
  width: number;
  height: number;
  /** 完整初态（用户原始画布；计划不修改它）。 */
  initial: CellGrid;
  proof: SymmetryProof;
  /** 商代表数 R。 */
  repCount: number;
  /** 每个代表的全域坐标（行优先最小代表，均位于左上 px×py 基本块内）。 */
  repCoords: Array<[number, number]>;
  /** 全域每个线性格索引 → 商代表紧凑 id（长度 W*H）。 */
  cellRep: Int32Array;
  /** 每个代表的轨道成员数（长度 R）。 */
  repOrbitSize: Int32Array;
  /** 商邻接槽表：adjSlots[k*8+s] = 第 k 个代表第 s 个原邻位映射到的代表 id；保留重数。 */
  adjSlots: Int32Array;
  /** 每个代表的 8 槽映射明细（面板/导出用）。 */
  adjSlotDetail: AdjacentSlotDetail[][];
  /** 每个代表按映射结果聚合的权重（步进不使用此去重结构，仅用于 UI 展示）。 */
  adjWeights: AggregatedWeight[][];
  /** 代表初值 q0（长度 R）。 */
  initialReps: Uint8Array;
  bytes: SymmetryPlanBytes;
  /** 是否存在非平凡对称（R < W*H）；否则压不动、保全域代表。 */
  compressed: boolean;
}

interface DiscoveryStats {
  candidatesTested: number;
  cellComparisons: number;
}

/** 贪心选取生成元：按枚举顺序遍历子群元素，凡不在当前生成闭包内的就选为新生成元并扩展闭包。 */
function selectGenerators(
  elements: Array<[number, number]>,
  width: number,
  height: number,
): Array<[number, number]> {
  const key = (dx: number, dy: number) => `${dx},${dy}`;
  const generated = new Set<string>([key(0, 0)]);
  const gens: Array<[number, number]> = [];

  const expandClosure = (newGen: [number, number]) => {
    const queue: Array<[number, number]> = [newGen];
    while (queue.length > 0) {
      const [x, y] = queue.pop()!;
      for (const [gx, gy] of gens) {
        const nx = modN(x + gx, width);
        const ny = modN(y + gy, height);
        const k = key(nx, ny);
        if (!generated.has(k)) {
          generated.add(k);
          queue.push([nx, ny]);
        }
      }
    }
  };

  for (const el of elements) {
    if (!generated.has(key(el[0], el[1]))) {
      gens.push(el);
      expandClosure(el);
    }
  }
  return gens;
}

/**
 * 由完整初态构建环面对称计划。
 * 仅接受环面语义；调用方需保证 boundary==='torus'（固定零边界不适用，UI/控制器负责撤资格）。
 */
export function buildSymmetryPlan(initial: CellGrid, width: number, height: number): SymmetryPlan {
  if (initial.length !== width * height) {
    throw new Error(`buildSymmetryPlan: 网格长度 ${initial.length} != ${width}*${height}`);
  }
  const stats: DiscoveryStats = { candidatesTested: 0, cellComparisons: 0 };
  const account = (w: TranslationWitness): void => {
    stats.candidatesTested++;
    stats.cellComparisons += w.cellsCompared;
  };

  // 1) 轴周期：在约数中升序找第一个保持的纯 x / 纯 y 平移（d=W/H 即恒等，必保持）。
  let periodX = width;
  for (const d of divisorsAsc(width)) {
    const w = checkTranslation(initial, width, height, d, 0, { full: false });
    account(w);
    if (w.preserved) {
      periodX = d;
      break;
    }
  }
  let periodY = height;
  for (const d of divisorsAsc(height)) {
    const w = checkTranslation(initial, width, height, 0, d, { full: false });
    account(w);
    if (w.preserved) {
      periodY = d;
      break;
    }
  }

  // 2) 抽取 px×py 基本块 B（左上块）；轴周期保证全域是 B 的模平铺。
  const px = periodX;
  const py = periodY;
  const block = new Uint8Array(px * py);
  for (let y = 0; y < py; y++) {
    for (let x = 0; x < px; x++) block[y * px + x] = initial[y * width + x];
  }

  // 3) 枚举基本块环面 (Z_px × Z_py) 上的全部保持平移（早停逐格比较）。
  const blockElements: Array<[number, number]> = [];
  for (let a = 0; a < px; a++) {
    for (let b = 0; b < py; b++) {
      const w = checkTranslation(block, px, py, a, b, { full: false });
      account(w);
      if (w.preserved) blockElements.push([a, b]);
    }
  }

  // 4) 提升为 W×H 完整子群：每个块平移 [a,b] 与全部轴平铺偏移组合。
  //    G = { (a + u*px mod W, b + v*py mod H) : [a,b]∈G_B, 0≤u<W/px, 0≤v<H/py }。
  const tilesX = width / px;
  const tilesY = height / py;
  const fullElements: Array<[number, number]> = [];
  const subgroupFlat = new Int32Array(blockElements.length * tilesX * tilesY * 2);
  let flatPos = 0;
  for (const [a, b] of blockElements) {
    for (let u = 0; u < tilesX; u++) {
      const dx = a + u * px; // a<px 且 u<W/px ⇒ dx<W，无需再取模
      for (let v = 0; v < tilesY; v++) {
        const dy = b + v * py;
        fullElements.push([dx, dy]);
        subgroupFlat[flatPos++] = dx;
        subgroupFlat[flatPos++] = dy;
      }
    }
  }
  const subgroupSize = fullElements.length;

  // 5) 块轨道划分（用 G_B 的全部平移 BFS），代表取行优先最小块格（即全域左上平铺中的行优先最小）。
  const blockOrbit = new Int32Array(px * py).fill(-1);
  const repCoords: Array<[number, number]> = [];
  let orbitCount = 0;
  for (let by = 0; by < py; by++) {
    for (let bx = 0; bx < px; bx++) {
      const bi = by * px + bx;
      if (blockOrbit[bi] !== -1) continue;
      blockOrbit[bi] = orbitCount;
      const queue = [bi];
      while (queue.length > 0) {
        const ci = queue.pop()!;
        const cx = ci % px;
        const cy = (ci / px) | 0;
        for (const [a, b] of blockElements) {
          const nx = modN(cx + a, px);
          const ny = modN(cy + b, py);
          const ni = ny * px + nx;
          if (blockOrbit[ni] === -1) {
            blockOrbit[ni] = orbitCount;
            queue.push(ni);
          }
        }
      }
      repCoords.push([bx, by]);
      orbitCount++;
    }
  }

  // 6) 全域格 → 代表紧凑 id（同一块轨道在所有平铺位置上的格都属于同一全域轨道，
  //    因为 (px,0)/(0,py) 本身在 G 中）。
  const total = width * height;
  const cellRep = new Int32Array(total);
  const repOrbitSize = new Int32Array(orbitCount);
  let orbitUniformMismatches = 0;
  let axisTilingMismatches = 0;
  for (let y = 0; y < height; y++) {
    const by = y % py;
    for (let x = 0; x < width; x++) {
      const bx = x % px;
      const i = y * width + x;
      const rep = blockOrbit[by * px + bx];
      cellRep[i] = rep;
      repOrbitSize[rep]++;
      if (initial[i] !== initial[repCoords[rep][1] * width + repCoords[rep][0]]) orbitUniformMismatches++;
      if (initial[i] !== block[by * px + bx]) axisTilingMismatches++;
    }
  }
  const orbitSize = total / orbitCount;

  const initialReps = new Uint8Array(orbitCount);
  for (let k = 0; k < orbitCount; k++) {
    const [rx, ry] = repCoords[k];
    initialReps[k] = initial[ry * width + rx];
  }

  // 7) 商邻接：8 个原邻位逐一映射，槽表保留重数（不去重）。
  const adjSlots = new Int32Array(orbitCount * 8);
  const adjSlotDetail: AdjacentSlotDetail[][] = [];
  const adjWeights: AggregatedWeight[][] = [];
  for (let k = 0; k < orbitCount; k++) {
    const [rx, ry] = repCoords[k];
    const detail: AdjacentSlotDetail[] = [];
    const agg = new Map<number, AggregatedWeight>();
    for (let s = 0; s < 8; s++) {
      const [dx, dy] = NEIGHBOR_OFFSETS[s];
      const nx = modN(rx + dx, width);
      const ny = modN(ry + dy, height);
      const rep = cellRep[ny * width + nx];
      adjSlots[k * 8 + s] = rep;
      detail.push({ dx, dy, nx, ny, rep });
      let w = agg.get(rep);
      if (!w) {
        w = { rep, count: 0, slots: [] };
        agg.set(rep, w);
      }
      w.count++;
      w.slots.push(s);
    }
    adjSlotDetail.push(detail);
    adjWeights.push([...agg.values()].sort((a, b) => a.rep - b.rep));
  }

  // 8) 生成元（在完整子群元素上贪心选取）+ 关键平移的全域逐格见证。
  const generators = selectGenerators(fullElements, width, height);
  const witnesses: TranslationWitness[] = [];
  witnesses.push(checkTranslation(initial, width, height, 0, 0, { full: true }));
  witnesses.push(checkTranslation(initial, width, height, px, 0, { full: true }));
  witnesses.push(checkTranslation(initial, width, height, 0, py, { full: true }));
  for (const [gx, gy] of generators) {
    witnesses.push(checkTranslation(initial, width, height, gx, gy, { full: true }));
  }

  const bytes: SymmetryPlanBytes = {
    fullGrid: total,
    quotientState: orbitCount,
    cellRepTable: total * 4,
    adjSlotTable: orbitCount * 8 * 4,
    subgroupTable: subgroupFlat.length * 4,
    planResident:
      cellRep.byteLength + adjSlots.byteLength + subgroupFlat.byteLength +
      block.byteLength + initialReps.byteLength + repOrbitSize.byteLength,
    expansionRgbaPerFrame: total * 4,
  };

  const proof: SymmetryProof = {
    width,
    height,
    periodX: px,
    periodY: py,
    axisBlockReps: px * py,
    axisTilingMismatches,
    orbitUniformMismatches,
    subgroupSize,
    orbitCount,
    orbitSize,
    generators,
    subgroupFlat,
    candidatesTested: stats.candidatesTested,
    cellComparisons: stats.cellComparisons,
    witnesses,
  };

  return {
    width,
    height,
    initial,
    proof,
    repCount: orbitCount,
    repCoords,
    cellRep,
    repOrbitSize,
    adjSlots,
    adjSlotDetail,
    adjWeights,
    initialReps,
    bytes,
    compressed: orbitCount < total,
  };
}

/* ============================== 商同步演化 ============================== */

export interface QuotientStepTelemetry {
  generation: number;
  /** 本代判定的代表数 R（商引擎判格口径）。 */
  repsJudged: number;
  /** 等价的全域判格数 W*H（直接全域引擎的口径，便于对照成本）。 */
  fullCellsEquivalent: number;
  /** 检查的邻位槽数 = R*8（每代表 8 个原邻位槽，含重复映射）。 */
  neighborSlots: number;
  /** 活邻累计（按 8 槽逐槽累加，重数保留）。 */
  neighborAccumulations: number;
  liveBeforeReps: number;
  liveAfterReps: number;
  /** 按轨道大小加权后的全域活格数（展开口径）。 */
  fullLiveBefore: number;
  fullLiveAfter: number;
  birthsReps: number;
  deathsReps: number;
  survivedReps: number;
  elapsedMs: number;
  engine: 'symmetry-quotient-multiplicity';
}

export interface QuotientStepResult {
  q: Uint8Array;
  telemetry: QuotientStepTelemetry;
}

/** 某代表在给定商状态下的八邻活计数（8 槽逐槽求和，重复代表重复计）。 */
export function quotientNeighborCount(q: Uint8Array, plan: SymmetryPlan, rep: number): number {
  let n = 0;
  const base = rep * 8;
  for (let s = 0; s < 8; s++) n += q[plan.adjSlots[base + s]];
  return n;
}

/**
 * 商引擎同步换代：先从旧 q 计算全部 R 个代表的新值到全新数组，
 * 绝不在原数组上原地更新；B0 同样覆盖全部代表。
 */
export function stepQuotient(q: Uint8Array, plan: SymmetryPlan, rule: Rule, generation: number): QuotientStepResult {
  const t0 = nowMs();
  const R = plan.repCount;
  if (q.length !== R) throw new Error(`stepQuotient: 商状态长度 ${q.length} != 代表数 ${R}`);
  const next = new Uint8Array(R);
  const { birth, survival } = makeCountSets(rule);

  let neighborSlots = 0;
  let neighborAccumulations = 0;
  let liveBeforeReps = 0;
  let birthsReps = 0;
  let deathsReps = 0;
  let survivedReps = 0;
  let fullLiveBefore = 0;
  let fullLiveAfter = 0;

  for (let k = 0; k < R; k++) {
    const self = q[k];
    const orbitSize = plan.repOrbitSize[k];
    liveBeforeReps += self;
    fullLiveBefore += self * orbitSize;

    let n = 0;
    const base = k * 8;
    for (let s = 0; s < 8; s++) {
      neighborSlots++;
      n += q[plan.adjSlots[base + s]]; // 映射去重禁止：同一代表被多个槽映射时逐次累加
    }
    neighborAccumulations += n;

    const out = self === 1 ? (survival[n] ? 1 : 0) : birth[n] ? 1 : 0;
    next[k] = out;
    fullLiveAfter += out * orbitSize;

    if (self === 1) {
      if (out === 1) survivedReps++;
      else deathsReps++;
    } else if (out === 1) {
      birthsReps++;
    }
  }

  return {
    q: next,
    telemetry: {
      generation,
      repsJudged: R,
      fullCellsEquivalent: plan.width * plan.height,
      neighborSlots,
      neighborAccumulations,
      liveBeforeReps,
      liveAfterReps: birthsReps + survivedReps,
      fullLiveBefore,
      fullLiveAfter,
      birthsReps,
      deathsReps,
      survivedReps,
      elapsedMs: nowMs() - t0,
      engine: 'symmetry-quotient-multiplicity',
    },
  };
}

/* ============================== 展开（商 → 完整世界） ============================== */

export interface ExpansionResult {
  grid: CellGrid;
  cells: number;
  rgbaBytes: number;
  elapsedMs: number;
}

/** 把商代表状态按轨道表展开为完整 W*H 网格（每格取其代表值）。 */
export function expandQuotient(q: Uint8Array, plan: SymmetryPlan): ExpansionResult {
  const t0 = nowMs();
  const total = plan.width * plan.height;
  const grid = new Uint8Array(total);
  for (let i = 0; i < total; i++) grid[i] = q[plan.cellRep[i]];
  return { grid, cells: total, rgbaBytes: total * 4, elapsedMs: nowMs() - t0 };
}

/** 列出某代表轨道上的全部全域线性索引（面板“修改整个轨道”前列实际受影响格用）。 */
export function orbitCellIndices(plan: SymmetryPlan, rep: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < plan.cellRep.length; i++) {
    if (plan.cellRep[i] === rep) out.push(i);
  }
  return out;
}

/** 线性索引 → [x,y]。 */
export function indexToXY(index: number, width: number): [number, number] {
  return [index % width, (index / width) | 0];
}

/* ============================== 对称运行会话（游标 + 历史 + 可中止批量） ============================== */

export type SymmetryRunStatus = 'ready' | 'running' | 'paused' | 'aborted';

export interface SymmetryRunTotals {
  steps: number;
  quotientMs: number;
  neighborSlots: number;
  neighborAccumulations: number;
  expandCalls: number;
  expandMs: number;
  expandCells: number;
  expandRgbaBytes: number;
}

export interface RunToOptions {
  targetGeneration: number;
  cancelToken?: { cancelled: boolean };
  yieldEvery?: number;
  onProgress?: (done: number, target: number) => void;
}

export interface RunToResult {
  reachedGeneration: number;
  cancelled: boolean;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * 一次对称压缩运行：持有不可变计划、当前规则、商状态历史 qHistory[]（qHistory[0]=代表初值）
 * 与游标。旧会话/旧计划不能套新初态 —— 控制器在初态变更时直接丢弃并重建本对象。
 */
export class SymmetryRun {
  readonly plan: SymmetryPlan;
  rule: Rule;
  qHistory: Uint8Array[];
  cursor = 0;
  status: SymmetryRunStatus = 'ready';
  lastTelemetry: QuotientStepTelemetry | null = null;
  readonly totals: SymmetryRunTotals = {
    steps: 0, quotientMs: 0, neighborSlots: 0, neighborAccumulations: 0,
    expandCalls: 0, expandMs: 0, expandCells: 0, expandRgbaBytes: 0,
  };
  private bulkToken: { cancelled: boolean } | null = null;
  private displayCache: { cursor: number; grid: CellGrid } | null = null;

  constructor(plan: SymmetryPlan, rule: Rule, qHistory?: Uint8Array[], cursor?: number) {
    this.plan = plan;
    this.rule = { birth: [...rule.birth], survival: [...rule.survival] };
    this.qHistory = qHistory ? qHistory.map((q) => q.slice()) : [plan.initialReps.slice()];
    this.cursor = cursor ?? 0;
    if (this.cursor < 0 || this.cursor >= this.qHistory.length) throw new Error('SymmetryRun: 游标越界');
  }

  get q(): Uint8Array {
    return this.qHistory[this.cursor];
  }

  get generation(): number {
    return this.cursor;
  }

  /** 恰好同步前进一代（先算全体代表，再写入新快照）。 */
  stepOnce(): QuotientStepTelemetry {
    const result = stepQuotient(this.q, this.plan, this.rule, this.cursor + 1);
    this.qHistory.push(result.q);
    this.cursor = this.qHistory.length - 1;
    this.lastTelemetry = result.telemetry;
    this.totals.steps++;
    this.totals.quotientMs += result.telemetry.elapsedMs;
    this.totals.neighborSlots += result.telemetry.neighborSlots;
    this.totals.neighborAccumulations += result.telemetry.neighborAccumulations;
    this.displayCache = null;
    return result.telemetry;
  }

  seek(generation: number): void {
    const g = Math.max(0, Math.min(this.qHistory.length - 1, Math.floor(generation)));
    if (g === this.cursor) return;
    this.cursor = g;
    this.displayCache = null;
  }

  /** 以当前规则重开（规则改后游标回 0；计划/对称证明可复用）。 */
  restartWithRule(rule: Rule): SymmetryRun {
    return new SymmetryRun(this.plan, rule);
  }

  /** 展开当前游标代并缓存（画布每帧调用；同代不重复展开），累计展开工作量。 */
  expandCurrent(): ExpansionResult {
    if (this.displayCache && this.displayCache.cursor === this.cursor) {
      return { grid: this.displayCache.grid, cells: this.plan.width * this.plan.height, rgbaBytes: this.plan.bytes.expansionRgbaPerFrame, elapsedMs: 0 };
    }
    const r = expandQuotient(this.q, this.plan);
    this.displayCache = { cursor: this.cursor, grid: r.grid };
    this.totals.expandCalls++;
    this.totals.expandMs += r.elapsedMs;
    this.totals.expandCells += r.cells;
    this.totals.expandRgbaBytes += r.rgbaBytes;
    return r;
  }

  /** 展开指定历史代（检查器逐代对照用，不走缓存）。 */
  expandGeneration(generation: number): ExpansionResult {
    const g = Math.max(0, Math.min(this.qHistory.length - 1, generation));
    return expandQuotient(this.qHistory[g], this.plan);
  }

  /** 中止正在进行的批量运行令牌。 */
  abortBulk(): void {
    if (this.bulkToken) this.bulkToken.cancelled = true;
  }

  /**
   * 批量运行到目标代数（分块让出事件循环，保持 UI 可响应/可中止）。
   * 取消在代首生效：已完成的代全部保留，不产出假结果。
   */
  async runTo(options: RunToOptions): Promise<RunToResult> {
    const token = options.cancelToken ?? { cancelled: false };
    this.bulkToken = token;
    this.status = 'running';
    const target = Math.max(this.cursor, Math.floor(options.targetGeneration));
    const yieldEvery = options.yieldEvery ?? 25;
    try {
      while (this.cursor < target) {
        if (token.cancelled) {
          this.status = 'aborted';
          break;
        }
        this.stepOnce();
        options.onProgress?.(this.cursor, target);
        if (yieldEvery > 0 && this.cursor % yieldEvery === 0) await yieldToEventLoop();
      }
      if (!token.cancelled) this.status = 'paused';
      return { reachedGeneration: this.cursor, cancelled: token.cancelled };
    } finally {
      this.bulkToken = null;
    }
  }
}

/* ============================== 题目样例初态 ============================== */

/** 64×64、当 (x-y) mod m === 0 时活的斜向重复图样（题目规定样例，m=8）。 */
export function makeDiagonalStripeGrid(width = 64, height = 64, mod = 8): CellGrid {
  const g = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (modN(x - y, mod) === 0) g[y * width + x] = 1;
    }
  }
  return g;
}

/** 全活环面初态（任意平移保持，商只有 1 个代表，却有 8 个活邻槽）。 */
export function makeAllAliveGrid(width: number, height: number): CellGrid {
  return new Uint8Array(width * height).fill(1);
}

/** 全空初态（B0/S∅ 下商一代表也能出生）。 */
export function makeAllEmptyGrid(width: number, height: number): CellGrid {
  return new Uint8Array(width * height);
}

/* ============================== 对称运行 JSON 导出 / 重载 ============================== */

export const SYMMETRY_DOC_FORMAT = 'cell-workbench-symmetry-run';
export const SYMMETRY_DOC_VERSION = 1;

export interface SymmetrySerializedGrid {
  encoding: 'base64-u8';
  width: number;
  height: number;
  data: string;
}

export interface SymmetryDoc {
  format: typeof SYMMETRY_DOC_FORMAT;
  formatVersion: number;
  app: 'cell-workbench';
  exportedAt: string;
  name: string;
  config: { width: number; height: number; boundary: 'torus'; rule: Rule };
  generation: number;
  /** 完整初态（用户原始画布）。 */
  initial: SymmetrySerializedGrid;
  /** 对称证明摘要：轴周期、生成元、轨道/子群规模与逐格比较见证。 */
  proof: {
    periodX: number;
    periodY: number;
    axisBlockReps: number;
    subgroupSize: number;
    orbitCount: number;
    orbitSize: number;
    generators: Array<[number, number]>;
    candidatesTested: number;
    cellComparisons: number;
    witnesses: TranslationWitness[];
  };
  /** 商邻接与代表坐标（重载时与重新检出的计划交叉核对）。 */
  adjacency: {
    repCoords: Array<[number, number]>;
    slots: number[][];
  };
  /** 可选：每代商代表状态的 base64（qHistory[0..generation]），用于重载续算。 */
  representativeHistory?: SymmetrySerializedGrid[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x4000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const part = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let chunk = '';
    for (let j = 0; j < part.length; j++) chunk += String.fromCharCode(part[j]);
    binary += chunk;
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i) & 0xff;
  return out;
}

export interface SerializeSymmetryOptions {
  name: string;
  exportedAt?: string;
  /** 是否携带全部商代历史（默认 true）。 */
  includeHistory?: boolean;
}

/** 把一次对称运行导出为自描述 JSON 字符串（完整初态 + 生成元 + 轨道/轴周期 + 运行代数 + 商历史）。 */
export function serializeSymmetryRun(run: SymmetryRun, opts: SerializeSymmetryOptions): string {
  const p = run.plan;
  const doc: SymmetryDoc = {
    format: SYMMETRY_DOC_FORMAT,
    formatVersion: SYMMETRY_DOC_VERSION,
    app: 'cell-workbench',
    exportedAt: opts.exportedAt ?? new Date().toISOString(),
    name: opts.name,
    config: { width: p.width, height: p.height, boundary: 'torus', rule: { ...run.rule } },
    generation: run.cursor,
    initial: { encoding: 'base64-u8', width: p.width, height: p.height, data: bytesToBase64(p.initial) },
    proof: {
      periodX: p.proof.periodX,
      periodY: p.proof.periodY,
      axisBlockReps: p.proof.axisBlockReps,
      subgroupSize: p.proof.subgroupSize,
      orbitCount: p.repCount,
      orbitSize: p.proof.orbitSize,
      generators: p.proof.generators.map(([x, y]) => [x, y] as [number, number]),
      candidatesTested: p.proof.candidatesTested,
      cellComparisons: p.proof.cellComparisons,
      witnesses: p.proof.witnesses,
    },
    adjacency: {
      repCoords: p.repCoords.map(([x, y]) => [x, y] as [number, number]),
      slots: Array.from({ length: p.repCount }, (_, k) =>
        Array.from({ length: 8 }, (_, s) => p.adjSlots[k * 8 + s])),
    },
  };
  if (opts.includeHistory !== false) {
    doc.representativeHistory = run.qHistory.map((q) => ({
      encoding: 'base64-u8' as const,
      width: p.repCount,
      height: 1,
      data: bytesToBase64(q),
    }));
  }
  return JSON.stringify(doc);
}

/** 解析并严格校验对称 JSON（不重建计划；重建见 restoreSymmetryRun）。 */
export function parseSymmetryDoc(text: string): SymmetryDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`对称 JSON 解析失败：${(err as Error).message}`);
  }
  const doc = raw as SymmetryDoc;
  if (!doc || typeof doc !== 'object') throw new Error('不是有效的对称运行 JSON');
  if (doc.format !== SYMMETRY_DOC_FORMAT) throw new Error(`格式标识不符：${String(doc.format)}`);
  if (doc.formatVersion !== SYMMETRY_DOC_VERSION) throw new Error(`不支持的对称格式版本：${String(doc.formatVersion)}`);
  const cfg = doc.config;
  if (!cfg || !Number.isInteger(cfg.width) || !Number.isInteger(cfg.height) || cfg.boundary !== 'torus') {
    throw new Error('对称运行文档必须声明 torus 环面 config');
  }
  if (!cfg.rule || !Array.isArray(cfg.rule.birth) || !Array.isArray(cfg.rule.survival)) {
    throw new Error('对称运行文档缺少合法 B/S 规则');
  }
  if (!doc.initial || doc.initial.encoding !== 'base64-u8') throw new Error('缺少完整初态载荷');
  const initial = base64ToBytes(doc.initial.data);
  if (initial.length !== cfg.width * cfg.height) throw new Error('初态载荷长度与宽高乘积不符');
  for (const v of initial) if (v !== 0 && v !== 1) throw new Error('初态含非二值格');
  if (!doc.proof || !Array.isArray(doc.proof.generators) || !doc.adjacency || !Array.isArray(doc.adjacency.slots)) {
    throw new Error('对称文档缺少证明/邻接段');
  }
  if (!Number.isInteger(doc.generation) || doc.generation < 0) throw new Error('运行代数非法');
  return doc;
}

/**
 * 从对称 JSON 重载：解码完整初态 → 重新检出计划（确定性，不盲信文档）→
 * 交叉核对轴周期/轨道数/子群规模/邻接槽/代表坐标 → 恢复商历史与游标。
 * 任何不一致都抛错，由 UI/检查器捕获，绝不把旧商套到不符的图上。
 */
export function restoreSymmetryRun(text: string): SymmetryRun {
  const doc = parseSymmetryDoc(text);
  const initial = base64ToBytes(doc.initial.data);
  const plan = buildSymmetryPlan(initial, doc.config.width, doc.config.height);

  if (plan.proof.periodX !== doc.proof.periodX || plan.proof.periodY !== doc.proof.periodY) {
    throw new Error('重载核对失败：轴周期与导出证明不一致');
  }
  if (plan.repCount !== doc.proof.orbitCount || plan.proof.subgroupSize !== doc.proof.subgroupSize) {
    throw new Error('重载核对失败：轨道数/子群规模与导出证明不一致');
  }
  if (doc.adjacency.repCoords.length !== plan.repCount) throw new Error('重载核对失败：代表坐标数量不符');
  for (let k = 0; k < plan.repCount; k++) {
    const [rx, ry] = plan.repCoords[k];
    const [dx, dy] = doc.adjacency.repCoords[k];
    if (rx !== dx || ry !== dy) throw new Error(`重载核对失败：代表 #${k} 坐标不一致`);
    for (let s = 0; s < 8; s++) {
      if (doc.adjacency.slots[k]?.[s] !== plan.adjSlots[k * 8 + s]) {
        throw new Error(`重载核对失败：代表 #${k} 邻接槽 #${s} 重映射不一致`);
      }
    }
  }

  let qHistory: Uint8Array[] | undefined;
  let cursor = doc.generation;
  if (Array.isArray(doc.representativeHistory) && doc.representativeHistory.length > 0) {
    qHistory = doc.representativeHistory.map((p) => {
      const q = base64ToBytes(p.data);
      if (q.length !== plan.repCount) throw new Error('重载核对失败：商历史代表长度不符');
      for (const v of q) if (v !== 0 && v !== 1) throw new Error('商历史含非二值代表');
      return q;
    });
    if (doc.generation >= qHistory.length) throw new Error('重载核对失败：运行代数超出商历史长度');
    if (!qHistory[0].every((v, k) => v === plan.initialReps[k])) {
      throw new Error('重载核对失败：商历史第 0 代与初态代表不一致');
    }
  } else {
    if (doc.generation !== 0) throw new Error('文档无商历史却声明非 0 运行代数，无法恢复游标');
    cursor = 0;
  }

  const run = new SymmetryRun(plan, doc.config.rule, qHistory, cursor);
  run.status = 'paused';
  return run;
}
