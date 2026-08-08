import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Menu, X } from 'lucide-react';
import {
  Pencil,
  Eraser,
  Pipette,
  Undo2,
  Redo2,
  FlipHorizontal,
  FlipVertical,
  RotateCw,
  Upload,
  Download,
  FileJson,
  Printer,
  Grid3X3,
  Ruler,
  Hash,
  Circle,
  Square,
  Eye,
  Trash2,
  Maximize2,
  ZoomIn,
  ZoomOut,
  Paintbrush,
} from 'lucide-react';
import { PERLER_COLORS, type IPerlerColor } from '@/data/perler-beads';
import { toast } from 'sonner';

type Tool = 'brush' | 'eraser' | 'picker' | 'fill';
type PreviewMode = 'square' | 'circle';
type ImageType = 'auto' | 'normal' | 'perler-finished';

const CELL_SIZE = 16;
const HIGH_QUALITY_THRESHOLD = 1.0; // 缩放超过此值时使用高精度渲染
const MAX_CANVAS_PIXELS = 2000; // Canvas 单边像素上限
const MAX_HISTORY = 50;
const RULER_SIZE = 24;
const PRESETS = [16, 24, 32, 40, 48, 60];
const MIN_SCALE = 0.1; // 10%
const MAX_SCALE = 10;  // 1000%

// 留白检测阈值配置
const WHITESPACE_THRESHOLDS = {
  normal: { brightness: 230, saturation: 30 },      // 严格：只识别极接近纯白的像素
  perlerFinished: { brightness: 180, saturation: 80 }, // 更宽松：适应拍摄光照不均
} as const;

type Grid = (number | null)[][];

function createEmptyGrid(cols: number, rows: number): Grid {
  return Array.from({ length: rows }, () => Array<number | null>(cols).fill(null));
}

function cloneGrid(grid: Grid): Grid {
  return grid.map((row) => [...row]);
}

function rgbDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function isLightColor(r: number, g: number, b: number): boolean {
  return (r * 299 + g * 587 + b * 114) / 1000 > 160;
}

