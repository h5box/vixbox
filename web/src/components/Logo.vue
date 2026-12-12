<script setup lang="ts">
// Logo「出框」（沿用 imagine 的图形）：圆角画框右上角断开，一颗紫色四角星从缺口跳出来；字标「vixbox」i 的点换成同一颗星。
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

/** 字标「vixbox」：单线几何字，x 高 50、升部 72、基线 76（字面单位）；S 是笔画粗细，小尺寸用粗一点才不发虚 */
function wordmark(S: number) {
  const B = 76, X = 26, CAP = 4, G = 12.5;
  const top = X + S / 2, bot = B - S / 2;
  const R = (B - X + 3 - S) / 2, cy = (X + B) / 2;
  const W = 2 * R;                                                                     // v、x 跟 o 一样宽
  const ring = (cx: number) => `M${f(cx - R)} ${cy}a${f(R)} ${f(R)} 0 1 0 ${f(2 * R)} 0a${f(R)} ${f(R)} 0 1 0 ${f(-2 * R)} 0`;
  const vee = (l: number) => `M${f(l)} ${f(top)}L${f(l + W / 2)} ${f(bot)}L${f(l + W)} ${f(top)}`;
  const cross = (l: number) => `M${f(l)} ${f(top)}L${f(l + W)} ${f(bot)}M${f(l + W)} ${f(top)}L${f(l)} ${f(bot)}`;
  const d: string[] = [vee(S / 2)];                                                    // v
  let x = W + S + G;
  const dotX = x + S / 2;                                                              // i（点是星，另画）
  d.push(`M${f(dotX)} ${f(top)}V${f(bot)}`);
  x += S + G;
  d.push(cross(x + S / 2));                                                            // x
  x += W + S + G;
  d.push(`M${f(x + S / 2)} ${f(CAP + S / 2)}V${f(bot)}${ring(x + S / 2 + R)}`);         // b
  x += 2 * R + S + G;
  d.push(ring(x + S / 2 + R));                                                         // o
  x += 2 * R + S + G;
  d.push(cross(x + S / 2));                                                            // x
  x += W + S;
  return { S, d: d.join(""), w: f(x), dot: star(dotX, CAP + S * 0.55, S * 1.2, S * 0.19) };
}

const gid = `logo-${useId()}`;   // 一页里可能有好几个 Logo，渐变 id 不能撞
const word = computed(() => wordmark(props.size < 20 ? 13 : props.size < 36 ? 11 : 9.5));
const px = computed(() => (props.mark ? props.size : Math.round(props.size * 1.16)));
</script>

<template>
  <span class="lockup" role="img" aria-label="vixbox" :style="{ gap: `${Math.round(size * 0.34)}px` }">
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
