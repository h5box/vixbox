<script setup lang="ts">
// Logo 方案 B「出框」：圆角画框右上角断开，一颗紫色四角星从缺口跳出来；字标「Imagine」i 的点换成同一颗星。
// 路径照设计稿的生成代码（work/logo.js）现算，不依赖字体：Windows、手机上长得一样。
// 默认是组合（图形 + 字标，size = 字标盒高）；mark 只要图形（size = 图形边长）。
import { computed, useId } from "vue";

const props = withDefaults(defineProps<{ size?: number; mark?: boolean }>(), { size: 18, mark: false });

const IRIS = [["0", "#d9d2ff"], [".42", "#9a8cff"], ["1", "#5b3bf0"]];
const f = (n: number) => +n.toFixed(2);

/** 四角星：中心 (x, y)，半径 r，腰宽 k */
function star(x: number, y: number, r: number, k: number): string {
  return `M${f(x)} ${f(y - r)}Q${f(x + k)} ${f(y - k)} ${f(x + r)} ${f(y)}Q${f(x + k)} ${f(y + k)} ${f(x)} ${f(y + r)}` +
    `Q${f(x - k)} ${f(y + k)} ${f(x - r)} ${f(y)}Q${f(x - k)} ${f(y - k)} ${f(x)} ${f(y - r)}Z`;
}

// 图形（64 格）：左上 (7, 14)、边长 43、圆角 11 的画框，从上边中间起笔、到右边中间收笔，右上角空出来给星
const [X0, Y0, S0, RR] = [7, 14, 43, 11];
const FRAME = `M${f(X0 + S0 * 0.48)} ${Y0}H${X0 + RR}A${RR} ${RR} 0 0 0 ${X0} ${Y0 + RR}V${Y0 + S0 - RR}` +
  `A${RR} ${RR} 0 0 0 ${X0 + RR} ${Y0 + S0}H${X0 + S0 - RR}A${RR} ${RR} 0 0 0 ${X0 + S0} ${Y0 + S0 - RR}V${f(Y0 + S0 * 0.52)}`;
const SPARK = star(47.5, 16.5, 14, 14 * 0.15);

/** 字标：单线几何字，x 高 50、大写 72、基线 76（字面单位）；S 是笔画粗细，小尺寸用粗一点才不发虚 */
function wordmark(S: number) {
  const B = 76, X = 26, CAP = 4, G = 12.5, r = 14.5;
  const top = X + S / 2, bot = B - S / 2;
  const R = (B - X + 3 - S) / 2, cy = (X + B) / 2;
  const ring = (cx: number) => `M${f(cx - R)} ${cy}a${f(R)} ${f(R)} 0 1 0 ${f(2 * R)} 0a${f(R)} ${f(R)} 0 1 0 ${f(-2 * R)} 0`;
  const arch = (s0: number) => `M${f(s0)} ${f(top + r)}A${r} ${r} 0 0 1 ${f(s0 + 2 * r)} ${f(top + r)}V${f(bot)}`;
  const d: string[] = [`M${f(S / 2)} ${f(CAP + S / 2)}V${f(bot)}`];                  // I
  let x = S + G;
  let s0 = x + S / 2;                                                                  // m
  d.push(`M${f(s0)} ${f(top)}V${f(bot)}${arch(s0)}${arch(s0 + 2 * r)}`);
  x += 4 * r + S + G;
  let cx = x + S / 2 + R;                                                              // a
  d.push(`${ring(cx)}M${f(cx + R)} ${f(top)}V${f(bot)}`);
  x += 2 * R + S + G;
  cx = x + S / 2 + R;                                                                  // g：降部是一段圆弧
  const sx = cx + R, y1 = B + 3, rh = R * 0.86, a = (150 * Math.PI) / 180;
  d.push(`${ring(cx)}M${f(sx)} ${f(top)}V${y1}A${f(rh)} ${f(rh)} 0 0 1 ${f(sx - rh + rh * Math.cos(a))} ${f(y1 + rh * Math.sin(a))}`);
  x += 2 * R + S + G;
  const dotX = x + S / 2;                                                              // i（点是星，另画）
  d.push(`M${f(dotX)} ${f(top)}V${f(bot)}`);
  x += S + G;
  s0 = x + S / 2;                                                                      // n
  d.push(`M${f(s0)} ${f(top)}V${f(bot)}${arch(s0)}`);
  x += 2 * r + S + G;
  cx = x + S / 2 + R;                                                                  // e
  const e = (42 * Math.PI) / 180;
  d.push(`M${f(cx - R)} ${cy}H${f(cx + R)}A${f(R)} ${f(R)} 0 1 0 ${f(cx + R * Math.cos(e))} ${f(cy + R * Math.sin(e))}`);
  x += 2 * R + S;
  return { S, d: d.join(""), w: f(x), dot: star(dotX, CAP + S * 0.55, S * 1.2, S * 0.19) };
}

const gid = `logo-${useId()}`;   // 一页里可能有好几个 Logo，渐变 id 不能撞
const word = computed(() => wordmark(props.size < 20 ? 13 : props.size < 36 ? 11 : 9.5));
const px = computed(() => (props.mark ? props.size : Math.round(props.size * 1.16)));
</script>

<template>
  <span class="lockup" role="img" aria-label="Imagine" :style="{ gap: `${Math.round(size * 0.34)}px` }">
    <svg class="mark" :width="px" :height="px" viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient :id="gid" x1="0" y1="0" x2="1" y2="1">
          <stop v-for="[at, color] in IRIS" :key="at" :offset="at" :stop-color="color" />
        </linearGradient>
      </defs>
      <path :d="FRAME" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
      <path :d="SPARK" :fill="`url(#${gid})`" />
    </svg>
    <svg v-if="!mark" class="wordmark" :width="f((size * word.w) / 106)" :height="size" :viewBox="`0 -2 ${word.w} 106`"
         aria-hidden="true">
      <path :d="word.d" fill="none" stroke="currentColor" :stroke-width="word.S" stroke-linecap="round"
            stroke-linejoin="round" />
      <path :d="word.dot" :fill="`url(#${gid})`" />
    </svg>
  </span>
</template>
