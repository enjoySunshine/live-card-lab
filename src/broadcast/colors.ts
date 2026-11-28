/**
 * 切播层校色用的颜色与调色查找表（LUT）。
 *
 * 本模块只处理不透明的 RGBA 像素（alpha 固定为 255），所有颜色都以
 * [R, G, B, A] 四个 0-255 的整数表示。
 */

export type RGBA = readonly [number, number, number, number];

/** 把一条 RGBA 打包成单个整数，用作查找表的键（数组不能按值做 Map 键）。 */
export function packRGBA(pixel: ArrayLike<number>): number {
  return (pixel[0] * 256 + pixel[1]) * 256 * 256 + pixel[2] * 256 + pixel[3];
}

/** 原墨：方卡画上去时使用的三原色填充。 */
export const INK_RED: RGBA = [255, 0, 0, 255]; // ff0000ff
export const INK_GREEN: RGBA = [0, 255, 0, 255]; // 00ff00ff
export const INK_BLUE: RGBA = [0, 0, 255, 255]; // 0000ffff

/** 方卡黑边与圆点/红块之外的描边色。 */
export const INK_BLACK: RGBA = [0, 0, 0, 255]; // 000000ff

/** 校色后的方卡三色（也是圆点挂调色后的目标色）。 */
export const GRADED_RED: RGBA = [0x57, 0, 0, 255]; // 570000ff
export const GRADED_GREEN: RGBA = [0, 0x80, 0, 255]; // 008000ff
export const GRADED_BLUE: RGBA = [0, 0, 0x29, 255]; // 000029ff

/**
 * 同一张墨被压两遍后会掉到的颜色。这是验收里明确要退回的错误结果，
 * 正常流程任何一份导出都不允许出现，测试用它来证明没有二次压墨。
 */
export const DOUBLE_PRESSED_RED: RGBA = [0x1e, 0, 0, 255]; // 1e0000ff
export const DOUBLE_PRESSED_GREEN: RGBA = [0, 0x40, 0, 255]; // 004000ff
export const DOUBLE_PRESSED_BLUE: RGBA = [0, 0, 0x07, 255]; // 000007ff

/** 普通红块亮度收到一半后的固定色：不进校色，改完也必须保持。 */
export const BRIGHTNESS_HALF_RED: RGBA = [0x80, 0, 0, 255]; // 800000ff

/**
 * 调色 LUT：原墨 -> 校色后颜色。
 *
 * 黑边（000000ff）不在表中：调色遇到表外颜色一律原样透传，
 * 因此黑边在挂不挂调色的两份导出里都保持 000000ff。
 *
 * 注意校色后的三色（570000ff / 008000ff / 000029ff）同样不是表的键，
 * 所以对已经压过的缓冲再跑一次调色是幂等的——这正是「调色看见已经压过
 * 的方卡就停住」的实现基础。
 */
export const GRADING_LUT: ReadonlyMap<number, RGBA> = new Map<number, RGBA>([
  [packRGBA(INK_RED), GRADED_RED],
  [packRGBA(INK_GREEN), GRADED_GREEN],
  [packRGBA(INK_BLUE), GRADED_BLUE],
]);

/** 二次压墨的查找表，仅用于构造对照与回归测试，生产流程不得使用。 */
export const DOUBLE_PRESS_LUT: ReadonlyMap<number, RGBA> = new Map<
  number,
  RGBA
>([
  [packRGBA(GRADED_RED), DOUBLE_PRESSED_RED],
  [packRGBA(GRADED_GREEN), DOUBLE_PRESSED_GREEN],
  [packRGBA(GRADED_BLUE), DOUBLE_PRESSED_BLUE],
]);

/**
 * 对一整张 RGBA 缓冲执行一次调色。
 *
 * - 命中 {@link GRADING_LUT} 的像素（未校的原墨）被压成校色后颜色；
 * - 表外像素（黑边、已压过的方卡、亮度试片红块等）原样保留；
 * - 可传入 `isProtected`，落在受保护区域内的像素一律跳过，
 *   用来保证普通红块这类不进校色的试片永远不会被卷进压墨。
 *
 * 该函数是幂等的：对同一张缓冲连续执行任意次，结果与执行一次完全相同。
 */
export function gradeBuffer(
  data: Uint8ClampedArray | Uint8Array,
  options: {
    width: number;
    height: number;
    isProtected?: (x: number, y: number) => boolean;
  }
): void {
  const { width, height, isProtected } = options;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isProtected?.(x, y)) {
        continue;
      }
      const i = (y * width + x) * 4;
      const mapped = GRADING_LUT.get(packRGBA(data.subarray(i, i + 4)));
      if (mapped) {
        data[i] = mapped[0];
        data[i + 1] = mapped[1];
        data[i + 2] = mapped[2];
        data[i + 3] = mapped[3];
      }
    }
  }
}

/** 把亮度乘到一条不透明颜色上，结果四舍五入到整数，alpha 不变。 */
export function scaleBrightness(pixel: RGBA, factor: number): RGBA {
  return [
    Math.round(pixel[0] * factor),
    Math.round(pixel[1] * factor),
    Math.round(pixel[2] * factor),
    pixel[3],
  ];
}
