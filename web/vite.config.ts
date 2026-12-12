import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

// npm run dev（5173）：本地服务在页面里，不用后端。真引擎要的 /h5box/、/engine/、/models/ 由
// engine/browser/serve.mjs 那套静态服务给（见 web/AGENTS.md）；页面要跨源隔离（h5box 用 SharedArrayBuffer）
const isolation = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };

export default defineConfig({
  plugins: [vue()],
  server: { headers: isolation },
  preview: { headers: isolation },
  build: { outDir: "dist", emptyOutDir: true },
  worker: { format: "es" },
  test: { include: ["src/**/*.test.ts"] },
});