export default function HomePage() {
  const [cols, setCols] = useState(60);
  const [rows, setRows] = useState(60);
  const [grid, setGrid] = useState<Grid>(() => createEmptyGrid(60, 60));
  const [currentColorIdx, setCurrentColorIdx] = useState(12); // 橙色
  const [tool, setTool] = useState<Tool>('brush');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('square');
  const [showGrid, setShowGrid] = useState(true);
  const [showRuler, setShowRuler] = useState(true);
  const [showColorNumber, setShowColorNumber] = useState(false);
  const [showLeftPanel, setShowLeftPanel] = useState(true);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [filterColorIdx, setFilterColorIdx] = useState<number | null>(null); // 筛选颜色，null表示不筛选

  const [refImageUrl, setRefImageUrl] = useState<string | null>(null);
  const [refImageSize, setRefImageSize] = useState<{ width: number; height: number } | null>(null);
  const [refOpacity, setRefOpacity] = useState(50);
  const [maxColors, setMaxColors] = useState(16);
  const [isAutoDetecting, setIsAutoDetecting] = useState(false);
  const [imageType, setImageType] = useState<ImageType>('auto');
  const [detectedImageType, setDetectedImageType] = useState<'normal' | 'perler-finished' | null>(null);

  // refs
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const fgCanvasRef = useRef<HTMLCanvasElement>(null);
  const rulerHCanvasRef = useRef<HTMLCanvasElement>(null);
  const rulerVCanvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const refImageRef = useRef<HTMLImageElement | null>(null);

  const isDrawingRef = useRef(false);
  const undoStackRef = useRef<Grid[]>([]);
  const redoStackRef = useRef<Grid[]>([]);
  const lastCellRef = useRef<{ col: number; row: number } | null>(null);

  // 渲染触发器（用于缩放时更新 Canvas）
  const [renderTick, setRenderTick] = useState(0);
  const triggerRender = useCallback(() => setRenderTick(t => t + 1), []);

  // 视图变换（用 ref 避免频繁重渲染，通过 forceUpdate 触发 transform 更新）
  const scaleRef = useRef(1);
  const offsetXRef = useRef(0);
  const offsetYRef = useRef(0);
  const [, setViewTick] = useState(0);

  // 强制更新视图，并触发 Canvas 重绘
  const forceUpdateView = useCallback(() => {
    setViewTick((t) => t + 1);
    // 触发 Canvas 根据新缩放比例重新渲染
    triggerRender();
  }, [triggerRender]);

  // 平移状态
  const isPanningRef = useRef(false);
  const panStartXRef = useRef(0);
  const panStartYRef = useRef(0);
  const panStartOffsetXRef = useRef(0);
  const panStartOffsetYRef = useRef(0);

  // 触屏双指缩放
  const touchPinchRef = useRef<{
    active: boolean;
    startDist: number;
    startScale: number;
    startMidX: number;
    startMidY: number;
    startOffsetX: number;
    startOffsetY: number;
  }>({
    active: false,
    startDist: 0,
    startScale: 1,
    startMidX: 0,
    startMidY: 0,
    startOffsetX: 0,
    startOffsetY: 0,
  });

  // 触屏单指平移（手指按下没画的时候就是平移）
  const touchPanRef = useRef<{ active: boolean; lastX: number; lastY: number; moved: boolean }>({
    active: false,
    lastX: 0,
    lastY: 0,
    moved: false,
  });

  const canvasW = cols * CELL_SIZE;
  const canvasH = rows * CELL_SIZE;

  // 保存历史快照
  const pushHistory = useCallback((current: Grid) => {
    undoStackRef.current.push(cloneGrid(current));
    if (undoStackRef.current.length > MAX_HISTORY) {
      undoStackRef.current.shift();
    }
    redoStackRef.current = [];
  }, []);

  const undo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop()!;
    redoStackRef.current.push(cloneGrid(grid));
    setGrid(prev);
  }, [grid]);

  const redo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    const next = redoStackRef.current.pop()!;
    undoStackRef.current.push(cloneGrid(grid));
    setGrid(next);
  }, [grid]);

  // 更改尺寸（正整数验证；上传参考图后不超过图片像素尺寸）
  const changeSize = useCallback(
    (newCols: number, newRows: number) => {
      const c = Math.max(1, Math.round(newCols));
      const r = Math.max(1, Math.round(newRows));

      // 格数上限：基于性能考虑
      // 250格 = 6.25万像素素，Canvas 像素 2000x2000 = 400万像素
      // 300格以上可能导致性能问题
      const MAX_GRID = 300;

      // 根据是否有参考图确定上限
      const maxCols = refImageSize ? Math.min(refImageSize.width, MAX_GRID) : MAX_GRID;
      const maxRows = refImageSize ? Math.min(refImageSize.height, MAX_GRID) : MAX_GRID;

      if (c > maxCols || r > maxRows) {
        toast.error(
          refImageSize
            ? `画布尺寸超出上限（最大 ${maxCols}×${maxRows}）`
            : `画布尺寸超出上限（最大 ${maxCols}×${maxRows}）`,
        );
        return false;
      }

      setCols(c);
      setRows(r);
      setGrid(createEmptyGrid(c, r));
      undoStackRef.current = [];
      redoStackRef.current = [];
      // 尺寸变化后重置视图以适应
      setTimeout(() => fitViewToScreen(), 0);
      return true;
    },
    [refImageSize],
  );

  // 自适应视图（fit-to-screen，考虑标尺）
  const fitViewToScreen = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const rulerW = showRuler ? RULER_SIZE : 0;
    const rulerH = showRuler ? RULER_SIZE : 0;
    const totalW = canvasW + rulerW + 40; // 留20px边距
    const totalH = canvasH + rulerH + 40;
    const scaleX = vw / totalW;
    const scaleY = vh / totalH;
    const newScale = Math.min(scaleX, scaleY, 2); // 默认不超过200%，避免小画布放大过虚
    scaleRef.current = Math.max(MIN_SCALE, Math.min(MAX_SCALE, newScale));

    // 居中：画布+标尺整体居中
    const contentW = (canvasW + rulerW) * scaleRef.current;
    const contentH = (canvasH + rulerH) * scaleRef.current;
    offsetXRef.current = (vw - contentW) / 2;
    offsetYRef.current = (vh - contentH) / 2;
    forceUpdateView();
  }, [canvasW, canvasH, showRuler, forceUpdateView]);

  // 初始化时 fit
  useEffect(() => {
    const timer = setTimeout(() => fitViewToScreen(), 50);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 窗口 resize 时保持居中
  useEffect(() => {
    const onResize = () => fitViewToScreen();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fitViewToScreen]);

  // 旋转/切换标尺后也自动适配
  useEffect(() => {
    const timer = setTimeout(() => fitViewToScreen(), 10);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols, rows, showRuler]);

  // 以屏幕坐标为锚点缩放
  const zoomAt = useCallback(
    (screenX: number, screenY: number, newScale: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      const px = screenX - rect.left;
      const py = screenY - rect.top;

      const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, newScale));
      const ratio = clampedScale / scaleRef.current;

      // 锚点不动公式：newOffset = mouse - (mouse - oldOffset) * ratio
      offsetXRef.current = px - (px - offsetXRef.current) * ratio;
      offsetYRef.current = py - (py - offsetYRef.current) * ratio;
      scaleRef.current = clampedScale;
      forceUpdateView();
    },
    [forceUpdateView],
  );

  // 以画布中心为锚点缩放
  const zoomAtCenter = useCallback(
    (newScale: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, newScale);
    },
    [zoomAt],
  );

  // 绘制像素单元格
  const drawCell = useCallback(
    (ctx: CanvasRenderingContext2D, col: number, row: number, colorIdx: number | null) => {
      const x = col * CELL_SIZE;
      const y = row * CELL_SIZE;
      if (colorIdx === null) {
        ctx.clearRect(x, y, CELL_SIZE, CELL_SIZE);
        return;
      }
      const color = PERLER_COLORS[colorIdx];
      if (!color) return;

      // H1 透明色特殊处理
      if (color.isTransparent) {
        // 透明色：只显示 H1 标记，无背景
        ctx.strokeStyle = '#888';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(x + 0.5, y + 0.5, CELL_SIZE - 1, CELL_SIZE - 1);
        ctx.setLineDash([]);

        // 显示 H1 标记
        ctx.fillStyle = '#666';
        ctx.font = 'bold 8px Consolas, Monaco, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('H1', x + CELL_SIZE / 2, y + CELL_SIZE / 2);
        return;
      }

      if (previewMode === 'square') {
        ctx.fillStyle = color.hex;
        ctx.fillRect(x, y, CELL_SIZE, CELL_SIZE);
      } else {
        // 圆形豆子 - 空心圆环
        const cx = x + CELL_SIZE / 2;
        const cy = y + CELL_SIZE / 2;
        const r = CELL_SIZE / 2 - 2;

        // 绘制空心圆环（用 stroke）
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = color.hex;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      if (showColorNumber) {
        // 豆子模式用白色，方形模式根据背景亮度选择
        if (previewMode === 'circle') {
          ctx.fillStyle = '#fff';
        } else {
          ctx.fillStyle = isLightColor(color.r, color.g, color.b) ? '#000' : '#fff';
        }
        ctx.font = 'bold 8px Consolas, Monaco, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(color.code, x + CELL_SIZE / 2, y + CELL_SIZE / 2);
      }
    },
    [previewMode, showColorNumber],
  );

  // 重绘上层画布
  useEffect(() => {
    const canvas = fgCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 根据当前缩放比例和画布大小动态决定渲染精度
    // 放大时提高精度，缩小时降低精度以节省内存
    const currentScale = scaleRef.current;
    const targetScale = currentScale >= HIGH_QUALITY_THRESHOLD ? 2 : 1;

    // 计算最大允许的渲染精度（保证 Canvas 不超过像素上限）
    const maxScaleByWidth = MAX_CANVAS_PIXELS / canvasW;
    const maxScaleByHeight = MAX_CANVAS_PIXELS / canvasH;
    const maxAllowedScale = Math.min(maxScaleByWidth, maxScaleByHeight, targetScale);

    // renderScale 可以是小数，比如 0.25, 0.5, 1, 2
    const renderScale = Math.max(0.125, maxAllowedScale); // 最小 0.125 防止太小

    // 安全检查：确保 Canvas 像素不超过限制
    const safeWidth = Math.min(Math.ceil(canvasW * renderScale), MAX_CANVAS_PIXELS);
    const safeHeight = Math.min(Math.ceil(canvasH * renderScale), MAX_CANVAS_PIXELS);

    // 设置 Canvas 实际分辨率
    canvas.width = safeWidth;
    canvas.height = safeHeight;
    canvas.style.width = `${canvasW}px`;
    canvas.style.height = `${canvasH}px`;

    // 应用缩放变换
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);

    ctx.clearRect(0, 0, canvasW, canvasH);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c];
        if (v !== null) {
          // 如果设置了颜色筛选，只渲染选中的颜色，其他颜色变暗
          if (filterColorIdx !== null && v !== filterColorIdx) {
            // 其他颜色显示为暗淡的背景
            if (previewMode === 'square') {
              ctx.fillStyle = 'rgba(30,30,30,0.6)';
              ctx.fillRect(c * CELL_SIZE, r * CELL_SIZE, CELL_SIZE, CELL_SIZE);
            }
            // 豆子模式下不绘制其他颜色
          } else {
            drawCell(ctx, c, r, v);
          }
        }
      }
    }

    // 网格线
    if (showGrid) {
      // 普通网格线
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      for (let c = 0; c <= cols; c++) {
        const x = c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, rows * CELL_SIZE);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r++) {
        const y = r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(cols * CELL_SIZE, y);
        ctx.stroke();
      }
      // 每10格加粗实线（橙色）
      ctx.strokeStyle = '#ff6b00';
      ctx.lineWidth = 1.5;
      for (let c = 0; c <= cols; c += 10) {
        const x = c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, rows * CELL_SIZE);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r += 10) {
        const y = r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(cols * CELL_SIZE, y);
        ctx.stroke();
      }
      // 每5格（非10倍数）虚线
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      for (let c = 5; c <= cols; c += 10) {
        const x = c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, rows * CELL_SIZE);
        ctx.stroke();
      }
      for (let r = 5; r <= rows; r += 10) {
        const y = r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(cols * CELL_SIZE, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid, cols, rows, showGrid, drawCell, canvasW, canvasH, renderTick, filterColorIdx]);

  // 重绘底层参考图
  useEffect(() => {
    const bgCanvas = bgCanvasRef.current;
    if (!bgCanvas) return;
    const ctx = bgCanvas.getContext('2d');
    if (!ctx) return;

    // 使用与上层相同的渲染精度逻辑
    const currentScale = scaleRef.current;
    const targetScale = currentScale >= HIGH_QUALITY_THRESHOLD ? 2 : 1;
    const maxScaleByWidth = MAX_CANVAS_PIXELS / canvasW;
    const maxScaleByHeight = MAX_CANVAS_PIXELS / canvasH;
    const maxAllowedScale = Math.min(maxScaleByWidth, maxScaleByHeight, targetScale);
    const renderScale = Math.max(0.125, maxAllowedScale);

    // 安全检查
    const safeWidth = Math.min(Math.ceil(canvasW * renderScale), MAX_CANVAS_PIXELS);
    const safeHeight = Math.min(Math.ceil(canvasH * renderScale), MAX_CANVAS_PIXELS);

    // 设置 Canvas 实际分辨率
    bgCanvas.width = safeWidth;
    bgCanvas.height = safeHeight;
    bgCanvas.style.width = `${canvasW}px`;
    bgCanvas.style.height = `${canvasH}px`;

    // 应用缩放变换
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);

    ctx.clearRect(0, 0, canvasW, canvasH);

    if (refImageUrl) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.globalAlpha = refOpacity / 100;
        ctx.drawImage(img, 0, 0, canvasW, canvasH);
        ctx.globalAlpha = 1;
      };
      img.src = refImageUrl;
    }
  }, [refImageUrl, refOpacity, canvasW, canvasH, renderTick]);

  // 绘制标尺
  useEffect(() => {
    if (!showRuler) return;
    const hCanvas = rulerHCanvasRef.current;
    const vCanvas = rulerVCanvasRef.current;
    if (!hCanvas || !vCanvas) return;

    const hctx = hCanvas.getContext('2d');
    if (hctx) {
      hctx.clearRect(0, 0, hCanvas.width, hCanvas.height);
      hctx.fillStyle = '#2a2a2a';
      hctx.fillRect(0, 0, hCanvas.width, hCanvas.height);
      hctx.strokeStyle = '#444';
      hctx.fillStyle = '#ccc';
      hctx.font = '10px monospace';
      hctx.textAlign = 'center';
      hctx.textBaseline = 'middle';
      for (let c = 0; c <= cols; c++) {
        const x = c * CELL_SIZE;
        const isBig = c % 10 === 0;
        const tickH = isBig ? 10 : 5;
        hctx.beginPath();
        hctx.moveTo(x - 0.5, RULER_SIZE - tickH);
        hctx.lineTo(x - 0.5, RULER_SIZE);
        hctx.stroke();
        if (isBig && c < cols) {
          hctx.fillStyle = '#ff6b00';
          hctx.fillText(String(c), x + CELL_SIZE / 2, RULER_SIZE / 2 - 1);
          hctx.fillStyle = '#ccc';
        }
      }
      hctx.strokeStyle = '#ff6b00';
      hctx.beginPath();
      hctx.moveTo(0, RULER_SIZE - 0.5);
      hctx.lineTo(hCanvas.width, RULER_SIZE - 0.5);
      hctx.stroke();
    }

    const vctx = vCanvas.getContext('2d');
    if (vctx) {
      vctx.clearRect(0, 0, vCanvas.width, vCanvas.height);
      vctx.fillStyle = '#2a2a2a';
      vctx.fillRect(0, 0, vCanvas.width, vCanvas.height);
      vctx.strokeStyle = '#444';
      vctx.fillStyle = '#ccc';
      vctx.font = '10px monospace';
      vctx.textAlign = 'center';
      vctx.textBaseline = 'middle';
      for (let r = 0; r <= rows; r++) {
        const y = r * CELL_SIZE;
        const isBig = r % 10 === 0;
        const tickW = isBig ? 10 : 5;
        vctx.beginPath();
        vctx.moveTo(RULER_SIZE - tickW, y - 0.5);
        vctx.lineTo(RULER_SIZE, y - 0.5);
        vctx.stroke();
        if (isBig && r < rows) {
          vctx.fillStyle = '#ff6b00';
          vctx.save();
          vctx.translate(RULER_SIZE / 2 - 1, y + CELL_SIZE / 2);
          vctx.rotate(-Math.PI / 2);
          vctx.fillText(String(r), 0, 0);
          vctx.restore();
          vctx.fillStyle = '#ccc';
        }
      }
      vctx.strokeStyle = '#ff6b00';
      vctx.beginPath();
      vctx.moveTo(RULER_SIZE - 0.5, 0);
      vctx.lineTo(RULER_SIZE - 0.5, vCanvas.height);
      vctx.stroke();
    }
  }, [showRuler, cols, rows]);

  // 获取鼠标对应的画布格子（考虑缩放和平移）
  const getCellPosFromClient = (clientX: number, clientY: number): { col: number; row: number } | null => {
    const viewport = viewportRef.current;
    if (!viewport) return null;
    const rect = viewport.getBoundingClientRect();
    // 屏幕坐标 → 视口内坐标
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    // 视口坐标 → 舞台坐标（考虑偏移和缩放）
    const stageX = (vx - offsetXRef.current) / scaleRef.current;
    const stageY = (vy - offsetYRef.current) / scaleRef.current;
    // 舞台坐标 → 画布像素坐标（去掉标尺偏移）
    const rulerW = showRuler ? RULER_SIZE : 0;
    const rulerH = showRuler ? RULER_SIZE : 0;
    const canvasX = stageX - rulerW;
    const canvasY = stageY - rulerH;
    if (canvasX < 0 || canvasX >= canvasW || canvasY < 0 || canvasY >= canvasH) return null;
    const col = Math.floor(canvasX / CELL_SIZE);
    const row = Math.floor(canvasY / CELL_SIZE);
    if (col < 0 || col >= cols || row < 0 || row >= rows) return null;
    return { col, row };
  };

  // 画单个像素
  const paintPixel = (col: number, row: number, colorIdx: number | null) => {
    setGrid((prev) => {
      if (prev[row][col] === colorIdx) return prev;
      const newGrid = cloneGrid(prev);
      newGrid[row][col] = colorIdx;
      return newGrid;
    });
  };

  // 填色器（油漆桶）- 填充连续区域
  const fillArea = (startCol: number, startRow: number, newColorIdx: number | null) => {
    setGrid((prev) => {
      const targetColor = prev[startRow][startCol];
      if (targetColor === newColorIdx) return prev;

      const newGrid = cloneGrid(prev);
      const visited = new Set<string>();
      const queue: [number, number][] = [[startCol, startRow]];

      while (queue.length > 0) {
        const [col, row] = queue.shift()!;
        const key = `${col},${row}`;

        if (visited.has(key)) continue;
        if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
        if (newGrid[row][col] !== targetColor) continue;

        visited.add(key);
        newGrid[row][col] = newColorIdx;

        // 上下左右四个方向
        queue.push([col + 1, row]);
        queue.push([col - 1, row]);
        queue.push([col, row + 1]);
        queue.push([col, row - 1]);
      }

      return newGrid;
    });
  };

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // 右键平移
    if (e.button === 2) {
      isPanningRef.current = true;
      panStartXRef.current = e.clientX;
      panStartYRef.current = e.clientY;
      panStartOffsetXRef.current = offsetXRef.current;
      panStartOffsetYRef.current = offsetYRef.current;
      return;
    }
    // 鼠标中键（滚轮键）平移
    if (e.button === 1) {
      e.preventDefault();
      isPanningRef.current = true;
      panStartXRef.current = e.clientX;
      panStartYRef.current = e.clientY;
      panStartOffsetXRef.current = offsetXRef.current;
      panStartOffsetYRef.current = offsetYRef.current;
      return;
    }
    // 左键绘图
    if (e.button !== 0) return;
    const pos = getCellPosFromClient(e.clientX, e.clientY);
    if (!pos) return;
    isDrawingRef.current = true;
    pushHistory(grid);

    if (tool === 'brush') {
      paintPixel(pos.col, pos.row, currentColorIdx);
    } else if (tool === 'eraser') {
      paintPixel(pos.col, pos.row, null);
    } else if (tool === 'picker') {
      // 优先从已绘制的格子取色
      const v = grid[pos.row][pos.col];
      if (v !== null) {
        setCurrentColorIdx(v);
        setTool('brush');
        toast.success(`取色: ${PERLER_COLORS[v].code}`);
      } else if (refImageRef.current) {
        // 从原图取色（直接从原图，不经过 Canvas 缩放）
        const img = refImageRef.current;
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          // 计算原图上的对应坐标
          const srcX = Math.floor((pos.col + 0.5) / cols * img.naturalWidth);
          const srcY = Math.floor((pos.row + 0.5) / rows * img.naturalHeight);
          try {
            const pixel = ctx.getImageData(srcX, srcY, 1, 1).data;
            const [r, g, b, a] = pixel;

            if (a > 10) {
              // 匹配到最接近的拼豆颜色
              let bestIdx = 0;
              let minDist = Infinity;
              for (let ci = 0; ci < PERLER_COLORS.length; ci++) {
                const col = PERLER_COLORS[ci];
                const d = rgbDistance(r, g, b, col.r, col.g, col.b);
                if (d < minDist) {
                  minDist = d;
                  bestIdx = ci;
                }
              }
              setCurrentColorIdx(bestIdx);
              setTool('brush');
              toast.success(`取色: ${PERLER_COLORS[bestIdx].code}`);
            } else {
              toast.error('该位置为透明区域');
            }
          } catch (err) {
            console.error('取色失败:', err);
            toast.error('取色失败');
          }
        }
      } else {
        toast.error('请先上传参考图');
      }
    } else if (tool === 'fill') {
      fillArea(pos.col, pos.row, currentColorIdx);
    }
    lastCellRef.current = pos;
  };

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    // 平移
    if (isPanningRef.current) {
      const dx = e.clientX - panStartXRef.current;
      const dy = e.clientY - panStartYRef.current;
      offsetXRef.current = panStartOffsetXRef.current + dx;
      offsetYRef.current = panStartOffsetYRef.current + dy;
      forceUpdateView();
      return;
    }
    // 绘图
    if (!isDrawingRef.current) return;
    const pos = getCellPosFromClient(e.clientX, e.clientY);
    if (!pos) {
      lastCellRef.current = null;
      return;
    }
    if (
      lastCellRef.current &&
      lastCellRef.current.col === pos.col &&
      lastCellRef.current.row === pos.row
    ) {
      return;
    }

    if (tool === 'brush' || tool === 'eraser') {
      const colorVal = tool === 'brush' ? currentColorIdx : null;
      if (lastCellRef.current) {
        const { col: c0, row: r0 } = lastCellRef.current;
        const { col: c1, row: r1 } = pos;
        const dx = Math.abs(c1 - c0);
        const dy = Math.abs(r1 - r0);
        const steps = Math.max(dx, dy);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const c = Math.round(c0 + (c1 - c0) * t);
          const r = Math.round(r0 + (r1 - r0) * t);
          if (c >= 0 && c < cols && r >= 0 && r < rows) {
            paintPixel(c, r, colorVal);
          }
        }
      } else {
        paintPixel(pos.col, pos.row, colorVal);
      }
    }

    lastCellRef.current = pos;
  };

  const handleStageMouseUp = () => {
    isPanningRef.current = false;
    isDrawingRef.current = false;
    lastCellRef.current = null;
  };

  // 滚轮/触控板事件处理
  // - 鼠标滚轮（deltaY 较大）→ 缩放（保持原有功能）
  // - 触控板双指捏合（ctrlKey=true）→ 缩放（以指针为锚点）
  // - 触控板双指滚动（ctrlKey=false 且 delta 较小）→ 平移画布
  const handleWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();

      // 缩放灵敏度：提高电脑触控板响应速度
      const SENSITIVITY = 0.003;

      if (e.ctrlKey) {
        // 触控板 pinch 捏合 → 缩放（以指针为锚点）
        const factor = 1 - e.deltaY * SENSITIVITY;
        if (factor <= 0) return;
        zoomAt(e.clientX, e.clientY, scaleRef.current * factor);
      } else {
        // 启发式判断：deltaY 绝对值 > 30 → 鼠标滚轮 → 缩放
        //                  deltaY 绝对值 ≤ 30 → 触控板双指滚动 → 平移
        const absY = Math.abs(e.deltaY);
        const absX = Math.abs(e.deltaX);
        const maxDelta = Math.max(absY, absX);

        if (maxDelta > 30) {
          // 鼠标滚轮 → 缩放（以指针为锚点）
          const factor = 1 - e.deltaY * SENSITIVITY;
          if (factor <= 0) return;
          zoomAt(e.clientX, e.clientY, scaleRef.current * factor);
        } else {
          // 触控板双指滚动 → 平移（万向自由方向，带灵敏度系数）
          const PAN_SENSITIVITY = 2.0;
          offsetXRef.current -= e.deltaX * PAN_SENSITIVITY;
          offsetYRef.current -= e.deltaY * PAN_SENSITIVITY;
          forceUpdateView();
        }
      }
    },
    [zoomAt, forceUpdateView],
  );

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  // 禁止右键菜单（用于右键平移）
  const handleContextMenu = useCallback((e: MouseEvent) => {
    e.preventDefault();
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    el.addEventListener('contextmenu', handleContextMenu);
    return () => el.removeEventListener('contextmenu', handleContextMenu);
  }, [handleContextMenu]);

  // 触屏事件处理
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    // 阻止浏览器默认的缩放行为
    if (e.touches.length === 2) {
      e.preventDefault();
    }

    if (e.touches.length === 2) {
      // 双指捏合缩放
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dx = t2.clientX - t1.clientX;
      const dy = t2.clientY - t1.clientY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      touchPinchRef.current = {
        active: true,
        startDist: dist,
        startScale: scaleRef.current,
        startMidX: (t1.clientX + t2.clientX) / 2,
        startMidY: (t1.clientY + t2.clientY) / 2,
        startOffsetX: offsetXRef.current,
        startOffsetY: offsetYRef.current,
      };
      touchPanRef.current.active = false;
      isDrawingRef.current = false;
    } else if (e.touches.length === 1 && !touchPinchRef.current.active) {
      // 延迟处理单指事件，等待判断是否为双指操作
      const t = e.touches[0];
      const startPos = getCellPosFromClient(t.clientX, t.clientY);

      // 使用延迟来区分单指点击和双指捏合的开始
      setTimeout(() => {
        // 如果在这段时间内没有变成双指，才处理单指
        if (touchPinchRef.current.active) return;

        const currentT = e.touches[0];
        if (!currentT) return;

        if (tool === 'brush' || tool === 'eraser' || tool === 'picker' || tool === 'fill') {
          const pos = getCellPosFromClient(currentT.clientX, currentT.clientY);
          if (pos) {
            isDrawingRef.current = true;
            pushHistory(grid);

            if (tool === 'brush') {
              paintPixel(pos.col, pos.row, currentColorIdx);
            } else if (tool === 'eraser') {
              paintPixel(pos.col, pos.row, null);
            } else if (tool === 'picker') {
              const v = grid[pos.row][pos.col];
              if (v !== null) {
                setCurrentColorIdx(v);
                setTool('brush');
                toast.success(`取色: ${PERLER_COLORS[v].code}`);
              }
            } else if (tool === 'fill') {
              fillArea(pos.col, pos.row, currentColorIdx);
            }
            lastCellRef.current = pos;
          }
        }
      }, 50); // 50ms 延迟
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    // 阻止浏览器默认的缩放行为
    if (e.touches.length === 2) {
      e.preventDefault();
    }

    if (e.touches.length === 2 && touchPinchRef.current.active) {
      // 双指捏合缩放，以双指中心为锚点
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dx = t2.clientX - t1.clientX;
      const dy = t2.clientY - t1.clientY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const ratio = dist / touchPinchRef.current.startDist;

      // 提高触屏捏合缩放灵敏度，阻尼系数 0.6
      const DAMPING = 0.6;
      const dampedRatio = 1 + (ratio - 1) * DAMPING;
      const newScale = Math.max(
        MIN_SCALE,
        Math.min(MAX_SCALE, touchPinchRef.current.startScale * dampedRatio),
      );

      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      const midX = (t1.clientX + t2.clientX) / 2 - rect.left;
      const midY = (t1.clientY + t2.clientY) / 2 - rect.top;

      const actualRatio = newScale / touchPinchRef.current.startScale;
      offsetXRef.current =
        midX - (touchPinchRef.current.startMidX - rect.left - touchPinchRef.current.startOffsetX) * actualRatio;
      offsetYRef.current =
        midY - (touchPinchRef.current.startMidY - rect.top - touchPinchRef.current.startOffsetY) * actualRatio;
      scaleRef.current = newScale;
      forceUpdateView();
    } else if (e.touches.length === 1 && isDrawingRef.current) {
      // 绘图模式下单指移动 = 画图
      const t = e.touches[0];
      const pos = getCellPosFromClient(t.clientX, t.clientY);
      if (!pos) {
        lastCellRef.current = null;
        return;
      }
      if (lastCellRef.current && lastCellRef.current.col === pos.col && lastCellRef.current.row === pos.row) {
        return;
      }

      if (tool === 'brush' || tool === 'eraser') {
        const colorVal = tool === 'brush' ? currentColorIdx : null;
        if (lastCellRef.current) {
          const { col: c0, row: r0 } = lastCellRef.current;
          const { col: c1, row: r1 } = pos;
          const dx = Math.abs(c1 - c0);
          const dy = Math.abs(r1 - r0);
          const steps = Math.max(dx, dy);
          for (let i = 1; i <= steps; i++) {
            const tt = i / steps;
            const c = Math.round(c0 + (c1 - c0) * tt);
            const r = Math.round(r0 + (r1 - r0) * tt);
            if (c >= 0 && c < cols && r >= 0 && r < rows) {
              paintPixel(c, r, colorVal);
            }
          }
        } else {
          paintPixel(pos.col, pos.row, colorVal);
        }
      }

      lastCellRef.current = pos;
    } else if (e.touches.length === 1 && touchPanRef.current.active) {
      // 触屏单指平移（降低灵敏度）
      const t = e.touches[0];
      const PAN_SENSITIVITY = 0.8;
      const dx = (t.clientX - touchPanRef.current.lastX) * PAN_SENSITIVITY;
      const dy = (t.clientY - touchPanRef.current.lastY) * PAN_SENSITIVITY;
      offsetXRef.current += dx;
      offsetYRef.current += dy;
      touchPanRef.current.lastX = t.clientX;
      touchPanRef.current.lastY = t.clientY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        touchPanRef.current.moved = true;
      }
      forceUpdateView();
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      touchPinchRef.current.active = false;
    }
    if (e.touches.length === 0) {
      touchPanRef.current.active = false;
      isDrawingRef.current = false;
      lastCellRef.current = null;
    }
  };

  // 键盘快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 不在输入框里才处理工具快捷键
      if (
        document.activeElement &&
        (document.activeElement.tagName === 'INPUT' ||
          document.activeElement.tagName === 'TEXTAREA')
      ) {
        return;
      }

      // Ctrl+Z 撤销
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      // Ctrl+Shift+Z 重做
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        redo();
        return;
      }

      // 工具快捷键
      const key = e.key.toLowerCase();
      if (key === 'p') {
        e.preventDefault();
        setTool('brush');
        return;
      }
      if (key === 'e') {
        e.preventDefault();
        setTool('eraser');
        return;
      }
      if (key === 'i') {
        e.preventDefault();
        setTool('picker');
        return;
      }
      if (key === 'f') {
        e.preventDefault();
        setTool('fill');
        return;
      }

      // + / = 放大
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        zoomAtCenter(scaleRef.current * 1.1);
        return;
      }
      // - 缩小
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomAtCenter(scaleRef.current / 1.1);
        return;
      }
      // 0 重置视图
      if (e.key === '0') {
        e.preventDefault();
        fitViewToScreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, zoomAtCenter, fitViewToScreen]);

  // 变换
  const flipHorizontal = () => {
    pushHistory(grid);
    setGrid((prev) => prev.map((row) => [...row].reverse()));
  };

  const flipVertical = () => {
    pushHistory(grid);
    setGrid((prev) => [...prev].reverse());
  };

  const rotate90 = () => {
    pushHistory(grid);
    const newCols = rows;
    const newRows = cols;
    const newGrid: Grid = createEmptyGrid(newCols, newRows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        newGrid[c][rows - 1 - r] = grid[r][c];
      }
    }
    setCols(newCols);
    setRows(newRows);
    setGrid(newGrid);
    // 旋转后自动适配视图
    setTimeout(() => fitViewToScreen(), 10);
  };

  // 参考底图上传
  const handleRefUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const url = ev.target?.result as string;
      setRefImageUrl(url);

      // 读取图片尺寸，用于：1) 自动按比例调整画布  2) 限制画布最大尺寸
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        // 保存原图引用，用于取色
        refImageRef.current = img;

        const imgW = img.naturalWidth;
        const imgH = img.naturalHeight;
        setRefImageSize({ width: imgW, height: imgH });

        // 自动按比例调整画布尺寸（误差在 10% 以内）
        // 目标：在不超过图片像素的前提下，选一个合理的整数格数
        const ratio = imgW / imgH;

        // 基于图片长边选一个合适的基准格数（范围 40~200，根据图片分辨率自适应）
        const maxSide = Math.max(imgW, imgH);
        // 图片分辨率大，目标格数也大；大致 1 像素 ≈ 1 格，但上限给个合理值
        let targetLong = Math.min(maxSide, 200);
        if (targetLong < 30) targetLong = 30;

        let longSide = targetLong;
        let shortSide = Math.round(longSide / ratio);

        // 校验比例误差是否在 10% 以内
        const actualRatio = longSide / shortSide;
        const err = Math.abs(actualRatio - ratio) / ratio;
        if (err > 0.1) {
          // 微调短边让比例更接近
          shortSide = Math.round(longSide / ratio);
        }

        // 确保不超过图片像素尺寸
        const finalW = imgW >= imgH ? Math.min(longSide, imgW) : Math.min(shortSide, imgW);
        const finalH = imgW >= imgH ? Math.min(shortSide, imgH) : Math.min(longSide, imgH);

        // 至少 1 格
        const fw = Math.max(1, Math.round(finalW));
        const fh = Math.max(1, Math.round(finalH));

        setCols(fw);
        setRows(fh);
        setGrid(createEmptyGrid(fw, fh));
        undoStackRef.current = [];
        redoStackRef.current = [];
        setTimeout(() => fitViewToScreen(), 10);
      };
      img.src = url;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // 图片转拼豆
  const convertImage = () => {
    if (!refImageUrl) {
      toast('请先上传参考底图');
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const offCanvas = document.createElement('canvas');
      offCanvas.width = cols;
      offCanvas.height = rows;
      const octx = offCanvas.getContext('2d');
      if (!octx) return;
      octx.drawImage(img, 0, 0, cols, rows);
      const imgData = octx.getImageData(0, 0, cols, rows);
      const data = imgData.data;

      pushHistory(grid);

      // 确定使用的阈值
      let threshold;
      if (imageType === 'auto') {
        // 自动检测：复用 detectGridSize 检测网格结构
        const fullCanvas = document.createElement('canvas');
        fullCanvas.width = img.naturalWidth;
        fullCanvas.height = img.naturalHeight;
        const fullCtx = fullCanvas.getContext('2d');
        if (fullCtx) {
          fullCtx.drawImage(img, 0, 0);
          const fullImgData = fullCtx.getImageData(0, 0, fullCanvas.width, fullCanvas.height);
          const gridSize = detectGridSize(fullImgData.data, fullCanvas.width, fullCanvas.height);

          if (gridSize) {
            threshold = WHITESPACE_THRESHOLDS.perlerFinished;
            setDetectedImageType('perler-finished');
            toast.success('检测到拼豆图结构，使用宽松留白阈值');
          } else {
            threshold = WHITESPACE_THRESHOLDS.normal;
            setDetectedImageType('normal');
            toast.info('未检测到拼豆图结构，使用严格留白阈值');
          }
        } else {
          threshold = WHITESPACE_THRESHOLDS.normal;
        }
      } else if (imageType === 'perler-finished') {
        threshold = WHITESPACE_THRESHOLDS.perlerFinished;
      } else {
        threshold = WHITESPACE_THRESHOLDS.normal;
      }

      const fullResult: Grid = createEmptyGrid(cols, rows);
      const countMap = new Map<number, number>();

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = (r * cols + c) * 4;
          const red = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];

          // 透明像素跳过
          if (a < 10) {
            fullResult[r][c] = null;
            continue;
          }

          // 检测接近白色的像素（可能是空白背景）
          // 如果颜色很浅且饱和度低，视为空白
          const brightness = (red + g + b) / 3;
          const maxChannel = Math.max(red, g, b);
          const minChannel = Math.min(red, g, b);
          const saturation = maxChannel - minChannel;

          // 使用动态阈值：亮度高且饱和度低的像素视为空白
          if (brightness > threshold.brightness && saturation < threshold.saturation) {
            fullResult[r][c] = null;
            continue;
          }

          let bestIdx = 0;
          let minDist = Infinity;
          for (let ci = 0; ci < PERLER_COLORS.length; ci++) {
            const col = PERLER_COLORS[ci];
            const d = rgbDistance(red, g, b, col.r, col.g, col.b);
            if (d < minDist) {
              minDist = d;
              bestIdx = ci;
            }
          }

          fullResult[r][c] = bestIdx;
          countMap.set(bestIdx, (countMap.get(bestIdx) || 0) + 1);
        }
      }

      const sortedColors = Array.from(countMap.entries()).sort((a, b) => b[1] - a[1]);
      if (sortedColors.length > maxColors) {
        const kept = new Set(sortedColors.slice(0, maxColors).map(([idx]) => idx));
        const keptArr = Array.from(kept);

        // 确保有保留的颜色
        if (keptArr.length > 0) {
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const v = fullResult[r][c];
              if (v === null || kept.has(v)) continue;

              // 获取原始颜色，如果无效则使用第一个保留颜色
              const orig = PERLER_COLORS[v];
              if (!orig) {
                fullResult[r][c] = keptArr[0];
                continue;
              }

              // 找最接近的保留颜色
              let best = keptArr[0];
              let bestD = Infinity;
              for (const ki of keptArr) {
                const kc = PERLER_COLORS[ki];
                if (!kc) continue;
                const d = rgbDistance(orig.r, orig.g, orig.b, kc.r, kc.g, kc.b);
                if (d < bestD) {
                  bestD = d;
                  best = ki;
                }
              }
              fullResult[r][c] = best;
            }
          }
        }
      }

      setGrid(fullResult);
    };
    img.src = refImageUrl;
  };

  // 自动识别拼豆图
  const autoDetectPerlerBeads = () => {
    if (!refImageUrl) {
      toast('请先上传图片');
      return;
    }
    setIsAutoDetecting(true);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imgData.data;

        // 1. 检测网格：找到颜色变化明显的边缘
        // 简化方法：假设拼豆图是规则的网格，检测网格线
        const gridSize = detectGridSize(data, canvas.width, canvas.height);

        if (!gridSize) {
          toast.error('未能检测到网格结构，请确保图片是拼豆图');
          setIsAutoDetecting(false);
          return;
        }

        const { cols: detectedCols, rows: detectedRows, cellSize } = gridSize;

        // 2. 对每个格子取主色
        const result: Grid = createEmptyGrid(detectedCols, detectedRows);

        for (let r = 0; r < detectedRows; r++) {
          for (let c = 0; c < detectedCols; c++) {
            const cellX = Math.round(c * cellSize + cellSize / 2);
            const cellY = Math.round(r * cellSize + cellSize / 2);

            if (cellX >= canvas.width || cellY >= canvas.height) continue;

            // 取格子中心区域的平均颜色
            const avgColor = getAverageColor(data, canvas.width, canvas.height, cellX, cellY, Math.floor(cellSize / 2));
            if (!avgColor) continue;

            // 匹配到 Mard 色号
            const matchedIdx = matchColor(avgColor.r, avgColor.g, avgColor.b);
            result[r][c] = matchedIdx;
          }
        }

        // 3. 应用结果
        setCols(detectedCols);
        setRows(detectedRows);
        setGrid(result);
        setRefImageSize(null); // 清除图片尺寸限制，允许用户自由调整
        undoStackRef.current = [];
        redoStackRef.current = [];

        toast.success(`识别完成：${detectedCols}×${detectedRows} 格`);
        setTimeout(() => fitViewToScreen(), 10);
      } catch (error) {
        console.error('自动识别失败:', error);
        toast.error('自动识别失败');
      }
      setIsAutoDetecting(false);
    };
    img.onerror = () => {
      toast.error('图片加载失败');
      setIsAutoDetecting(false);
    };
    img.src = refImageUrl;
  };

  // 检测网格大小
  const detectGridSize = (data: Uint8ClampedArray, width: number, height: number) => {
    // 检测水平和垂直方向的边缘线位置

    // 1. 检测水平线位置
    const hLines: number[] = [];
    for (let y = 1; y < height; y++) {
      let edgeStrength = 0;
      for (let x = 0; x < width; x++) {
        const idx1 = (y * width + x) * 4;
        const idx2 = ((y - 1) * width + x) * 4;
        edgeStrength += Math.abs(data[idx1] - data[idx2]) +
                        Math.abs(data[idx1 + 1] - data[idx2 + 1]) +
                        Math.abs(data[idx1 + 2] - data[idx2 + 2]);
      }
      if (edgeStrength > width * 30) {
        hLines.push(y);
      }
    }

    // 2. 检测垂直线位置
    const vLines: number[] = [];
    for (let x = 1; x < width; x++) {
      let edgeStrength = 0;
      for (let y = 0; y < height; y++) {
        const idx1 = (y * width + x) * 4;
        const idx2 = (y * width + x - 1) * 4;
        edgeStrength += Math.abs(data[idx1] - data[idx2]) +
                        Math.abs(data[idx1 + 1] - data[idx2 + 1]) +
                        Math.abs(data[idx1 + 2] - data[idx2 + 2]);
      }
      if (edgeStrength > height * 30) {
        vLines.push(x);
      }
    }

    // 3. 计算网格单元大小
    const getSpacing = (lines: number[]) => {
      if (lines.length < 2) return null;

      const spacings: number[] = [];
      for (let i = 1; i < lines.length; i++) {
        spacings.push(lines[i] - lines[i - 1]);
      }

      // 找最常见的间距
      const counts = new Map<number, number>();
      spacings.forEach(s => {
        const rounded = Math.round(s);
        counts.set(rounded, (counts.get(rounded) || 0) + 1);
      });

      let maxCount = 0, mostCommon = 0;
      counts.forEach((count, spacing) => {
        if (count > maxCount) {
          maxCount = count;
          mostCommon = spacing;
        }
      });

      // 验证一致性：大部分间距应该接近 mostCommon
      const tolerance = mostCommon * 0.2;
      let consistentCount = 0;
      spacings.forEach(s => {
        if (Math.abs(s - mostCommon) <= tolerance) consistentCount++;
      });

      if (spacings.length > 0 && consistentCount / spacings.length > 0.7) {
        return mostCommon;
      }
      return null;
    };

    const hSpacing = getSpacing(hLines);
    const vSpacing = getSpacing(vLines);

    // 4. 验证两个方向的间距
    if (!hSpacing || !vSpacing) return null;

    // 间距应该相近
    if (Math.abs(hSpacing - vSpacing) > Math.max(hSpacing, vSpacing) * 0.2) {
      return null;
    }

    const cellSize = Math.round((hSpacing + vSpacing) / 2);
    if (cellSize < 5 || cellSize > 100) return null;

    const cols = Math.round(width / cellSize);
    const rows = Math.round(height / cellSize);

    // 基本验证
    if (cols < 5 || cols > 300 || rows < 5 || rows > 300) return null;

    // 检测到的网格应该覆盖大部分图像
    const coverageW = cols * cellSize / width;
    const coverageH = rows * cellSize / height;
    if (coverageW < 0.9 || coverageH < 0.9) return null;

    return { cols, rows, cellSize };
  };

  // 获取区域平均颜色
  const getAverageColor = (data: Uint8ClampedArray, width: number, height: number, cx: number, cy: number, radius: number) => {
    let r = 0, g = 0, b = 0, count = 0;

    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= width || y < 0 || y >= height) continue;

        const idx = (y * width + x) * 4;
        r += data[idx];
        g += data[idx + 1];
        b += data[idx + 2];
        count++;
      }
    }

    if (count === 0) return null;
    return { r: Math.round(r / count), g: Math.round(g / count), b: Math.round(b / count) };
  };

  // 匹配颜色到 Mard 色号
  const matchColor = (r: number, g: number, b: number): number => {
    let bestIdx = 0;
    let minDist = Infinity;

    for (let ci = 0; ci < PERLER_COLORS.length; ci++) {
      const col = PERLER_COLORS[ci];
      const d = rgbDistance(r, g, b, col.r, col.g, col.b);
      if (d < minDist) {
        minDist = d;
        bestIdx = ci;
      }
    }

    return bestIdx;
  };

  // 用料统计
  const colorStats = useMemo(() => {
    const map = new Map<number, number>();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c];
        if (v !== null) {
          map.set(v, (map.get(v) || 0) + 1);
        }
      }
    }
    return Array.from(map.entries())
      .map(([idx, count]) => ({ color: PERLER_COLORS[idx], count }))
      .sort((a, b) => {
        const codeA = a.color.code;
        const codeB = b.color.code;
        const letterA = codeA.charAt(0);
        const letterB = codeB.charAt(0);
        const numA = parseInt(codeA.slice(1)) || 0;
        const numB = parseInt(codeB.slice(1)) || 0;
        if (letterA !== letterB) return letterA.localeCompare(letterB);
        return numA - numB;
      });
  }, [grid, rows, cols]);

  const totalBeads = useMemo(
    () => colorStats.reduce((s, x) => s + x.count, 0),
    [colorStats],
  );

  // 替换颜色
  const [replaceFromIdx, setReplaceFromIdx] = useState<number | null>(null);
  const [showReplacePicker, setShowReplacePicker] = useState(false);

  const replaceColor = (fromIdx: number, toIdx: number) => {
    pushHistory(grid);
    setGrid((prev) => {
      const newGrid = cloneGrid(prev);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (newGrid[r][c] === fromIdx) {
            newGrid[r][c] = toIdx;
          }
        }
      }
      return newGrid;
    });
    toast.success(`已将 ${PERLER_COLORS[fromIdx].code} 替换为 ${PERLER_COLORS[toIdx].code}`);
  };

  // 导出 PNG
  const exportPNG = () => {
    const padding = showRuler ? RULER_SIZE + 10 : 20;
    const legendH = Math.ceil(colorStats.length / 8) * 30 + 40;
    const outW = canvasW + padding * 2 + (showRuler ? RULER_SIZE : 0);
    const outH = canvasH + padding * 2 + (showRuler ? RULER_SIZE : 0) + legendH;

    const offCanvas = document.createElement('canvas');
    offCanvas.width = outW;
    offCanvas.height = outH;
    const ctx = offCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    const drawX = padding + (showRuler ? RULER_SIZE : 0);
    const drawY = padding + (showRuler ? RULER_SIZE : 0);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c];
        if (v === null) continue;
        const color = PERLER_COLORS[v];
        const x = drawX + c * CELL_SIZE;
        const y = drawY + r * CELL_SIZE;

        // H1 透明色特殊处理
        if (color.isTransparent) {
          ctx.strokeStyle = '#999';
          ctx.lineWidth = 0.5;
          ctx.setLineDash([2, 2]);
          ctx.strokeRect(x + 0.5, y + 0.5, CELL_SIZE - 1, CELL_SIZE - 1);
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = color.hex;
          ctx.fillRect(x, y, CELL_SIZE, CELL_SIZE);
        }
      }
    }

    if (showGrid) {
      ctx.strokeStyle = 'rgba(0,0,0,0.2)';
      ctx.lineWidth = 0.5;
      for (let c = 0; c <= cols; c++) {
        const x = drawX + c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, drawY);
        ctx.lineTo(x, drawY + canvasH);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r++) {
        const y = drawY + r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(drawX, y);
        ctx.lineTo(drawX + canvasW, y);
        ctx.stroke();
      }
      ctx.strokeStyle = '#ff6b00';
      ctx.lineWidth = 1.5;
      for (let c = 0; c <= cols; c += 10) {
        const x = drawX + c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, drawY);
        ctx.lineTo(x, drawY + canvasH);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r += 10) {
        const y = drawY + r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(drawX, y);
        ctx.lineTo(drawX + canvasW, y);
        ctx.stroke();
      }
    }

    if (showRuler) {
      ctx.fillStyle = '#f5f5f5';
      ctx.fillRect(drawX - RULER_SIZE, drawY - RULER_SIZE, canvasW + RULER_SIZE, RULER_SIZE);
      ctx.fillRect(drawX - RULER_SIZE, drawY - RULER_SIZE, RULER_SIZE, canvasH + RULER_SIZE);

      ctx.strokeStyle = '#999';
      ctx.fillStyle = '#333';
      ctx.font = 'bold 10px Consolas, Monaco, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let c = 0; c <= cols; c++) {
        const x = drawX + c * CELL_SIZE;
        const isBig = c % 10 === 0;
        const tickH = isBig ? 12 : 6;
        ctx.beginPath();
        ctx.moveTo(x - 0.5, drawY - tickH);
        ctx.lineTo(x - 0.5, drawY);
        ctx.stroke();
        if (isBig && c < cols) {
          ctx.fillStyle = '#ff6b00';
          ctx.fillText(String(c), x + CELL_SIZE / 2, drawY - RULER_SIZE / 2);
          ctx.fillStyle = '#333';
        }
      }

      ctx.textAlign = 'center';
      for (let r = 0; r <= rows; r++) {
        const y = drawY + r * CELL_SIZE;
        const isBig = r % 10 === 0;
        const tickW = isBig ? 12 : 6;
        ctx.beginPath();
        ctx.moveTo(drawX - tickW, y - 0.5);
        ctx.lineTo(drawX, y - 0.5);
        ctx.stroke();
        if (isBig && r < rows) {
          ctx.fillStyle = '#ff6b00';
          ctx.save();
          ctx.translate(drawX - RULER_SIZE / 2, y + CELL_SIZE / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(String(r), 0, 0);
          ctx.restore();
          ctx.fillStyle = '#333';
        }
      }

      ctx.strokeStyle = '#ff6b00';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        drawX - RULER_SIZE - 0.5,
        drawY - RULER_SIZE - 0.5,
        canvasW + RULER_SIZE + 1,
        canvasH + RULER_SIZE + 1,
      );
    }

    if (showColorNumber) {
      ctx.font = 'bold 9px Consolas, Monaco, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const v = grid[r][c];
          if (v === null) continue;
          const color = PERLER_COLORS[v];
          ctx.fillStyle = isLightColor(color.r, color.g, color.b) ? '#000' : '#fff';
          ctx.fillText(
            color.code,
            drawX + c * CELL_SIZE + CELL_SIZE / 2,
            drawY + r * CELL_SIZE + CELL_SIZE / 2,
          );
        }
      }
    }

    const legendY = drawY + canvasH + 20;
    ctx.fillStyle = '#000';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`用料清单 (共 ${totalBeads} 颗, ${colorStats.length} 色)`, drawX, legendY);

    const colCount = 8;
    const itemW = (outW - padding * 2 - (showRuler ? RULER_SIZE : 0)) / colCount;
    ctx.font = '11px sans-serif';
    colorStats.forEach((s, i) => {
      const col = i % colCount;
      const row = Math.floor(i / colCount);
      const ix = drawX + col * itemW;
      const iy = legendY + 28 + row * 28;
      ctx.fillStyle = s.color.hex;
      ctx.fillRect(ix, iy, 16, 16);
      ctx.strokeStyle = '#999';
      ctx.lineWidth = 0.5;
      ctx.strokeRect(ix + 0.5, iy + 0.5, 15, 15);
      ctx.fillStyle = '#000';
      ctx.fillText(`${s.color.code} ×${s.count}`, ix + 22, iy + 2);
    });

    const link = document.createElement('a');
    link.download = `perler-bead-${cols}x${rows}.png`;
    link.href = offCanvas.toDataURL('image/png');
    link.click();
  };

  // 保存工程 JSON
  const saveProject = () => {
    const data = {
      version: 1,
      cols,
      rows,
      grid,
      settings: {
        showGrid,
        showRuler,
        showColorNumber,
        previewMode,
      },
    };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `perler-project-${cols}x${rows}.json`;
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
  };

  // 读取工程
  const loadProject = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target?.result as string);
        if (data.cols && data.rows && data.grid) {
          const c = Math.max(1, Math.round(data.cols));
          const r = Math.max(1, Math.round(data.rows));
          setCols(c);
          setRows(r);
          setGrid(data.grid as Grid);
          if (data.settings) {
            setShowGrid(!!data.settings.showGrid);
            setShowRuler(!!data.settings.showRuler);
            setShowColorNumber(!!data.settings.showColorNumber);
            if (data.settings.previewMode) {
              setPreviewMode(data.settings.previewMode as PreviewMode);
            }
          }
          undoStackRef.current = [];
          redoStackRef.current = [];
          setTimeout(() => fitViewToScreen(), 10);
        }
      } catch {
        toast('工程文件格式错误');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // 清空画布
  const clearCanvas = () => {
    pushHistory(grid);
    setGrid(createEmptyGrid(cols, rows));
  };

  // 打印
  const handlePrint = () => {
    const padding = showRuler ? RULER_SIZE + 10 : 20;
    const legendH = Math.ceil(colorStats.length / 8) * 30 + 40;
    const outW = canvasW + padding * 2 + (showRuler ? RULER_SIZE : 0);
    const outH = canvasH + padding * 2 + (showRuler ? RULER_SIZE : 0) + legendH;

    const offCanvas = document.createElement('canvas');
    offCanvas.width = outW;
    offCanvas.height = outH;
    const ctx = offCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    const drawX = padding + (showRuler ? RULER_SIZE : 0);
    const drawY = padding + (showRuler ? RULER_SIZE : 0);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c];
        if (v === null) continue;
        const color = PERLER_COLORS[v];
        const x = drawX + c * CELL_SIZE;
        const y = drawY + r * CELL_SIZE;

        // H1 透明色特殊处理
        if (color.isTransparent) {
          ctx.strokeStyle = '#999';
          ctx.lineWidth = 0.5;
          ctx.setLineDash([2, 2]);
          ctx.strokeRect(x + 0.5, y + 0.5, CELL_SIZE - 1, CELL_SIZE - 1);
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = color.hex;
          ctx.fillRect(x, y, CELL_SIZE, CELL_SIZE);
        }
      }
    }

    if (showGrid) {
      ctx.strokeStyle = 'rgba(0,0,0,0.2)';
      ctx.lineWidth = 0.5;
      for (let c = 0; c <= cols; c++) {
        const x = drawX + c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, drawY);
        ctx.lineTo(x, drawY + canvasH);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r++) {
        const y = drawY + r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(drawX, y);
        ctx.lineTo(drawX + canvasW, y);
        ctx.stroke();
      }
      ctx.strokeStyle = '#ff6b00';
      ctx.lineWidth = 1.5;
      for (let c = 0; c <= cols; c += 10) {
        const x = drawX + c * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(x, drawY);
        ctx.lineTo(x, drawY + canvasH);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r += 10) {
        const y = drawY + r * CELL_SIZE - 0.5;
        ctx.beginPath();
        ctx.moveTo(drawX, y);
        ctx.lineTo(drawX + canvasW, y);
        ctx.stroke();
      }
    }

    if (showRuler) {
      ctx.fillStyle = '#f5f5f5';
      ctx.fillRect(drawX - RULER_SIZE, drawY - RULER_SIZE, canvasW + RULER_SIZE, RULER_SIZE);
      ctx.fillRect(drawX - RULER_SIZE, drawY - RULER_SIZE, RULER_SIZE, canvasH + RULER_SIZE);

      ctx.strokeStyle = '#999';
      ctx.fillStyle = '#333';
      ctx.font = 'bold 10px Consolas, Monaco, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let c = 0; c <= cols; c++) {
        const x = drawX + c * CELL_SIZE;
        const isBig = c % 10 === 0;
        const tickH = isBig ? 12 : 6;
        ctx.beginPath();
        ctx.moveTo(x - 0.5, drawY - tickH);
        ctx.lineTo(x - 0.5, drawY);
        ctx.stroke();
        if (isBig && c < cols) {
          ctx.fillStyle = '#ff6b00';
          ctx.fillText(String(c), x + CELL_SIZE / 2, drawY - RULER_SIZE / 2);
          ctx.fillStyle = '#333';
        }
      }

      ctx.textAlign = 'center';
      for (let r = 0; r <= rows; r++) {
        const y = drawY + r * CELL_SIZE;
        const isBig = r % 10 === 0;
        const tickW = isBig ? 12 : 6;
        ctx.beginPath();
        ctx.moveTo(drawX - tickW, y - 0.5);
        ctx.lineTo(drawX, y - 0.5);
        ctx.stroke();
        if (isBig && r < rows) {
          ctx.fillStyle = '#ff6b00';
          ctx.save();
          ctx.translate(drawX - RULER_SIZE / 2, y + CELL_SIZE / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(String(r), 0, 0);
          ctx.restore();
          ctx.fillStyle = '#333';
        }
      }
    }

    if (showColorNumber) {
      ctx.font = 'bold 9px Consolas, Monaco, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const v = grid[r][c];
          if (v === null) continue;
          const color = PERLER_COLORS[v];
          ctx.fillStyle = isLightColor(color.r, color.g, color.b) ? '#000' : '#fff';
          ctx.fillText(
            color.code,
            drawX + c * CELL_SIZE + CELL_SIZE / 2,
            drawY + r * CELL_SIZE + CELL_SIZE / 2,
          );
        }
      }
    }

    const legendY = drawY + canvasH + 20;
    ctx.fillStyle = '#000';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`用料清单 (共 ${totalBeads} 颗, ${colorStats.length} 色)`, drawX, legendY);

    const colCount = 8;
    const itemW = (outW - padding * 2 - (showRuler ? RULER_SIZE : 0)) / colCount;
    ctx.font = '11px sans-serif';
    colorStats.forEach((s, i) => {
      const col = i % colCount;
      const row = Math.floor(i / colCount);
      const ix = drawX + col * itemW;
      const iy = legendY + 28 + row * 28;
      ctx.fillStyle = s.color.hex;
      ctx.fillRect(ix, iy, 16, 16);
      ctx.strokeStyle = '#999';
      ctx.lineWidth = 0.5;
      ctx.strokeRect(ix + 0.5, iy + 0.5, 15, 15);
      ctx.fillStyle = '#000';
      ctx.fillText(`${s.color.code} ×${s.count}`, ix + 22, iy + 2);
    });

    const printWin = window.open('', '_blank');
    if (!printWin) return;
    printWin.document.write(`
      <!DOCTYPE html>
      <html><head><title>拼豆图纸打印</title>
      <style>
        body { margin: 0; display: flex; justify-content: center; padding: 20px; }
        img { max-width: 100%; height: auto; }
        @media print {
          body { padding: 0; }
          @page { size: auto; margin: 10mm; }
        }
      </style></head><body>
      <img src="${offCanvas.toDataURL('image/png')}" />
      </body></html>
    `);
    printWin.document.close();
    printWin.focus();
    setTimeout(() => printWin.print(), 300);
  };

  const toolBtnClass = (active: boolean) =>
    `flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-150 border ${
      active
        ? 'bg-[#ff6b00] text-white border-[#ff6b00] shadow-[0_0_12px_rgba(255_107_0_0.4)]'
        : 'bg-[#2a2a2a] text-gray-300 border-[#3a3a3a] hover:bg-[#353535] hover:border-[#ff6b00]/50 hover:text-white active:scale-95'
    }`;

  const sectionTitle =
    'text-xs font-bold text-[#ff6b00] uppercase tracking-wider mb-2 flex items-center gap-1.5';
  const panelClass = 'bg-[#1e1e1e] rounded-xl border border-[#2a2a2a] p-3 shadow-lg';

  const scalePercent = Math.round(scaleRef.current * 100);

  return (
    <div
      className="h-screen w-screen bg-[#121212] text-gray-200 flex flex-col overflow-hidden select-none"
      style={{ touchAction: 'none' }}
    >
      {/* 顶栏 */}
      <header className="h-12 shrink-0 bg-[#1a1a1a] border-b border-[#2a2a2a] flex items-center px-4 gap-3 shadow-md z-10">
        <button
          onClick={() => setShowLeftPanel(!showLeftPanel)}
          className="md:hidden p-2 rounded-lg bg-[#2a2a2a] text-gray-300 hover:bg-[#3a3a3a]"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="w-8 h-8 rounded-lg bg-[#ff6b00] flex items-center justify-center font-bold text-white text-sm shadow-[0_0_12px_rgba(255_107_0_0.5)]">
          豆
        </div>
        <h1 className="font-bold text-base tracking-wide hidden sm:block">拼豆图纸编辑器</h1>
        <div className="ml-auto flex items-center gap-2 text-xs text-gray-400">
          <button
            onClick={() => setShowRightPanel(!showRightPanel)}
            className="md:hidden p-2 rounded-lg bg-[#2a2a2a] text-gray-300 hover:bg-[#3a3a3a]"
          >
            {showRightPanel ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <span>
            尺寸:{' '}
            <span className="text-[#ff6b00] font-mono font-bold">
              {cols} × {rows}
            </span>
          </span>
          <span className="text-gray-600">|</span>
          <span>
            缩放:{' '}
            <span className="text-[#ff6b00] font-mono font-bold">{scalePercent}%</span>
          </span>
          <span className="text-gray-600">|</span>
          <span>
            用豆:{' '}
            <span className="text-[#ff6b00] font-mono font-bold">{totalBeads}</span>
          </span>
        </div>
      </header>

      {/* 三栏主体 */}
      <div className="flex-1 flex min-h-0 relative">
        {/* 左栏 - 移动端可隐藏 */}
        <aside className={`${showLeftPanel ? 'block' : 'hidden'} md:block absolute md:relative z-20 h-full max-h-screen w-[260px] shrink-0 bg-[#161616] border-r border-[#2a2a2a] overflow-y-auto custom-scrollbar p-3 space-y-3`} style={{ top: 0, bottom: 0 }}>
          {/* 画布尺寸 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              画布尺寸
            </h2>
            <div className="flex gap-2 mb-2">
              <div className="flex-1">
                <label className="text-xs text-gray-400 block mb-1">
                  宽
                  {refImageSize && (
                    <span className="text-gray-600 ml-1">(≤{refImageSize.width})</span>
                  )}
                </label>
                <input
                  type="number"
                  min={1}
                  max={refImageSize ? refImageSize.width : undefined}
                  value={cols}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const v = parseInt(raw);
                    if (isNaN(v) || v < 1) {
                      setCols(1);
                    } else {
                      setCols(v);
                    }
                  }}
                  onBlur={(e) => {
                    const v = parseInt(e.target.value);
                    const finalV = isNaN(v) || v < 1 ? 60 : v;
                    const ok = changeSize(finalV, rows);
                    if (ok === false) {
                      // 校验失败，恢复输入框原值
                      e.target.value = String(cols);
                      setCols(cols);
                    }
                  }}
                  className="w-full bg-[#121212] border border-[#333] rounded-md px-2 py-1.5 text-sm text-white focus:border-[#ff6b00] focus:outline-none transition-colors"
                />
              </div>
              <div className="flex-1">
                <label className="text-xs text-gray-400 block mb-1">
                  高
                  {refImageSize && (
                    <span className="text-gray-600 ml-1">(≤{refImageSize.height})</span>
                  )}
                </label>
                <input
                  type="number"
                  min={1}
                  max={refImageSize ? refImageSize.height : undefined}
                  value={rows}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const v = parseInt(raw);
                    if (isNaN(v) || v < 1) {
                      setRows(1);
                    } else {
                      setRows(v);
                    }
                  }}
                  onBlur={(e) => {
                    const v = parseInt(e.target.value);
                    const finalV = isNaN(v) || v < 1 ? 60 : v;
                    const ok = changeSize(cols, finalV);
                    if (ok === false) {
                      e.target.value = String(rows);
                      setRows(rows);
                    }
                  }}
                  className="w-full bg-[#121212] border border-[#333] rounded-md px-2 py-1.5 text-sm text-white focus:border-[#ff6b00] focus:outline-none transition-colors"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {PRESETS.map((s) => {
                const disabled = !!(refImageSize && (s > refImageSize.width || s > refImageSize.height));
                return (
                  <button
                    key={s}
                    onClick={() => {
                      if (disabled) {
                        toast(
                          `画布尺寸不能大于参考图片的像素尺寸（图片 ${refImageSize!.width}×${refImageSize!.height}）`,
                        );
                        return;
                      }
                      changeSize(s, s);
                    }}
                    className={`px-2 py-1.5 text-xs rounded-md border transition-all duration-150 ${
                      cols === s && rows === s
                        ? 'bg-[#ff6b00]/20 text-[#ff6b00] border-[#ff6b00]'
                        : disabled
                          ? 'bg-[#1a1a1a] text-gray-700 border-[#222] cursor-not-allowed'
                          : 'bg-[#121212] text-gray-400 border-[#333] hover:border-[#ff6b00]/50 hover:text-white active:scale-95'
                    }`}
                  >
                    {s}×{s}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 视图控制 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              视图控制
            </h2>
            <div className="grid grid-cols-3 gap-2 mb-2">
              <button
                onClick={() => zoomAtCenter(scaleRef.current / 1.1)}
                className={toolBtnClass(false) + ' flex-col py-2'}
              >
                <ZoomOut className="w-4 h-4" />
                <span className="text-xs">缩小</span>
              </button>
              <button onClick={fitViewToScreen} className={toolBtnClass(false) + ' flex-col py-2'}>
                <Maximize2 className="w-4 h-4" />
                <span className="text-xs">适配</span>
              </button>
              <button
                onClick={() => zoomAtCenter(scaleRef.current * 1.1)}
                className={toolBtnClass(false) + ' flex-col py-2'}
              >
                <ZoomIn className="w-4 h-4" />
                <span className="text-xs">放大</span>
              </button>
            </div>
            <div className="text-xs text-gray-400 text-center">
              当前缩放: <span className="text-[#ff6b00] font-mono font-bold">{scalePercent}%</span>
            </div>
            <div className="mt-2 text-[10px] text-gray-500 space-y-0.5">
              <div>• 鼠标滚轮：缩放（指针为锚点）</div>
              <div>• 触控板捏合：缩放 / 双指滚动：平移</div>
              <div>• 右键/中键拖拽：平移视图</div>
              <div>• 触屏：单指平移 / 双指捏合缩放</div>
              <div>• +/-：放大缩小  0：重置视图</div>
            </div>
          </div>

          {/* 绘图工具 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              绘图工具
            </h2>
            <div className="grid grid-cols-4 gap-2 mb-2">
              <button
                onClick={() => setTool('brush')}
                className={toolBtnClass(tool === 'brush')}
                title="快捷键: P"
              >
                <Pencil className="w-4 h-4" />
                <span>画笔</span>
              </button>
              <button
                onClick={() => setTool('eraser')}
                className={toolBtnClass(tool === 'eraser')}
                title="快捷键: E"
              >
                <Eraser className="w-4 h-4" />
                <span>橡皮</span>
              </button>
              <button
                onClick={() => setTool('picker')}
                className={toolBtnClass(tool === 'picker')}
                title="快捷键: I"
              >
                <Pipette className="w-4 h-4" />
                <span>取色</span>
              </button>
              <button
                onClick={() => setTool('fill')}
                className={toolBtnClass(tool === 'fill')}
                title="快捷键: F"
              >
                <Paintbrush className="w-4 h-4" />
                <span>填色</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={undo} className={toolBtnClass(false) + ' justify-center'}>
                <Undo2 className="w-4 h-4" />
                <span>撤销</span>
              </button>
              <button onClick={redo} className={toolBtnClass(false) + ' justify-center'}>
                <Redo2 className="w-4 h-4" />
                <span>重做</span>
              </button>
            </div>
            <button
              onClick={clearCanvas}
              className="w-full mt-2 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-[#2a1a1a] text-red-400 border border-red-900/50 hover:bg-red-900/30 hover:border-red-600/50 transition-all active:scale-95"
            >
              <Trash2 className="w-4 h-4" />
              清空画布
            </button>
          </div>

          {/* 图案变换 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              图案变换
            </h2>
            <div className="grid grid-cols-3 gap-2">
              <button
                onClick={flipHorizontal}
                className={toolBtnClass(false) + ' flex-col py-3'}
              >
                <FlipHorizontal className="w-5 h-5" />
                <span className="text-xs">水平镜像</span>
              </button>
              <button onClick={flipVertical} className={toolBtnClass(false) + ' flex-col py-3'}>
                <FlipVertical className="w-5 h-5" />
                <span className="text-xs">垂直镜像</span>
              </button>
              <button onClick={rotate90} className={toolBtnClass(false) + ' flex-col py-3'}>
                <RotateCw className="w-5 h-5" />
                <span className="text-xs">90°旋转</span>
              </button>
            </div>
          </div>

          {/* 参考底图 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              参考底图
            </h2>
            {/* 图片类型选择 */}
            <div className="mb-3">
              <div className="text-xs text-gray-400 mb-2">图片类型</div>
              <div className="space-y-1.5">
                <button
                  onClick={() => setImageType('auto')}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-sm transition-all border ${
                    imageType === 'auto'
                      ? 'bg-[#ff6b00]/15 text-[#ff6b00] border-[#ff6b00]/40'
                      : 'bg-[#121212] text-gray-400 border-[#2a2a2a] hover:border-[#ff6b00]/30'
                  }`}
                >
                  <span>自动检测</span>
                  {detectedImageType && imageType === 'auto' && (
                    <span className="text-xs text-gray-500">
                      {detectedImageType === 'perler-finished' ? '(已检测：拼豆图)' : '(已检测：普通图片)'}
                    </span>
                  )}
                </button>

                <button
                  onClick={() => {
                    setImageType('normal');
                    setDetectedImageType(null);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-sm transition-all border ${
                    imageType === 'normal'
                      ? 'bg-[#ff6b00]/15 text-[#ff6b00] border-[#ff6b00]/40'
                      : 'bg-[#121212] text-gray-400 border-[#2a2a2a] hover:border-[#ff6b00]/30'
                  }`}
                >
                  <span>普通图片</span>
                  <span className="text-xs text-gray-500">严格留白</span>
                </button>

                <button
                  onClick={() => {
                    setImageType('perler-finished');
                    setDetectedImageType(null);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-sm transition-all border ${
                    imageType === 'perler-finished'
                      ? 'bg-[#ff6b00]/15 text-[#ff6b00] border-[#ff6b00]/40'
                      : 'bg-[#121212] text-gray-400 border-[#2a2a2a] hover:border-[#ff6b00]/30'
                  }`}
                >
                  <span>成品拼豆图</span>
                  <span className="text-xs text-gray-500">宽松留白</span>
                </button>
              </div>

              {/* 阈值说明 */}
              {imageType !== 'auto' && (
                <div className="mt-2 text-[10px] text-gray-500 space-y-0.5 px-2">
                  {imageType === 'normal' && (
                    <>
                      <div>• 亮度阈值：{WHITESPACE_THRESHOLDS.normal.brightness}</div>
                      <div>• 饱和度阈值：{WHITESPACE_THRESHOLDS.normal.saturation}</div>
                    </>
                  )}
                  {imageType === 'perler-finished' && (
                    <>
                      <div>• 亮度阈值：{WHITESPACE_THRESHOLDS.perlerFinished.brightness}</div>
                      <div>• 饱和度阈值：{WHITESPACE_THRESHOLDS.perlerFinished.saturation}</div>
                    </>
                  )}
                </div>
              )}
            </div>
            <label className="block w-full mb-2">
              <input
                type="file"
                accept="image/*"
                onChange={handleRefUpload}
                className="hidden"
              />
              <div className={toolBtnClass(false) + ' cursor-pointer w-full justify-center'}>
                <Upload className="w-4 h-4" />
                <span>上传图片</span>
              </div>
            </label>
            <div className="mb-2">
              <div className="flex justify-between text-xs text-gray-400 mb-1">
                <span>透明度</span>
                <span className="text-[#ff6b00] font-mono">{refOpacity}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={refOpacity}
                onChange={(e) => setRefOpacity(parseInt(e.target.value))}
                className="w-full accent-[#ff6b00] h-1.5"
              />
            </div>
            <div className="mb-2">
              <div className="flex justify-between text-xs text-gray-400 mb-1">
                <span>最大用色数</span>
                <span className="text-[#ff6b00] font-mono">{maxColors}</span>
              </div>
              <input
                type="range"
                min={2}
                max={64}
                value={maxColors}
                onChange={(e) => setMaxColors(parseInt(e.target.value))}
                className="w-full accent-[#ff6b00] h-1.5"
              />
            </div>
            <button
              onClick={convertImage}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-150 border ${
                refImageUrl
                  ? 'bg-[#ff6b00] text-white border-[#ff6b00] hover:bg-[#ff8020] active:scale-95 shadow-[0_0_12px_rgba(255_107_0_0.3)]'
                  : 'bg-[#2a2a2a] text-gray-400 border-[#333] hover:border-[#ff6b00]/50 hover:text-white active:scale-95'
              }`}
            >
              <Eye className="w-4 h-4" />
              一键转拼豆
            </button>
            <button
              onClick={autoDetectPerlerBeads}
              disabled={!refImageUrl || isAutoDetecting}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-150 border ${
                refImageUrl && !isAutoDetecting
                  ? 'bg-[#3a3a3a] text-gray-200 border-[#555] hover:bg-[#4a4a4a] hover:border-[#ff6b00]/30 active:scale-95'
                  : 'bg-[#2a2a2a] text-gray-500 border-[#333] cursor-not-allowed'
              }`}
            >
              {isAutoDetecting ? '识别中...' : '智能识别拼豆图'}
            </button>
          </div>

          {/* 显示选项 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              显示选项
            </h2>
            <div className="space-y-1.5">
              <button
                onClick={() => setShowGrid(!showGrid)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-sm transition-all border ${
                  showGrid
                    ? 'bg-[#ff6b00]/15 text-[#ff6b00] border-[#ff6b00]/40'
                    : 'bg-[#121212] text-gray-400 border-[#2a2a2a] hover:border-[#ff6b00]/30'
                }`}
              >
                <Grid3X3 className="w-4 h-4" />
                <span>网格线</span>
                <span className="ml-auto text-xs">{showGrid ? '开' : '关'}</span>
              </button>
              <button
                onClick={() => setShowRuler(!showRuler)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-sm transition-all border ${
                  showRuler
                    ? 'bg-[#ff6b00]/15 text-[#ff6b00] border-[#ff6b00]/40'
                    : 'bg-[#121212] text-gray-400 border-[#2a2a2a] hover:border-[#ff6b00]/30'
                }`}
              >
                <Ruler className="w-4 h-4" />
                <span>坐标标尺</span>
                <span className="ml-auto text-xs">{showRuler ? '开' : '关'}</span>
              </button>
              <button
                onClick={() => setShowColorNumber(!showColorNumber)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-sm transition-all border ${
                  showColorNumber
                    ? 'bg-[#ff6b00]/15 text-[#ff6b00] border-[#ff6b00]/40'
                    : 'bg-[#121212] text-gray-400 border-[#2a2a2a] hover:border-[#ff6b00]/30'
                }`}
              >
                <Hash className="w-4 h-4" />
                <span>色号数字</span>
                <span className="ml-auto text-xs">{showColorNumber ? '开' : '关'}</span>
              </button>
            </div>
            <div className="mt-2">
              <div className="text-xs text-gray-400 mb-1">预览模式</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setPreviewMode('square')}
                  className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all border ${
                    previewMode === 'square'
                      ? 'bg-[#ff6b00] text-white border-[#ff6b00]'
                      : 'bg-[#121212] text-gray-400 border-[#333] hover:border-[#ff6b00]/50 hover:text-white active:scale-95'
                  }`}
                >
                  <Square className="w-3.5 h-3.5" />
                  色块模式
                </button>
                <button
                  onClick={() => setPreviewMode('circle')}
                  className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all border ${
                    previewMode === 'circle'
                      ? 'bg-[#ff6b00] text-white border-[#ff6b00]'
                      : 'bg-[#121212] text-gray-400 border-[#333] hover:border-[#ff6b00]/50 hover:text-white active:scale-95'
                  }`}
                >
                  <Circle className="w-3.5 h-3.5" />
                  豆子模式
                </button>
              </div>
            </div>
          </div>

          {/* 导出 */}
          <div className={panelClass}>
            <h2 className={sectionTitle}>
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff6b00]"></span>
              导出功能
            </h2>
            <div className="space-y-2">
              <button onClick={exportPNG} className={toolBtnClass(false) + ' w-full justify-center'}>
                <Download className="w-4 h-4" />
                <span>导出 PNG 图纸</span>
              </button>
              <button onClick={saveProject} className={toolBtnClass(false) + ' w-full justify-center'}>
                <FileJson className="w-4 h-4" />
                <span>保存工程</span>
              </button>
              <label className="block w-full">
                <input
                  type="file"
                  accept=".json"
                  onChange={loadProject}
                  className="hidden"
                />
                <div className={toolBtnClass(false) + ' cursor-pointer w-full justify-center'}>
                  <Upload className="w-4 h-4" />
                  <span>读取工程</span>
                </div>
              </label>
              <button onClick={handlePrint} className={toolBtnClass(false) + ' w-full justify-center'}>
                <Printer className="w-4 h-4" />
                <span>打印预览</span>
              </button>
            </div>
          </div>
        </aside>

        {/* 中栏 - 画布区（视口） */}
        <main
          ref={viewportRef}
          className="flex-1 min-w-0 relative overflow-hidden bg-[#0d0d0d] cursor-crosshair"
          style={{
            backgroundImage:
              'radial-gradient(circle, #1a1a1a 1px, transparent 1px)',
            backgroundSize: '20px 20px',
            cursor: isPanningRef.current ? 'grabbing' : tool === 'picker' ? 'crosshair' : 'crosshair',
          }}
          onMouseDown={handleStageMouseDown}
          onMouseMove={handleStageMouseMove}
          onMouseUp={handleStageMouseUp}
          onMouseLeave={handleStageMouseUp}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          {/* 舞台（受缩放和平移控制） */}
          <div
            ref={stageRef}
            className="absolute top-0 left-0 origin-top-left will-change-transform pointer-events-none"
            style={{
              transform: `translate(${offsetXRef.current}px, ${offsetYRef.current}px) scale(${scaleRef.current})`,
            }}
          >
            <div
              className="relative pointer-events-auto"
              style={{
                paddingLeft: showRuler ? RULER_SIZE : 0,
                paddingTop: showRuler ? RULER_SIZE : 0,
              }}
            >
              {/* 横向标尺 */}
              {showRuler && (
                <canvas
                  ref={rulerHCanvasRef}
                  width={canvasW}
                  height={RULER_SIZE}
                  className="absolute top-0"
                  style={{ left: RULER_SIZE }}
                />
              )}
              {/* 纵向标尺 */}
              {showRuler && (
                <canvas
                  ref={rulerVCanvasRef}
                  width={RULER_SIZE}
                  height={canvasH}
                  className="absolute left-0"
                  style={{ top: RULER_SIZE }}
                />
              )}

              {/* 画布容器 */}
              <div
                className="relative border border-[#ff6b00]/30 shadow-[0_0_30px_rgba(255_107_0_0.15)]"
                style={{ width: canvasW, height: canvasH }}
              >
                {/* 底层：参考底图 */}
                <canvas
                  ref={bgCanvasRef}
                  width={canvasW}
                  height={canvasH}
                  className="absolute top-0 left-0"
                  style={{ zIndex: 1 }}
                />
                {/* 上层：像素图纸 */}
                <canvas
                  ref={fgCanvasRef}
                  width={canvasW}
                  height={canvasH}
                  className="absolute top-0 left-0"
                  style={{ zIndex: 2, pointerEvents: 'none' }}
                />
              </div>

              {/* 颜色图例 */}
              {colorStats.length > 0 && (
                <div className="mt-4 p-3 bg-[#1a1a1a] rounded-lg border border-[#2a2a2a] min-w-[200px]">
                  <div className="text-xs text-gray-400 mb-2 font-medium">
                    颜色图例 · 共{' '}
                    <span className="text-[#ff6b00] font-bold">{totalBeads}</span> 颗 ·{' '}
                    <span className="text-[#ff6b00] font-bold">{colorStats.length}</span> 色
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {colorStats.map((s) => (
                      <div key={s.color.id} className="flex items-center gap-1.5 text-xs">
                        <div
                          className="w-4 h-4 rounded-sm border border-white/20"
                          style={{ backgroundColor: s.color.hex }}
                        />
                        <span className="text-gray-300 font-mono">{s.color.code}</span>
                        <span className="text-gray-500">×{s.count}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 右下角 重置视图按钮 */}
          <button
            onClick={fitViewToScreen}
            className="absolute bottom-4 right-4 z-20 flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-[#1a1a1a]/90 text-gray-200 border border-[#ff6b00]/50 backdrop-blur-sm hover:bg-[#ff6b00]/20 hover:border-[#ff6b00] hover:text-white transition-all duration-150 active:scale-95 shadow-lg"
          >
            <Maximize2 className="w-4 h-4" />
            <span>重置视图</span>
          </button>

          {/* 左下角 缩放百分比 */}
          <div className="absolute bottom-4 left-4 z-20 px-3 py-1.5 rounded-lg bg-[#1a1a1a]/90 border border-[#333] backdrop-blur-sm text-xs text-gray-400 font-mono shadow-lg">
            {scalePercent}%
          </div>
        </main>

        {/* 右栏 - 色板 + 统计 - 移动端可隐藏 */}
        <aside className={`${showRightPanel ? 'block' : 'hidden'} md:block absolute md:relative right-0 z-20 h-full max-h-screen w-[260px] shrink-0 bg-[#161616] border-l border-[#2a2a2a] flex flex-col min-h-0`} style={{ top: 0, bottom: 0 }}>
          {/* 当前颜色 */}
          <div className="p-3 border-b border-[#2a2a2a]">
            <div className="text-xs text-gray-400 mb-2">当前颜色</div>
            <div className="flex items-center gap-3">
              <div
                className="w-12 h-12 rounded-lg border-2 shadow-[0_0_15px_rgba(255_107_0_0.4)]"
                style={{
                  backgroundColor: PERLER_COLORS[currentColorIdx].hex,
                  borderColor: '#ff6b00',
                }}
              />
              <div>
                <div className="text-white font-bold text-sm">
                  {PERLER_COLORS[currentColorIdx].code}
                </div>
                <div className="text-gray-400 text-xs">
                  {PERLER_COLORS[currentColorIdx].name}
                </div>
                <div className="text-gray-500 text-[10px] font-mono">
                  {PERLER_COLORS[currentColorIdx].hex}
                </div>
              </div>
            </div>
          </div>

          {/* 色板 */}
          <div className="p-3 max-h-[280px] overflow-y-auto custom-scrollbar">
            <div className="text-xs text-gray-400 mb-2 font-medium">拼豆色板 (共{PERLER_COLORS.length}色)</div>
            <div className="grid grid-cols-6 gap-1">
              {PERLER_COLORS.map((color, idx) => (
                <button
                  key={color.id}
                  onClick={() => setCurrentColorIdx(idx)}
                  title={`${color.code} ${color.name}`}
                  className={`aspect-square rounded-md border transition-all duration-100 relative group ${
                    currentColorIdx === idx
                      ? 'border-[#ff6b00] scale-110 shadow-[0_0_8px_rgba(255_107_0_0.6)] z-10'
                      : 'border-[#333] hover:border-[#ff6b00]/60 hover:scale-105'
                  }`}
                  style={{ backgroundColor: color.hex }}
                >
                  <span
                    className="absolute inset-0 flex items-center justify-center text-[8px] font-mono font-bold opacity-0 group-hover:opacity-100 transition-opacity"
                    style={{
                      color: isLightColor(color.r, color.g, color.b) ? '#000' : '#fff',
                    }}
                  >
                    {color.code}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* 用料统计 */}
          <div className="p-3 border-t border-[#2a2a2a] max-h-[200px] overflow-y-auto custom-scrollbar">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-[#ff6b00] uppercase tracking-wider">
                用料统计
              </span>
              <div className="flex items-center gap-2">
                {filterColorIdx !== null && (
                  <button
                    onClick={() => setFilterColorIdx(null)}
                    className="text-xs text-gray-400 hover:text-white underline"
                  >
                    清除筛选
                  </button>
                )}
                <span className="text-xs text-gray-500">
                  {totalBeads} 颗 / {colorStats.length} 色
                </span>
              </div>
            </div>
            {colorStats.length === 0 ? (
              <div className="text-xs text-gray-500 text-center py-4">画布为空</div>
            ) : (
              <div className="space-y-1">
                {colorStats.map((s) => (
                  <div
                    key={s.color.id}
                    className={`flex items-center gap-2 px-2 py-1 rounded-md transition-colors ${
                      filterColorIdx === s.color.id
                        ? 'bg-[#ff6b00]/30 border border-[#ff6b00]'
                        : 'bg-[#1a1a1a] hover:bg-[#222] border border-transparent'
                    }`}
                  >
                    <div
                      className="w-4 h-4 rounded-sm border border-white/20 shrink-0 cursor-pointer"
                      style={{ backgroundColor: s.color.hex }}
                      onClick={() => {
                        setCurrentColorIdx(s.color.id);
                        setFilterColorIdx(prev => prev === s.color.id ? null : s.color.id);
                      }}
                    />
                    <span
                      className="text-xs font-mono text-gray-300 w-8 cursor-pointer"
                      onClick={() => {
                        setCurrentColorIdx(s.color.id);
                        setFilterColorIdx(prev => prev === s.color.id ? null : s.color.id);
                      }}
                    >
                      {s.color.code}
                    </span>
                    <span
                      className="text-xs text-gray-500 flex-1 truncate cursor-pointer"
                      onClick={() => {
                        setCurrentColorIdx(s.color.id);
                        setFilterColorIdx(prev => prev === s.color.id ? null : s.color.id);
                      }}
                    >
                      {s.color.name}
                    </span>
                    <span className="text-xs text-[#ff6b00] font-mono font-bold shrink-0">
                      ×{s.count}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setReplaceFromIdx(s.color.id);
                        setShowReplacePicker(true);
                      }}
                      className="text-xs text-gray-500 hover:text-[#ff6b00] px-1 py-0.5 rounded hover:bg-[#ff6b00]/10 transition-colors"
                      title="替换为此颜色"
                    >
                      替换
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 颜色替换选择器弹窗 */}
      {showReplacePicker && replaceFromIdx !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
          onClick={() => setShowReplacePicker(false)}
        >
          <div
            className="bg-[#1e1e1e] rounded-xl border border-[#3a3a3a] p-4 max-w-md w-full mx-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white">选择替换颜色</h3>
              <button
                onClick={() => setShowReplacePicker(false)}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mb-3 flex items-center gap-3 p-2 bg-[#121212] rounded-lg">
              <span className="text-xs text-gray-400">将</span>
              <div
                className="w-6 h-6 rounded border border-white/20"
                style={{ backgroundColor: PERLER_COLORS[replaceFromIdx].hex }}
              />
              <span className="text-xs text-white font-mono">{PERLER_COLORS[replaceFromIdx].code}</span>
              <span className="text-xs text-gray-400">替换为</span>
            </div>

            <div className="grid grid-cols-8 gap-1.5 max-h-[300px] overflow-y-auto custom-scrollbar p-1">
              {PERLER_COLORS.map((color) => (
                <button
                  key={color.id}
                  onClick={() => {
                    replaceColor(replaceFromIdx, color.id);
                    setShowReplacePicker(false);
                    setReplaceFromIdx(null);
                  }}
                  disabled={color.id === replaceFromIdx}
                  className={`aspect-square rounded-md border transition-all ${
                    color.id === replaceFromIdx
                      ? 'border-gray-600 opacity-30 cursor-not-allowed'
                      : 'border-[#333] hover:border-[#ff6b00] hover:scale-105'
                  }`}
                  style={{ backgroundColor: color.hex }}
                  title={`${color.code} ${color.name}`}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 全局样式 */}
      <style>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 6px;
          height: 6px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: #121212;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #3a3a3a;
          border-radius: 3px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: #ff6b00;
        }
        input[type="range"] {
          -webkit-appearance: none;
          appearance: none;
          background: #2a2a2a;
          border-radius: 999px;
          outline: none;
        }
        input[type="range"]::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #ff6b00;
          cursor: pointer;
          box-shadow: 0 0 8px rgba(255,107,0,0.6);
        }
        input[type="range"]::-moz-range-thumb {
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #ff6b00;
          cursor: pointer;
          border: none;
          box-shadow: 0 0 8px rgba(255,107,0,0.6);
        }
        input[type="number"]::-webkit-inner-spin-button,
        input[type="number"]::-webkit-outer-spin-button {
          opacity: 1;
        }
      `}</style>
    </div>
  );
}
