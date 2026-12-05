import type { CellGrid } from '../core/types';
import type { SymmetryPlan, SymViewMode } from '../core/symmetry';

/**
 * Canvas 像素视图渲染器。
 *
 * 分层绘制，保证“像素视图”语义且缩放清晰：
 * 1. 用 W×H 的 ImageData 逐格写入二值颜色（每格 1 像素，RGBA），上传到一张离屏小画布；
 * 2. 主画布按整数 cell 缩放，imageSmoothingEnabled=false（最近邻），drawImage 放大；
 * 3. 网格线、悬停格、检视格/邻域高亮、矩形预览等覆盖层按缩放后坐标绘制。
 * 动画每一帧都由当前网格状态重新绘制 —— 不存在任何预录动画。
 */

export const THEME = {
  bg: '#070b16',
  bgEdge: '#0d1426',
  dead: '#0b1224',
  live: '#3ee6a8',
  liveAlt: '#2dd4bf',
  hover: 'rgba(255,255,255,0.85)',
  inspect: '#fbbf24',
  inspectNeighbor: 'rgba(251,191,36,0.22)',
  rectPreview: 'rgba(56,189,248,0.28)',
  rectBorder: '#38bdf8',
  gridLine: 'rgba(148,163,184,0.10)',
  outside: 'rgba(100,116,139,0.35)',
};

let offscreen: HTMLCanvasElement | null = null;
let offCtx: CanvasRenderingContext2D | null = null;

function getOffscreen(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!offscreen) {
    offscreen = document.createElement('canvas');
    offCtx = offscreen.getContext('2d');
  }
  if (offscreen.width !== width || offscreen.height !== height) {
    offscreen.width = width;
    offscreen.height = height;
    offCtx = offscreen.getContext('2d');
  }
  if (!offCtx) throw new Error('无法创建 2D 画布上下文');
  return { canvas: offscreen, ctx: offCtx };
}

export interface PaintGridOptions {
  width: number;
  height: number;
  /** 主画布上每格的物理像素数（backing scale）。 */
  cell: number;
  background?: string;
  liveColor?: string;
  showGrid?: boolean;
}

/** 把二值网格绘制到给定 2D 上下文（目标画布尺寸应为 width*cell × height*cell）。返回耗时与像素工作量。 */
export function paintGridToContext(
  ctx: CanvasRenderingContext2D,
  grid: CellGrid,
  opts: PaintGridOptions,
): { renderMs: number; pixelsWritten: number; rgbaBytes: number } {
  const t0 = performance.now();
  const { width: w, height: h, cell } = opts;
  const bg = opts.background ?? THEME.bg;
  const live = opts.liveColor ?? THEME.live;

  // 1) W×H ImageData
  const { canvas: tiny, ctx: tinyCtx } = getOffscreen(w, h);
  const image = tinyCtx.createImageData(w, h);
  const data = image.data;
  const liveRgb = hexToRgb(live);
  const bgRgb = hexToRgb(bg);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const on = grid[i] === 1;
    const c = on ? liveRgb : bgRgb;
    data[p] = c.r;
    data[p + 1] = c.g;
    data[p + 2] = c.b;
    data[p + 3] = 255;
  }
  tinyCtx.putImageData(image, 0, 0);

  // 2) 最近邻放大到主画布
  const targetW = w * cell;
  const targetH = h * cell;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(tiny, 0, 0, targetW, targetH);

  // 3) 网格线（仅在格足够大时）
  if (opts.showGrid ?? cell >= 6) {
    ctx.strokeStyle = THEME.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      ctx.moveTo(Math.round(x * cell) + 0.5, 0);
      ctx.lineTo(Math.round(x * cell) + 0.5, targetH);
    }
    for (let y = 0; y <= h; y++) {
      ctx.moveTo(0, Math.round(y * cell) + 0.5);
      ctx.lineTo(targetW, Math.round(y * cell) + 0.5);
    }
    ctx.stroke();
  }

  const renderMs = performance.now() - t0;
  return { renderMs, pixelsWritten: w * h, rgbaBytes: w * h * 4 };
}

/* ===== 环面对称商视图：完整 / 轨道着色 / 基本块着色 ===== */

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  // h ∈ [0,1)
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

/** 轨道稳定配色：黄金角分散色相；活轨道亮、死轨道暗，保证二值语义仍可读。 */
export function orbitColor(rep: number, alive: boolean): [number, number, number] {
  const hue = ((rep * 137.508) % 360) / 360;
  return hslToRgb(hue, alive ? 0.72 : 0.32, alive ? 0.6 : 0.16);
}

export interface SymPaintOptions {
  width: number;
  height: number;
  cell: number;
  mode: SymViewMode;
  /** 当前代展开的完整网格（full 模式底色；block 模式调明暗）。 */
  grid: CellGrid;
  plan: SymmetryPlan;
  /** 当前商状态（长度 R）。 */
  q: Uint8Array;
  /** 选中轨道代表 id（-1 无）；该轨道整轨叠琥珀高亮。 */
  selectedRep: number;
}

