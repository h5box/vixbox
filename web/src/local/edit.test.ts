import { describe, expect, it } from "vitest";
import { canvasSize, cells, composite, cropBox, feather, grow, type Mask, outpaintMask, outpaintPlan, paintedBox } from "./edit";

function mask(width: number, height: number, on: (x: number, y: number) => boolean): Mask {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = on(x, y) ? 255 : 0;
  return { width, height, data };
}

describe("裁块与画布", () => {
  // 跟 imagine tests/test_models.py 的用例一致
  it.each([
    [[1024, 1024], [1024, 1024], [400, 300, 560, 460], { x: 224, y: 124, width: 512, height: 512 }],   // 小块：至少 512，以涂的为中心
    [[1024, 1024], [1024, 1024], [0, 0, 100, 100], { x: 0, y: 0, width: 512, height: 512 }],           // 贴着角：往里挪
    [[1024, 1024], [1024, 1024], [100, 100, 900, 900], { x: 0, y: 0, width: 1024, height: 1024 }],     // 超出原图：整张
    [[2000, 1000], [2000, 1000], [0, 500, 1000, 520], { x: 0, y: 177, width: 2000, height: 667 }],     // 细长：短边补到 1/3（.5 进位，imagine 是 176）
    [[2048, 1024], [1024, 512], [500, 200, 540, 240], { x: 784, y: 184, width: 512, height: 512 }],    // 蒙版是工作尺寸
    [[300, 200], [336, 224], [0, 0, 336, 224], { x: 0, y: 0, width: 300, height: 200 }],                // 原图没 512 大
  ] as const)("cropBox(%j, %j, %j)", (size, maskSize, painted, want) => {
    expect(cropBox([...size], [...maskSize], [...painted])).toEqual(want);
  });

  it("画布约 1024²、比例不变、边是 32 的倍数", () => {
    expect(canvasSize(512, 512)).toEqual([1024, 1024]);
    expect(canvasSize(2000, 667)).toEqual([1760, 576]);
    for (const [w, h] of [[300, 200], [2048, 1024], [999, 333]]) {
      const [cw, ch] = canvasSize(w, h);
      expect(cw % 32 + ch % 32).toBe(0);
      expect(Math.abs(cw * ch - 1024 * 1024) / (1024 * 1024)).toBeLessThan(0.15);
    }
    expect(canvasSize(1, 4000)).toEqual([32, 2048]);     // 特别细长：长边封顶
  });
});

describe("蒙版", () => {
  it("涂过的外框；没涂是 null", () => {
    expect(paintedBox(mask(40, 30, (x, y) => x >= 10 && x < 20 && y >= 5 && y < 7))).toEqual([10, 5, 20, 7]);
    expect(paintedBox(mask(4, 4, () => false))).toBeNull();
  });

  it("外扩 r 像素、再落到整格", () => {
    const dot = mask(64, 64, (x, y) => x === 20 && y === 20);
    const grown = grow(dot, 4);
    expect(paintedBox(grown)).toEqual([16, 16, 25, 25]);
    // 16–24 跨了第 1、2 格（16–31 是第 1 格；24 还在第 1 格）：只有第 1 格
    expect(paintedBox(cells(grown, 16))).toEqual([16, 16, 32, 32]);
    expect(paintedBox(cells(grow(dot, 5), 16))).toEqual([0, 0, 32, 32]);
  });

  it("羽化：边界两侧渐变，远处不动", () => {
    const half = feather(mask(32, 1, (x) => x >= 16), 4);
    expect(half.data[0]).toBe(0);
    expect(half.data[31]).toBe(255);
    expect(half.data[15]).toBeGreaterThan(0);
    expect(half.data[16]).toBeLessThan(255);
    for (let x = 1; x < 32; x++) expect(half.data[x]).toBeGreaterThanOrEqual(half.data[x - 1]);
  });
});

describe("扩图", () => {
  it("四边按原图的几成补，8 的倍数；超了上限先缩原图", () => {
    expect(outpaintPlan(1024, 1024, { left: 0.5, right: 0.5, top: 0, bottom: 0 }))
      .toEqual({ scale: 1, width: 1024, height: 1024, pads: { left: 512, right: 512, top: 0, bottom: 0 }, feathering: 64 });
    const huge = outpaintPlan(4000, 3000, { left: 1, right: 1, top: 1, bottom: 1 });
    expect(huge.scale).toBeLessThan(1);
    const w = huge.width + huge.pads.left + huge.pads.right, h = huge.height + huge.pads.top + huge.pads.bottom;
    expect(w * h).toBeLessThanOrEqual(4096 * 4096);
    expect(huge.pads.left % 8).toBe(0);
  });

  it("贴回蒙版：补的边全换、原图靠补边那圈渐变、没补的边不动", () => {
    const plan = outpaintPlan(256, 256, { left: 0.25, right: 0, top: 0, bottom: 0 });
    const m = outpaintMask(plan);
    expect([m.width, m.height]).toEqual([320, 256]);
    const at = (x: number, y: number) => m.data[y * m.width + x];
    expect(at(0, 128)).toBe(255);
    expect(at(63, 128)).toBe(255);
    expect(at(64, 128)).toBe(255);                   // 原图第 0 列：d=0，(16/16)²
    expect(at(64 + 8, 128)).toBe(Math.round(0.25 * 255));
    expect(at(64 + 16, 128)).toBe(0);
    expect(at(319, 0)).toBe(0);                      // 右上角：上、右没补，不渐变
  });

  it("按蒙版贴回", () => {
    const dst = { width: 4, height: 1, data: new Uint8ClampedArray(16) };
    const src = { width: 2, height: 1, data: new Uint8ClampedArray([200, 200, 200, 255, 100, 100, 100, 255]) };
    composite(dst, src, { width: 2, height: 1, data: new Uint8Array([255, 128]) }, 1, 0);
    expect([...dst.data]).toEqual([0, 0, 0, 0, 200, 200, 200, 255, 50, 50, 50, 128, 0, 0, 0, 0]);
  });
});
