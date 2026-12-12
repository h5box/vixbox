import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
// 样式：配色和基础件在前，各区在后（同名选择器后面的赢）
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/topbar.css";
import "./styles/gallery.css";
import "./styles/trash.css";
import "./styles/composer.css";
import "./styles/viewer.css";
import "./styles/editor.css";

// 图片地址（/media、/thumbs、/uploads）由 Service Worker 从 OPFS 出；它头一回接管页面、或页面还没跨源隔离
// （静态托管不发 COOP/COEP，靠它补）时重载一次
async function worker(): Promise<boolean> {
  if (!("serviceWorker" in navigator)) return true;
  await navigator.serviceWorker.register("/sw.js");
  if (navigator.serviceWorker.controller && crossOriginIsolated) return true;
  if (!navigator.serviceWorker.controller) {
    await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
  }
  if (crossOriginIsolated || sessionStorage.getItem("vixbox.reloaded")) return true;   // 只重载一次，不来回刷
  sessionStorage.setItem("vixbox.reloaded", "1");
  location.reload();
  return false;
}

worker().then((go) => go && createApp(App).use(createPinia()).mount("#app"));
