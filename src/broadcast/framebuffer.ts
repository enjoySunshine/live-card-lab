/**
 * 切播层的离屏帧缓冲与基础光栅化。
 *
 * 纯 TypeScript 实现，不依赖任何原生 canvas 后端，方便在 Node 下
 * 逐像素验收。缓冲按行优先存放 RGBA 四个通道。
 */

import { INK_BLACK, type RGBA } from './colors.ts';

export class FrameBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;

  constructor(width: number, height: number, fill: RGBA = [0, 0, 0, 0]) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = fill[0];
      this.data[i + 1] = fill[1];
      this.data[i + 2] = fill[2];
      this.data[i + 3] = fill[3];
    }
  }

  /** 读取 (x, y) 的 RGBA 副本；坐标越界时抛错，避免验收点错了位置还静默。 */
  pixelAt(x: number, y: number): RGBA {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      throw new RangeError(`像素坐标越界: (${x}, ${y})`);
    }
    const i = (y * this.width + x) * 4;
    return [this.data[i], this.data[i + 1], this.data[i + 2], this.data[i + 3]];
  }

  setPixel(x: number, y: number, pixel: RGBA): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return;
    }
    const i = (y * this.width + x) * 4;
    this.data[i] = pixel[0];
    this.data[i + 1] = pixel[1];
    this.data[i + 2] = pixel[2];
    this.data[i + 3] = pixel[3];
  }

  clone(): FrameBuffer {
    const copy = new FrameBuffer(this.width, this.height);
    copy.data.set(this.data);
    return copy;
  }
}

/** 轴对齐矩形区域，边界均为闭区间，用于受保护区域与采样判断。 */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function regionContains(region: Region, x: number, y: number): boolean {
  return (
    x >= region.x &&
    y >= region.y &&
    x < region.x + region.width &&
    y < region.y + region.height
  );
}

/**
 * 画一张带黑边的方卡。
 *
 * 方卡宽高固定 32x32，黑边落在最外一圈（1px），内部 30x30 为填充色，
 * 因此中心 (16,16) 离黑边还有一截，取中心采样永远采到填充而不是边。
 *
 * @param border 黑边颜色，默认 000000ff
 */
export function drawBorderedSquare(
  buffer: FrameBuffer,
  originX: number,
  originY: number,
  fill: RGBA,
  size = 32,
  border: RGBA = INK_BLACK
): Region {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const onBorder = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      buffer.setPixel(originX + x, originY + y, onBorder ? border : fill);
    }
  }
  return { x: originX, y: originY, width: size, height: size };
}

/**
 * 画一个实心圆点（无黑边）。圆内每一个像素都使用同一填充色，
 * 中心采样天然就是填充色本身。
 */
export function drawFilledCircle(
  buffer: FrameBuffer,
  centerX: number,
  centerY: number,
  radius: number,
  fill: RGBA
): Region {
  const r2 = radius * radius;
  for (let y = centerY - radius; y <= centerY + radius; y++) {
    for (let x = centerX - radius; x <= centerX + radius; x++) {
      const dx = x - centerX;
      const dy = y - centerY;
      if (dx * dx + dy * dy <= r2) {
        buffer.setPixel(x, y, fill);
      }
    }
  }
  const diameter = radius * 2 + 1;
  return {
    x: centerX - radius,
    y: centerY - radius,
    width: diameter,
    height: diameter,
  };
}

/** 画一个没有描边的普通实心色块（亮度试片用）。 */
export function drawFilledRect(
  buffer: FrameBuffer,
  region: Region,
  fill: RGBA
): Region {
  for (let y = 0; y < region.height; y++) {
    for (let x = 0; x < region.width; x++) {
      buffer.setPixel(region.x + x, region.y + y, fill);
    }
  }
  return { ...region };
}
