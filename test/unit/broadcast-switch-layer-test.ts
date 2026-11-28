import { assert } from 'chai';
import {
  BRIGHTNESS_HALF_RED,
  DOUBLE_PRESSED_BLUE,
  DOUBLE_PRESSED_GREEN,
  DOUBLE_PRESSED_RED,
  DOUBLE_PRESS_LUT,
  GRADED_BLUE,
  GRADED_GREEN,
  GRADED_RED,
  GRADING_LUT,
  INK_BLACK,
  INK_BLUE,
  INK_GREEN,
  INK_RED,
  gradeBuffer,
  packRGBA,
  scaleBrightness,
  type RGBA,
} from '../../src/broadcast/colors.ts';
import {
  FrameBuffer,
  drawBorderedSquare,
  drawFilledCircle,
  regionContains,
} from '../../src/broadcast/framebuffer.ts';
import {
  assertProtectedRegionsUntouched,
  exportFrame,
  renderSwitchScene,
  type GradingStrategy,
  type SwitchScene,
} from '../../src/broadcast/switchLayer.ts';

const STRATEGIES: GradingStrategy[] = ['prebaked', 'exportPass'];

/** 方卡中心：32x32 方卡最外圈是黑边，中心 (16,16) 落在内部填充上。 */
function squareCenter(scene: SwitchScene, index: number): RGBA {
  const region = scene.squares[index].region;
  return scene.buffer.pixelAt(region.x + 16, region.y + 16);
}

/** 方卡黑边上的采样点（左上角那一圈）。 */
function squareBorder(scene: SwitchScene, index: number): RGBA {
  const region = scene.squares[index].region;
  return scene.buffer.pixelAt(region.x, region.y);
}

function frameCenter(
  frame: FrameBuffer,
  point: { x: number; y: number }
): RGBA {
  return frame.pixelAt(point.x, point.y);
}

function expectRGBA(actual: RGBA, expected: RGBA, label: string): void {
  assert.deepEqual(
    Array.from(actual),
    Array.from(expected),
    `${label} 应为 ${expected.join(',')}，实际 ${Array.from(actual).join(',')}`
  );
}

describe('切播校色 LUT（colors）', function () {
  it('原墨到校色后颜色的映射与验收单完全一致', function () {
    assert.deepEqual(GRADING_LUT.get(packRGBA(INK_RED)), GRADED_RED);
    assert.deepEqual(GRADING_LUT.get(packRGBA(INK_GREEN)), GRADED_GREEN);
    assert.deepEqual(GRADING_LUT.get(packRGBA(INK_BLUE)), GRADED_BLUE);
  });

  it('黑边与已经压过的颜色都不是 LUT 的键，调色遇到它们必须停住', function () {
    for (const pixel of [
      INK_BLACK,
      GRADED_RED,
      GRADED_GREEN,
      GRADED_BLUE,
      BRIGHTNESS_HALF_RED,
    ]) {
      assert.isUndefined(
        GRADING_LUT.get(packRGBA(pixel)),
        `${pixel.join(',')} 不应再被调色压一次`
      );
    }
  });

  it('二次压墨的颜色就是验收单上要退回的 1e/40/07 三组', function () {
    assert.deepEqual(
      DOUBLE_PRESS_LUT.get(packRGBA(GRADED_RED)),
      DOUBLE_PRESSED_RED
    );
    assert.deepEqual(
      DOUBLE_PRESS_LUT.get(packRGBA(GRADED_GREEN)),
      DOUBLE_PRESSED_GREEN
    );
    assert.deepEqual(
      DOUBLE_PRESS_LUT.get(packRGBA(GRADED_BLUE)),
      DOUBLE_PRESSED_BLUE
    );
  });

  it('gradeBuffer 是幂等的：连跑两次等于跑一次，不会把同一张墨压两遍', function () {
    const once = new FrameBuffer(4, 4);
    const twice = new FrameBuffer(4, 4);
    gradeBuffer(once.data, { width: 4, height: 4 });
    gradeBuffer(twice.data, { width: 4, height: 4 });
    gradeBuffer(twice.data, { width: 4, height: 4 });
    assert.deepEqual(Array.from(twice.data), Array.from(once.data));
    // 空白缓冲本来就是透明黑，再确认压完不会出现二次压墨色
    for (const banned of [
      DOUBLE_PRESSED_RED,
      DOUBLE_PRESSED_GREEN,
      DOUBLE_PRESSED_BLUE,
    ]) {
      assert.isFalse(
        Array.from(twice.data).some(
          (_, i) =>
            i % 4 === 0 &&
            banned.every((channel, c) => twice.data[i + c] === channel)
        )
      );
    }
  });

  it('gradeBuffer 跳过受保护像素，并原样透传 LUT 之外的颜色', function () {
    const buffer = new FrameBuffer(3, 1);
    buffer.data.set([...INK_RED, ...INK_GREEN, ...BRIGHTNESS_HALF_RED]);
    gradeBuffer(buffer.data, {
      width: 3,
      height: 1,
      // 中间像素受保护
      isProtected: (x) => x === 1,
    });
    assert.deepEqual(Array.from(buffer.pixelAt(0, 0)), Array.from(GRADED_RED));
    assert.deepEqual(Array.from(buffer.pixelAt(1, 0)), Array.from(INK_GREEN));
    assert.deepEqual(
      Array.from(buffer.pixelAt(2, 0)),
      Array.from(BRIGHTNESS_HALF_RED)
    );
  });

  it('亮度收到一半：ff0000ff -> 800000ff', function () {
    assert.deepEqual(scaleBrightness(INK_RED, 0.5), BRIGHTNESS_HALF_RED);
  });
});

