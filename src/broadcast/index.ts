/**
 * 切播校色模块（broadcast switch layer）。
 *
 * 纯 TypeScript 的逐像素缓冲处理，不依赖原生 canvas 后端：
 * - colors.ts：原墨、校色后颜色与幂等调色 LUT
 * - framebuffer.ts：帧缓冲与方卡/圆点/红块光栅化
 * - switchLayer.ts：切播层场景、两种压墨策略与导出
 */

export * from './colors.ts';
export * from './framebuffer.ts';
export * from './switchLayer.ts';
