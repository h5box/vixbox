// 服务端 schema 里参数的 icon（Lucide 名）→ 组件。只认这张表里的：插件写错名字也只是不画，不会整页报错。
// 插件里新用一个图标名就在这里加一行（tests/test_sources.py 查两边对得上）。

import { Camera, ImageUpscale, Layers, Palette, Rotate3d, Sparkles, Timer, WandSparkles } from "@lucide/vue";
import type { Component } from "vue";

export const PARAM_ICONS: Record<string, Component> = {
  layers: Layers,
  timer: Timer,
  "wand-sparkles": WandSparkles,
  "image-upscale": ImageUpscale,
  "rotate-3d": Rotate3d,
  camera: Camera,
  palette: Palette,
  sparkles: Sparkles,
};

export function paramIcon(name: string | null | undefined): Component | null {
  return (name && PARAM_ICONS[name]) || null;
}