/** 绘制对称压缩视图：三种着色模式共用 ImageData→最近邻放大管线，返回与普通绘制同口径工作量。 */
export function paintSymmetryView(
  ctx: CanvasRenderingContext2D,
  opts: SymPaintOptions,
): { renderMs: number; pixelsWritten: number; rgbaBytes: number } {
  const t0 = performance.now();
  const { width: w, height: h, cell } = opts;
  const { canvas: tiny, ctx: tinyCtx } = getOffscreen(w, h);
  const image = tinyCtx.createImageData(w, h);
  const data = image.data;

  const liveHex = hexToRgb(THEME.live);
  const bgHex = hexToRgb(THEME.bg);
  const amberHex = hexToRgb(THEME.inspect);
  const skyHex = hexToRgb('#38bdf8');
  const liveRgb: [number, number, number] = [liveHex.r, liveHex.g, liveHex.b];
  const bgRgb: [number, number, number] = [bgHex.r, bgHex.g, bgHex.b];
  const amber: [number, number, number] = [amberHex.r, amberHex.g, amberHex.b];
  const sky: [number, number, number] = [skyHex.r, skyHex.g, skyHex.b];
  const px = opts.plan.proof.periodX;
  const py = opts.plan.proof.periodY;
  const tilesX = w / px;
  const sel = opts.selectedRep;

  const mix = (c: [number, number, number], target: [number, number, number], t: number): [number, number, number] => [
    c[0] * (1 - t) + target[0] * t,
    c[1] * (1 - t) + target[1] * t,
    c[2] * (1 - t) + target[2] * t,
  ];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = i * 4;
      const rep = opts.plan.cellRep[i];
      let c: [number, number, number];

      if (opts.mode === 'full') {
        c = opts.grid[i] === 1 ? liveRgb : bgRgb;
        if (sel >= 0 && rep === sel) c = mix(c, amber, 0.42);
      } else if (opts.mode === 'orbit') {
        c = orbitColor(rep, opts.q[rep] === 1);
        if (sel >= 0 && rep === sel) c = mix(c, amber, 0.55);
      } else {
        // block：按 px×py 平铺块（tile）着色，块内活格更亮；左上基本块叠天蓝标记。
        const tileX = Math.floor(x / px);
        const tileY = Math.floor(y / py);
        const tile = tileX + tileY * tilesX;
        c = hslToRgb(((tile * 47) % 360) / 360, 0.55, opts.grid[i] === 1 ? 0.52 : 0.2);
        if (x < px && y < py) c = mix(c, sky, 0.28);
        if (sel >= 0 && rep === sel) c = mix(c, amber, 0.4);
      }

      data[p] = c[0] | 0;
      data[p + 1] = c[1] | 0;
      data[p + 2] = c[2] | 0;
      data[p + 3] = 255;
    }
  }
  tinyCtx.putImageData(image, 0, 0);

  const targetW = w * cell;
  const targetH = h * cell;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.fillStyle = THEME.bg;
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(tiny, 0, 0, targetW, targetH);

  if (cell >= 6) {
    ctx.strokeStyle = THEME.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      ctx.moveTo(Math.round(x * cell) + 0.5, 0);
      ctx.lineTo(Math.round(x * cell) + 0.5, targetH);
    }
    for (let y = 0; y <= h; y++) {
      ctx.moveTo(0, Math.round(y * cell) + 0.5);
      ctx.lineTo(targetW, Math.round(y * cell) + 0.5);
    }
    ctx.stroke();
  }

  return { renderMs: performance.now() - t0, pixelsWritten: w * h, rgbaBytes: w * h * 4 };
}

export interface SymOverlayState {
  mode: SymViewMode;
  repCount: number;
  /** 全部代表坐标（仅在 repCount 较小时画标记，避免 26 万矩形拖垮帧）。 */
  repCoords?: Array<[number, number]>;
  /** 当前选中的精确格（可能是轨道中任意被点格）。 */
  selectedCell?: { x: number; y: number } | null;
  /** 选中轨道的 canonical 代表坐标。 */
  selectedRepCoord?: { x: number; y: number } | null;
  /** 选中代表的 8 个原邻位实际坐标（画布上高亮八邻权重槽）。 */
  neighborSlots?: Array<{ x: number; y: number }>;
  /** 轴基本块尺寸（block 模式画左上基本块边框）。 */
  blockPeriod?: { px: number; py: number };
}

export interface OverlayState {
  hover: { x: number; y: number } | null;
  inspect: { x: number; y: number } | null;
  /** 检视格的 8 个邻位坐标（含越界标记由调用方保证坐标在域内或给出 outside 标志）。 */
  inspectNeighbors?: Array<{ x: number; y: number; outside?: boolean }>;
  rectPreview?: { x0: number; y0: number; x1: number; y1: number } | null;
  /** 环面边界时在画布四边画一圈虚线提示。 */
  torus?: boolean;
  /** 环面对称压缩视图的轨道/代表/八邻叠加。 */
  sym?: SymOverlayState | null;
}

