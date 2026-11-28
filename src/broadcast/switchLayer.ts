/**
 * 切播前这一层的场景与导出。
 *
 * 一层上共五样东西：
 * - 三张 32x32 带 1px 黑边的方卡（红/绿/蓝），今晚已经校过的样；
 * - 一个无黑边的绿色圆点，还没校的标记；
 * - 一块无黑边的普通红块，只对亮度用，不进校色。
 *
 * 三类元素在校色里的身份不同：
 * - 方卡＝已校样。两份导出（挂不挂调色）中心都必须是校色后的
 *   570000ff / 008000ff / 000029ff，黑边始终是 000000ff。
 * - 圆点＝未校标记。没挂调色必须留在原墨 00ff00ff，只有挂调色才压成
 *   008000ff。
 * - 普通红块＝亮度试片。不进校色，亮度一半固定 800000ff，任何导出都不变。
 *
 * 两种压墨策略都实现，且必须通过同一套验收、产出逐像素相同的两份导出：
 *
 * 1. 'prebaked'（默认）：方卡画上去时就压好（直接画校色后的墨），调色
 *    看见已经压过的颜色不在 LUT 键里，自然停住；圆点画原墨，仅在挂调色
 *    的导出里压；红块画亮度一半的颜色并登记为受保护区域。
 * 2. 'exportPass'：方卡先画原墨；没挂调色的那份导出时，只对方卡区域单独
 *    补压一次（圆点/红块不在方卡区域内，保持原样）；挂调色的那份对整张
 *    缓冲压一次，圆点在这一遍才被压。任何一张缓冲最多压一遍。
 *
 * 两条策略共用同一份幂等调色 LUT（见 colors.ts），从机制上杜绝：
 * - 两路压在同一张缓冲上（二次压墨 -> 1e0000ff / 004000ff / 000007ff）；
 * - 圆点被提前压掉（没挂调色就变成 008000ff）；
 * - 普通红块被卷进压墨（亮度一半不再是 800000ff）。
 */

import {
  BRIGHTNESS_HALF_RED,
  GRADED_BLUE,
  GRADED_GREEN,
  GRADED_RED,
  INK_BLUE,
  INK_GREEN,
  INK_RED,
  gradeBuffer,
  scaleBrightness,
  type RGBA,
} from './colors.ts';
import {
  FrameBuffer,
  drawBorderedSquare,
  drawFilledCircle,
  drawFilledRect,
  regionContains,
  type Region,
} from './framebuffer.ts';

export type GradingStrategy = 'prebaked' | 'exportPass';

/** 画布布局：三张方卡一排，圆点在右，亮度红块在第二排。 */
const CANVAS_WIDTH = 220;
const CANVAS_HEIGHT = 120;
const SQUARE_SIZE = 32;
const SQUARE_Y = 20;
const DOT_RADIUS = 12;

interface SquareSpec {
  kind: 'square';
  region: Region;
  rawInk: RGBA;
  gradedInk: RGBA;
}

export interface SwitchScene {
  strategy: GradingStrategy;
  /** 画完、尚未做任何导出补压的场景缓冲。 */
  buffer: FrameBuffer;
  squares: SquareSpec[];
  /** 圆点中心采样点。 */
  dotCenter: { x: number; y: number };
  /** 普通红块的中心采样点。 */
  referenceCenter: { x: number; y: number };
  /** 不进校色的受保护区域（普通红块）。 */
  protectedRegions: Region[];
}

/**
 * 画出切播前这一层。
 *
 * @param strategy prebaked：方卡直接画校色后的墨；exportPass：方卡画原墨
 */
