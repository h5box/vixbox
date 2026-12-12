// 参数 schema 里的 icon（Lucide 名）→ 组件。只认这张表里的：写错名字也只是不画，不会整页报错。
// local/models.ts 里新用一个图标名就在这里加一行。

import { ImageUpscale } from "@lucide/vue";
import type { Component } from "vue";

export const PARAM_ICONS: Record<string, Component> = {
  "image-upscale": ImageUpscale,
};

export function paramIcon(name: string | null | undefined): Component | null {
  return (name && PARAM_ICONS[name]) || null;
}