describe('切播层光栅化（framebuffer）', function () {
  it('32x32 方卡最外一圈是黑边，中心离黑边还有一截且为填充色', function () {
    const buffer = new FrameBuffer(40, 40);
    const region = drawBorderedSquare(buffer, 4, 4, INK_RED, 32);
    // 四条边的中点都在黑边上
    expectRGBA(buffer.pixelAt(region.x + 16, region.y), INK_BLACK, '上边');
    expectRGBA(buffer.pixelAt(region.x + 16, region.y + 31), INK_BLACK, '下边');
    expectRGBA(buffer.pixelAt(region.x, region.y + 16), INK_BLACK, '左边');
    expectRGBA(buffer.pixelAt(region.x + 31, region.y + 16), INK_BLACK, '右边');
    // 中心是填充
    expectRGBA(buffer.pixelAt(region.x + 16, region.y + 16), INK_RED, '中心');
  });

  it('圆点没有黑边：边缘与中心都是同一填充色', function () {
    const buffer = new FrameBuffer(40, 40);
    const region = drawFilledCircle(buffer, 20, 20, 8, INK_GREEN);
    expectRGBA(buffer.pixelAt(20, 20), INK_GREEN, '圆点中心');
    expectRGBA(buffer.pixelAt(region.x, region.y + 8), INK_GREEN, '圆点边缘');
  });
});

for (const strategy of STRATEGIES) {
  describe(`切播层验收（strategy=${strategy}）`, function () {
    let scene: SwitchScene;

    beforeEach(function () {
      scene = renderSwitchScene(strategy);
    });

    it('没挂调色的三张方卡：中心已是校色三色，黑边仍是纯黑', function () {
      const frame = exportFrame(scene, false);
      const expected = [GRADED_RED, GRADED_GREEN, GRADED_BLUE];
      scene.squares.forEach((spec, index) => {
        const region = spec.region;
        expectRGBA(
          frame.pixelAt(region.x + 16, region.y + 16),
          expected[index],
          `方卡${index}中心`
        );
        // 退回条件：中心停在原墨
        assert.notDeepEqual(
          Array.from(frame.pixelAt(region.x + 16, region.y + 16)),
          Array.from(spec.rawInk)
        );
        // 黑边四条边都还在，且没有被涂成 570000ff
        const borderPoints = [
          [region.x, region.y],
          [region.x + 31, region.y],
          [region.x, region.y + 31],
          [region.x + 31, region.y + 31],
        ];
        for (const [x, y] of borderPoints) {
          expectRGBA(frame.pixelAt(x, y), INK_BLACK, `方卡${index}黑边`);
        }
      });
    });

    it('挂上调色再导出：方卡中心仍是同一组校色三色，黑边仍是纯黑', function () {
      const frame = exportFrame(scene, true);
      const expected = [GRADED_RED, GRADED_GREEN, GRADED_BLUE];
      scene.squares.forEach((spec, index) => {
        const region = spec.region;
        expectRGBA(
          frame.pixelAt(region.x + 16, region.y + 16),
          expected[index],
          `方卡${index}中心`
        );
        expectRGBA(
          frame.pixelAt(region.x, region.y),
          INK_BLACK,
          `方卡${index}黑边`
        );
      });
    });

    it('圆点（未校标记）：没挂调色留在 00ff00ff，挂调色才变成 008000ff', function () {
      expectRGBA(
        frameCenter(exportFrame(scene, false), scene.dotCenter),
        INK_GREEN,
        '未挂调色的圆点'
      );
      expectRGBA(
        frameCenter(exportFrame(scene, true), scene.dotCenter),
        GRADED_GREEN,
        '挂调色的圆点'
      );
    });

    it('普通红块不进校色：两份导出中心都保持亮度一半的 800000ff', function () {
      for (const graded of [false, true]) {
        const frame = exportFrame(scene, graded);
        expectRGBA(
          frameCenter(frame, scene.referenceCenter),
          BRIGHTNESS_HALF_RED,
          `红块（graded=${graded}）`
        );
      }
    });

    it('受保护区域逐像素不被调色改动', function () {
      const before = exportFrame(scene, false);
      const after = exportFrame(scene, true);
      assertProtectedRegionsUntouched(before, after, scene);
    });

    it('任何一份导出都不存在二次压墨色（1e0000ff / 004000ff / 000007ff）', function () {
      const banned = [
        DOUBLE_PRESSED_RED,
        DOUBLE_PRESSED_GREEN,
        DOUBLE_PRESSED_BLUE,
      ];
      for (const graded of [false, true]) {
        const frame = exportFrame(scene, graded);
        for (let y = 0; y < frame.height; y++) {
          for (let x = 0; x < frame.width; x++) {
            const pixel = frame.pixelAt(x, y);
            for (const bad of banned) {
              assert.notDeepEqual(
                Array.from(pixel),
                Array.from(bad),
                `(${x},${y}) graded=${graded} 出现二次压墨色`
              );
            }
          }
        }
      }
    });

    it('两份导出只有圆点区域不同，方卡与红块逐像素一致', function () {
      const plain = exportFrame(scene, false);
      const graded = exportFrame(scene, true);
      let differences = 0;
      for (let y = 0; y < plain.height; y++) {
        for (let x = 0; x < plain.width; x++) {
          const same = [0, 1, 2, 3].every(
            (c) =>
              plain.data[(y * plain.width + x) * 4 + c] ===
              graded.data[(y * graded.width + x) * 4 + c]
          );
          if (!same) {
            differences++;
            // 所有差异都必须落在圆点覆盖的范围内
            const dx = x - scene.dotCenter.x;
            const dy = y - scene.dotCenter.y;
            assert.isAtMost(
              dx * dx + dy * dy,
              12 * 12,
              `调色只应改动圆点，(${x},${y}) 却变了`
            );
          }
        }
      }
      assert.isAbove(differences, 0, '挂调色应当改变圆点像素');
    });
  });
}

