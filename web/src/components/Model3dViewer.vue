<script setup lang="ts">
// 以前「转 3D」出的成品（这个后处理 10-18 删了，作品库里的还能看）：整屏 3D 视图，盖在查看器上面。泼溅（.spz，Spark 画）和网格（.glb）切着看；拖着转、滚轮 / 双指缩放、
// 右键 / 双指拖平移；打开时慢慢自转，碰一下就停。three.js 和 Spark 只在点开时才下（这个组件单独打一块）。
// 坐标照当时转 3D 的约定：泼溅主体在原点、环绕半径 3，文件是 3DGS 的 y 朝下，绕 x 转半圈摆正后
// 第一帧（正面）朝 +z；网格是 Pixal3D 出的 glTF（y 朝上、正面也朝 +z、一米来大），按包围球摆相机。
// 网格是 PBR 贴图（颜色、AO），要环境光才不发黑；泼溅自带颜色，不受光照、不做色调映射。
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { Download, X } from "@lucide/vue";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { HOVER } from "../lib/format";
import { useUi } from "../stores/ui";
import type { Job } from "../types";

type Mode = "splat" | "mesh";
const props = defineProps<{ job: Job }>();
const ui = useUi();
const host = ref<HTMLDivElement>();
const files = computed(() => ({
  splat: props.job.media.find((m) => m.kind === "splat"),
  mesh: props.job.media.find((m) => m.kind === "mesh"),
}));
const mode = ref<Mode>(files.value.splat ? "splat" : "mesh");
const loading = ref(false);
const failed = ref("");
const hint = HOVER?.matches ? "拖动转 · 滚轮缩放 · 右键拖着平移" : "单指转 · 双指缩放、平移";
const MODES: { id: Mode; label: string; title: string }[] = [
  { id: "splat", label: "泼溅", title: "3D 高斯泼溅：最像原片；SuperSplat 这类泼溅查看器能打开" },
  { id: "mesh", label: "网格", title: "带贴图的三角网格：Blender 这类 3D 软件都能打开" },
];

const renderer = new THREE.WebGLRenderer({ antialias: false });   // Spark 自己抗锯齿，开着反而慢
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
const controls = new OrbitControls(camera, renderer.domElement);
const spark = new SparkRenderer({ renderer });
const env = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const loaded: Partial<Record<Mode, THREE.Object3D>> = {};
const HOME = new THREE.Vector3(0, 0.62, 3.5);   // 泼溅：比环绕的镜头（离原点 3、抬高 12° 左右）稍远一点，四周留些边
let observer: ResizeObserver | null = null;

scene.background = new THREE.Color("#050506");
scene.environment = env;
scene.add(spark);
camera.position.copy(HOME);
Object.assign(controls, { enableDamping: true, autoRotate: true, autoRotateSpeed: 1.2, minDistance: 0.4, maxDistance: 12 });
controls.addEventListener("start", () => { controls.autoRotate = false; });

async function load(m: Mode): Promise<THREE.Object3D | undefined> {
  const media = files.value[m];
  if (!media) return undefined;
  if (m === "splat") {
    const splat = new SplatMesh({ url: media.url });
    splat.quaternion.set(1, 0, 0, 0);
    await splat.initialized;
    return splat;
  }
  return (await new GLTFLoader().loadAsync(media.url)).scene;
}

async function show(m: Mode) {
  mode.value = m;
  failed.value = "";
  if (!loaded[m]) {
    loading.value = true;
    try {
      const obj = await load(m);
      if (obj) loaded[m] = obj;
    } catch {
      if (mode.value === m) failed.value = m === "splat" ? "泼溅文件读不出来" : "网格文件读不出来";
    }
    loading.value = false;
  }
  // 只把选中的那个挂在场景里（载入时切走了，按最后选的）。不用 visible：Spark 只在泼溅集合变了才重新汇总，
  // 藏起来的泼溅照样画
  for (const [k, obj] of Object.entries(loaded)) {
    if (k === mode.value) scene.add(obj);
    else scene.remove(obj);
  }
  const obj = loaded[mode.value];
  if (obj) frame(mode.value, obj);
}

/** 切过去时保持看的方向，只换注视点和远近：泼溅按约定摆，网格按包围球摆满画面 */
function frame(m: Mode, obj: THREE.Object3D) {
  let center = new THREE.Vector3();
  let dist = HOME.length();
  if (m === "mesh") {
    const ball = new THREE.Box3().setFromObject(obj).getBoundingSphere(new THREE.Sphere());
    center = ball.center;
    dist = (ball.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.15;
  }
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, dist);
  renderer.toneMapping = m === "mesh" ? THREE.NeutralToneMapping : THREE.NoToneMapping;
}

function resize() {
  const box = host.value?.getBoundingClientRect();
  if (!box?.width || !box.height) return;
  renderer.setSize(box.width, box.height);
  camera.aspect = box.width / box.height;
  camera.updateProjectionMatrix();
}

function close() {
  ui.model3d = null;
}

function key(e: KeyboardEvent) {
  e.stopPropagation();   // 盖在查看器上面：方向键、Del 都不给底下的查看器；Esc 只关这一层
  if (e.key === "Escape") close();
}

onMounted(() => {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  host.value?.appendChild(renderer.domElement);
  resize();
  observer = new ResizeObserver(resize);
  if (host.value) observer.observe(host.value);
  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });
  document.addEventListener("keydown", key, true);
  show(mode.value);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", key, true);
  observer?.disconnect();
  renderer.setAnimationLoop(null);
  controls.dispose();
  for (const obj of Object.values(loaded)) {
    if (obj instanceof SplatMesh) obj.dispose();
    obj.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        for (const mat of [o.material].flat()) {
          for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
          mat.dispose();
        }
      }
    });
  }
  spark.dispose();
  env.dispose();
  renderer.dispose();
  renderer.forceContextLoss();   // 立刻还显存，不等垃圾回收
});
</script>

<template>
  <div class="m3" role="dialog" aria-modal="true" aria-label="3D 查看">
    <div ref="host" class="m3-stage" />
    <div class="m3-top">
      <div class="m3-seg" role="radiogroup" aria-label="看哪种">
        <template v-for="m in MODES" :key="m.id">
          <button v-if="files[m.id]" type="button" role="radio" :class="{ on: mode === m.id }"
                  :aria-checked="mode === m.id" :title="m.title" @click="show(m.id)">{{ m.label }}</button>
        </template>
      </div>
      <template v-for="m in MODES" :key="m.id">
        <a v-if="files[m.id]" class="m3-dl" :href="`${files[m.id]!.url}?download=1`" :download="files[m.id]!.filename"
           :title="`下载${m.label}`">
          <Download class="i" :size="15" :stroke-width="1.75" />.{{ files[m.id]!.filename.split(".").pop() }}
        </a>
      </template>
      <button type="button" class="lb-close" title="关闭 (Esc)" aria-label="关闭" @click="close">
        <X class="i" :size="20" :stroke-width="1.75" />
      </button>
    </div>
    <p v-if="loading || failed" class="m3-state" :class="{ bad: failed }">{{ failed || "载入中…" }}</p>
    <p class="m3-hint">{{ hint }}</p>
  </div>
</template>