/** 在已绘制网格的主上下文上叠加交互高亮（坐标为格坐标）。 */
export function paintOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cell: number,
  overlay: OverlayState,
): void {
  const lw = Math.max(1, Math.round(cell * 0.12));

  if (overlay.torus) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56,189,248,0.55)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(1, 1, width * cell - 2, height * cell - 2);
    ctx.restore();
  }

  if (overlay.sym) {
    const sym = overlay.sym;

    // 基本块模式：描出左上 px×py 轴周期基本块（轴路线的矩形代表区域）。
    if (sym.mode === 'block' && sym.blockPeriod) {
      const { px, py } = sym.blockPeriod;
      ctx.save();
      ctx.strokeStyle = 'rgba(125,211,252,0.95)';
      ctx.lineWidth = Math.max(2, lw);
      ctx.setLineDash([7, 5]);
      ctx.strokeRect(0.5, 0.5, px * cell - 1, py * cell - 1);
      ctx.restore();
    }

    // 选中代表的 8 个原邻位槽（逐一高亮；多槽映射同一轨道时实际位置仍各画一次）。
    if (sym.neighborSlots) {
      for (const n of sym.neighborSlots) {
        ctx.fillStyle = 'rgba(251,191,36,0.22)';
        ctx.fillRect(n.x * cell, n.y * cell, cell, cell);
        ctx.strokeStyle = 'rgba(251,191,36,0.85)';
        ctx.lineWidth = Math.max(1, lw * 0.5);
        ctx.strokeRect(n.x * cell + 0.5, n.y * cell + 0.5, cell - 1, cell - 1);
      }
    }

    // 代表标记：代表数不多时在每个 canonical 代表格中心画青色小方块。
    if (sym.repCoords && sym.repCount <= 128) {
      const m = Math.max(2, Math.round(cell * 0.3));
      for (const [rx, ry] of sym.repCoords) {
        ctx.fillStyle = 'rgba(125,211,252,0.95)';
        ctx.fillRect(rx * cell + (cell - m) / 2, ry * cell + (cell - m) / 2, m, m);
      }
    }

    // 选中轨道的 canonical 代表：青色粗框。
    if (sym.selectedRepCoord) {
      const { x, y } = sym.selectedRepCoord;
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = Math.max(2, lw);
      ctx.strokeRect(x * cell + lw / 2, y * cell + lw / 2, cell - lw, cell - lw);
      ctx.restore();
    }

    // 精确点选格：琥珀粗框（若与代表同格则叠加无碍）。
    if (sym.selectedCell) {
      const { x, y } = sym.selectedCell;
      ctx.save();
      ctx.strokeStyle = THEME.inspect;
      ctx.lineWidth = Math.max(2, lw);
      ctx.strokeRect(x * cell + lw / 2, y * cell + lw / 2, cell - lw, cell - lw);
      ctx.restore();
    }
  }

  if (overlay.inspectNeighbors) {
    for (const n of overlay.inspectNeighbors) {
      if (n.outside) continue;
      ctx.fillStyle = THEME.inspectNeighbor;
      ctx.fillRect(n.x * cell, n.y * cell, cell, cell);
    }
  }

  if (overlay.inspect) {
    const { x, y } = overlay.inspect;
    ctx.save();
    ctx.strokeStyle = THEME.inspect;
    ctx.lineWidth = Math.max(2, lw);
    ctx.strokeRect(x * cell + lw / 2, y * cell + lw / 2, cell - lw, cell - lw);
    ctx.restore();
  }

  if (overlay.hover) {
    const { x, y } = overlay.hover;
    ctx.save();
    ctx.strokeStyle = THEME.hover;
    ctx.lineWidth = Math.max(1, lw * 0.7);
    ctx.strokeRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
    ctx.restore();
  }

  if (overlay.rectPreview) {
    const r = overlay.rectPreview;
    const x0 = Math.min(r.x0, r.x1);
    const y0 = Math.min(r.y0, r.y1);
    const rw = Math.abs(r.x1 - r.x0) + 1;
    const rh = Math.abs(r.y1 - r.y0) + 1;
    ctx.fillStyle = THEME.rectPreview;
    ctx.fillRect(x0 * cell, y0 * cell, rw * cell, rh * cell);
    ctx.strokeStyle = THEME.rectBorder;
    ctx.lineWidth = Math.max(1, lw * 0.8);
    ctx.strokeRect(x0 * cell + 0.5, y0 * cell + 0.5, rw * cell - 1, rh * cell - 1);
  }
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return { r: 255, g: 255, b: 255 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** 把指定代网格渲染到新的离屏 canvas 并触发 PNG 下载（指定代导出）。 */
export function exportGridAsPng(
  grid: CellGrid,
  width: number,
  height: number,
  cellScale: number,
  filename: string,
): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.width = width * cellScale;
  canvas.height = height * cellScale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('无法创建导出画布'));
  paintGridToContext(ctx, grid, { width, height, cell: cellScale, showGrid: cellScale >= 8 });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('PNG 编码失败'));
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      resolve();
    }, 'image/png');
  });
}