export function renderSwitchScene(strategy: GradingStrategy): SwitchScene {
  const buffer = new FrameBuffer(CANVAS_WIDTH, CANVAS_HEIGHT);
  const prebaked = strategy === 'prebaked';

  const squareDefs: Array<{ rawInk: RGBA; gradedInk: RGBA }> = [
    { rawInk: INK_RED, gradedInk: GRADED_RED },
    { rawInk: INK_GREEN, gradedInk: GRADED_GREEN },
    { rawInk: INK_BLUE, gradedInk: GRADED_BLUE },
  ];

  const squares: SquareSpec[] = squareDefs.map((defs, index) => {
    const originX = 16 + index * 48;
    // prebaked：画上去就压好；exportPass：先画原墨，导出时再压
    const fill = prebaked ? defs.gradedInk : defs.rawInk;
    const region = drawBorderedSquare(
      buffer,
      originX,
      SQUARE_Y,
      fill,
      SQUARE_SIZE
    );
    return { kind: 'square', region, ...defs };
  });

  // 圆点是还没校的标记：两种策略下都画原墨 00ff00ff，只能在挂调色时压
  const dotCenter = { x: 176, y: SQUARE_Y + SQUARE_SIZE / 2 };
  drawFilledCircle(buffer, dotCenter.x, dotCenter.y, DOT_RADIUS, INK_GREEN);

  // 普通红块不进校色：亮度收到一半（800000ff），并登记为受保护区域
  const referenceRegion: Region = { x: 16, y: 72, width: 32, height: 32 };
  drawFilledRect(buffer, referenceRegion, scaleBrightness(INK_RED, 0.5));
  const referenceCenter = {
    x: referenceRegion.x + referenceRegion.width / 2,
    y: referenceRegion.y + referenceRegion.height / 2,
  };

  return {
    strategy,
    buffer,
    squares,
    dotCenter,
    referenceCenter,
    protectedRegions: [referenceRegion],
  };
}

/**
 * 导出一份帧。`graded` 表示这份导出是否挂上调色。
 *
 * 调色对任意一张缓冲最多执行一次；受保护区域（红块）永不参与。
 * 两种策略产出的两份导出逐像素一致。
 */
export function exportFrame(scene: SwitchScene, graded: boolean): FrameBuffer {
  const inProtectedRegion = (x: number, y: number) =>
    scene.protectedRegions.some((region) => regionContains(region, x, y));
  const inSquare = (x: number, y: number) =>
    scene.squares.some((spec) => regionContains(spec.region, x, y));

  if (scene.strategy === 'prebaked') {
    // 方卡已经是校色后的墨，LUT 里没有对应键，gradeBuffer 会原样放行；
    // 不挂调色就完全不压（圆点留在原墨）；挂调色只压到圆点的原墨。
    const out = scene.buffer.clone();
    if (graded) {
      gradeBuffer(out.data, {
        width: out.width,
        height: out.height,
        isProtected: inProtectedRegion,
      });
    }
    return out;
  }

  // exportPass：场景缓冲里方卡是原墨。
  const out = scene.buffer.clone();
  if (graded) {
    // 挂调色：整张缓冲压一遍。方卡原墨被压，圆点原墨也在这一遍被压；
    // 红块受保护不动。每张缓冲只压这一次。
    gradeBuffer(out.data, {
      width: out.width,
      height: out.height,
      isProtected: inProtectedRegion,
    });
  } else {
    // 没挂调色：只给方卡区域补压，让导播拿到校色后的墨；方卡之外的像素
    // （圆点、红块、空白）一律视为受保护，圆点因此留在原墨 00ff00ff。
    gradeBuffer(out.data, {
      width: out.width,
      height: out.height,
      isProtected: (x, y) => inProtectedRegion(x, y) || !inSquare(x, y),
    });
  }
  return out;
}

/** 受保护区域内的像素在两个缓冲之间必须完全一致（红块不进校色的硬性保证）。 */
export function assertProtectedRegionsUntouched(
  before: FrameBuffer,
  after: FrameBuffer,
  scene: SwitchScene
): void {
  for (const region of scene.protectedRegions) {
    for (let y = region.y; y < region.y + region.height; y++) {
      for (let x = region.x; x < region.x + region.width; x++) {
        const a = before.pixelAt(x, y).join(',');
        const b = after.pixelAt(x, y).join(',');
        if (a !== b) {
          throw new Error(`受保护区域 (${x}, ${y}) 被调色改动: ${a} -> ${b}`);
        }
      }
    }
  }
}

export { BRIGHTNESS_HALF_RED };