describe('两种压墨策略产出一致', function () {
  it('prebaked 与 exportPass 的两份导出逐像素相同', function () {
    const prebaked = renderSwitchScene('prebaked');
    const exportPass = renderSwitchScene('exportPass');
    for (const graded of [false, true]) {
      const a = exportFrame(prebaked, graded);
      const b = exportFrame(exportPass, graded);
      assert.deepEqual(Array.from(a.data), Array.from(b.data));
    }
  });
});

describe('退回条件的反向构造（证明验收点真的能抓住坏版本）', function () {
  it('若两路压在同一缓冲上，方卡中心会掉到 1e/40/07——验收必须退回', function () {
    // 模拟错误实现：对已经压好的缓冲再跑一遍「按原墨设计的」二次压墨表
    const scene = renderSwitchScene('prebaked');
    const bad = exportFrame(scene, true);
    for (const spec of scene.squares) {
      const region = spec.region;
      const i = ((region.y + 16) * bad.width + (region.x + 16)) * 4;
      const graded = [
        bad.data[i],
        bad.data[i + 1],
        bad.data[i + 2],
        bad.data[i + 3],
      ] as RGBA;
      const doublePressed = DOUBLE_PRESS_LUT.get(packRGBA(graded))!;
      bad.data.set(doublePressed, i);
      assert.includeDeepMembers(
        [
          Array.from(DOUBLE_PRESSED_RED),
          Array.from(DOUBLE_PRESSED_GREEN),
          Array.from(DOUBLE_PRESSED_BLUE),
        ],
        [Array.from(doublePressed)]
      );
    }
  });

  it('若圆点被提前压掉，未挂调色导出的中心就是 008000ff——与方卡混成一种绿，必须退回', function () {
    const scene = renderSwitchScene('exportPass');
    const wrong = scene.buffer.clone();
    // 错误实现：导出补压没有限定方卡区域，圆点原墨被一起压了
    gradeBuffer(wrong.data, { width: wrong.width, height: wrong.height });
    assert.deepEqual(
      Array.from(wrong.pixelAt(scene.dotCenter.x, scene.dotCenter.y)),
      Array.from(GRADED_GREEN)
    );
    // 正确实现下未挂调色的圆点必须还是原墨
    assert.deepEqual(
      Array.from(
        exportFrame(scene, false).pixelAt(scene.dotCenter.x, scene.dotCenter.y)
      ),
      Array.from(INK_GREEN)
    );
  });

  it('若红块被卷进压墨，800000ff 会被破坏——但它不是 LUT 键且在受保护区域内', function () {
    // 800000ff 不是原墨三色之一，LUT 里没有键；即便保护失效，调色也不会动它
    assert.isUndefined(GRADING_LUT.get(packRGBA(BRIGHTNESS_HALF_RED)));
    const scene = renderSwitchScene('prebaked');
    const frame = exportFrame(scene, true);
    assert.deepEqual(
      Array.from(
        frame.pixelAt(scene.referenceCenter.x, scene.referenceCenter.y)
      ),
      Array.from(BRIGHTNESS_HALF_RED)
    );
  });

  it('regionContains 的闭开区间与方卡/红块登记区域一致', function () {
    const region = { x: 10, y: 10, width: 32, height: 32 };
    assert.isTrue(regionContains(region, 10, 10));
    assert.isTrue(regionContains(region, 41, 41));
    assert.isFalse(regionContains(region, 42, 41));
    assert.isFalse(regionContains(region, 9, 10));
  });
});
