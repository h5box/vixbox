// WebGPU 矩阵乘核的基准：C[n][m] = Σ_k A[m][k]·B[n][k]，A 是 f16 权重（M 行，k 连续），B 是 f32 激活（N 列，k 连续），
// C 是 f32（m 连续），跟 ggml 的 MUL_MAT 同一布局。每个核先对 CPU 抽查结果，再连跑多次取最快一轮的 TFLOPS。
// 结果放 window.result；页面参数 ?shapes=M,N,K;M,N,K&kernels=a,b
const params = new URLSearchParams(location.search);
const SHAPES = (params.get('shapes') ?? '3072,1024,3072;12288,1024,3072;3072,1024,12288')
  .split(';').map((s) => s.split(',').map(Number));

// ggml-webgpu mul_mat_reg_tile 的做法：8×8 线程，每线程 4×4，TILE_K=8，共享内存 f16、[行][k] 布局、逐个标量读。
const ggmlRegTile = () => ({
  name: 'ggml-reg-tile', bm: 32, bn: 32, threads: 64,
  code: /* wgsl */ `
enable f16;
struct P { m: u32, n: u32, k: u32 }
@group(0) @binding(0) var<storage, read> A: array<f16>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read_write> C: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
const WM = 8u; const WN = 8u; const TM = 4u; const TN = 4u; const TK = 8u;
const SA = TK * WM * TM; const SB = TK * WN * TN;
var<workgroup> sh: array<f16, SA + SB>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let lm = t % WM; let ln = t / WM;
  let om = wg.x * WM * TM; let on = wg.y * WN * TN;
  var acc: array<array<f32, TN>, TM>;
  for (var k0 = 0u; k0 < p.k; k0 += TK) {
    for (var e = t; e < SA; e += 64u) {
      let r = e / TK; let c = e % TK;
      sh[e] = A[(om + r) * p.k + k0 + c];
    }
    for (var e = t; e < SB; e += 64u) {
      let r = e / TK; let c = e % TK;
      sh[SA + e] = f16(B[(on + r) * p.k + k0 + c]);
    }
    workgroupBarrier();
    for (var kk = 0u; kk < TK; kk++) {
      var a: array<f16, TM>;
      for (var i = 0u; i < TM; i++) { a[i] = sh[kk + (lm * TM + i) * TK]; }
      for (var j = 0u; j < TN; j++) {
        let b = sh[SA + (ln * TN + j) * TK + kk];
        for (var i = 0u; i < TM; i++) { acc[i][j] += f32(a[i]) * f32(b); }
      }
    }
    workgroupBarrier();
  }
  for (var j = 0u; j < TN; j++) {
    for (var i = 0u; i < TM; i++) { C[(on + ln * TN + j) * p.m + om + lm * TM + i] = acc[i][j]; }
  }
}`,
});

// 大分块：16×16 线程，每线程 (2·4)×(2·4)，共享内存 [k][m] 布局、A 存 f16、B 存 f32，内层按 vec4 读、vec4 乘加。
// rm、rn：每线程在 m、n 上各取几组 4（2 组即 8×8）；bk：每次搬进共享内存的 k 长度。
const bigTile = ({ rm = 2, rn = 2, bk = 16, wm = 16, wn = 16, prefetch = false, q4k = false } = {}) => {
  const bm = wm * 4 * rm, bn = wn * 4 * rn, threads = wm * wn;
  const aPer = (bm * bk) / threads / 4, bPer = (bn * bk) / threads / 4; // 每线程从全局读几个 vec4
  if (!Number.isInteger(aPer) || !Number.isInteger(bPer)) throw new Error('tile does not divide');
  const accs = [];
  for (let j = 0; j < rn * 4; j++) for (let i = 0; i < rm; i++) accs.push(`var c${j}_${i} = vec4<f32>(0.0);`);
  const fmas = [];
  for (let i = 0; i < rm; i++) fmas.push(`let a${i} = vec4<f32>(SA[kk * (BM / 4u) + ${i}u * WM + lm]);`);
  for (let jb = 0; jb < rn; jb++) {
    fmas.push(`let b${jb} = SB[kk * (BN / 4u) + ${jb}u * WN + ln];`);
    for (let jj = 0; jj < 4; jj++) for (let i = 0; i < rm; i++)
      fmas.push(`c${jb * 4 + jj}_${i} = fma(a${i}, vec4<f32>(b${jb}[${jj}]), c${jb * 4 + jj}_${i});`);
  }
  const stores = [];
  for (let jb = 0; jb < rn; jb++) for (let jj = 0; jj < 4; jj++) for (let i = 0; i < rm; i++)
    stores.push(`C4[((on + ${jb}u * WN * 4u + ln * 4u + ${jj}u) * p.m + om + ${i}u * WM * 4u + lm * 4u) / 4u] = c${jb * 4 + jj}_${i};`);
  // 全局 → 寄存器：A 的第 e 个 vec4 是 (行 r, k 段 q)；B 同理。转置写进 [k][m] 布局的共享内存。
  const loadA = [], loadB = [], putA = [], putB = [];
  const rq = (s) => `let e = t + ${s}u * T; let r = e / (BK / 4u); let q = e % (BK / 4u);`;
  if (q4k) {
    // Q4_K：每线程管一行里连续 8 个 k（同一子块里 8 个字节的同一半字节），反量化成 f16 放两个 vec4。
    if (aPer !== 2 || bk % 8) throw new Error('q4k needs 8 values per thread');
    const rh = `let r = t / (BK / 8u); let h = t % (BK / 8u);`;
    loadA.push(`{ ${rh}
      let k = k0 + h * 8u;
      let base = ((om + r) * (p.k / 256u) + k / 256u) * 36u;
      let dm = unpack2x16float(A[base]);
      let kb = k % 256u; let c = kb / 64u; let hi = (kb % 64u) / 32u; let l = kb % 32u;
      let sm = scale_min(A[base + 1u], A[base + 2u], A[base + 3u], c * 2u + hi);
      let d = dm.x * f32(sm.x); let mn = dm.y * f32(sm.y);
      let q0 = A[base + 4u + (c * 32u + l) / 4u] >> (4u * hi); let q1 = A[base + 5u + (c * 32u + l) / 4u] >> (4u * hi);
      ga0 = vec4<f16>(vec4<f32>(f32(q0 & 15u), f32((q0 >> 8u) & 15u), f32((q0 >> 16u) & 15u), f32((q0 >> 24u) & 15u)) * d - mn);
      ga1 = vec4<f16>(vec4<f32>(f32(q1 & 15u), f32((q1 >> 8u) & 15u), f32((q1 >> 16u) & 15u), f32((q1 >> 24u) & 15u)) * d - mn); }`);
    putA.push(`{ ${rh} ${[0, 1, 2, 3, 4, 5, 6, 7].map((c) => `SA[(h * 8u + ${c}u) * (BM / 4u) + r / 4u][r % 4u] = ga${c >> 2}[${c & 3}];`).join(' ')} }`);
  } else {
    for (let s = 0; s < aPer; s++) {
      loadA.push(`{ ${rq(s)} ga${s} = A4[((om + r) * p.k + k0) / 4u + q]; }`);
      putA.push(`{ ${rq(s)} ${[0, 1, 2, 3].map((c) => `SA[(q * 4u + ${c}u) * (BM / 4u) + r / 4u][r % 4u] = ga${s}[${c}];`).join(' ')} }`);
    }
  }
  for (let s = 0; s < bPer; s++) {
    loadB.push(`{ ${rq(s)} gb${s} = B4[((on + r) * p.k + k0) / 4u + q]; }`);
    putB.push(`{ ${rq(s)} ${[0, 1, 2, 3].map((c) => `SB[(q * 4u + ${c}u) * (BN / 4u) + r / 4u][r % 4u] = gb${s}[${c}];`).join(' ')} }`);
  }
  const regs = [...Array(aPer).keys()].map((s) => `var ga${s}: vec4<f16>;`)
    .concat([...Array(bPer).keys()].map((s) => `var gb${s}: vec4<f32>;`));
  const body = prefetch
    ? `
  { let k0 = 0u; ${loadA.join(' ')} ${loadB.join(' ')} }
  for (var k0 = 0u; k0 < p.k; k0 += BK) {
    ${putA.join(' ')} ${putB.join(' ')}
    workgroupBarrier();
    if (k0 + BK < p.k) { let k0 = k0 + BK; ${loadA.join(' ')} ${loadB.join(' ')} }
    for (var kk = 0u; kk < BK; kk++) { ${fmas.join(' ')} }
    workgroupBarrier();
  }`
    : `
  for (var k0 = 0u; k0 < p.k; k0 += BK) {
    ${loadA.join(' ')} ${loadB.join(' ')}
    ${putA.join(' ')} ${putB.join(' ')}
    workgroupBarrier();
    for (var kk = 0u; kk < BK; kk++) { ${fmas.join(' ')} }
    workgroupBarrier();
  }`;
  return {
    name: `big-${bm}x${bn}-k${bk}-r${rm}x${rn}${prefetch ? '-pf' : ''}${q4k ? '-q4k' : ''}`, bm, bn, threads, q4k,
    code: /* wgsl */ `
enable f16;
struct P { m: u32, n: u32, k: u32 }
${q4k ? `@group(0) @binding(0) var<storage, read> A: array<u32>;
fn sbyte(w0: u32, w1: u32, w2: u32, i: u32) -> u32 {
  let w = select(select(w2, w1, i < 8u), w0, i < 4u);
  return (w >> (8u * (i % 4u))) & 255u;
}
fn scale_min(w0: u32, w1: u32, w2: u32, j: u32) -> vec2<u32> {
  if (j < 4u) { return vec2<u32>(sbyte(w0, w1, w2, j) & 63u, sbyte(w0, w1, w2, j + 4u) & 63u); }
  let s = sbyte(w0, w1, w2, j + 4u);
  return vec2<u32>((s & 15u) | ((sbyte(w0, w1, w2, j - 4u) >> 6u) << 4u), (s >> 4u) | ((sbyte(w0, w1, w2, j) >> 6u) << 4u));
}` : '@group(0) @binding(0) var<storage, read> A4: array<vec4<f16>>;'}
@group(0) @binding(1) var<storage, read> B4: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> C4: array<vec4<f32>>;
@group(0) @binding(3) var<uniform> p: P;
const WM = ${wm}u; const WN = ${wn}u; const T = ${threads}u; const BK = ${bk}u;
const BM = ${bm}u; const BN = ${bn}u;
var<workgroup> SA: array<vec4<f16>, BK * BM / 4u>;
var<workgroup> SB: array<vec4<f32>, BK * BN / 4u>;
@compute @workgroup_size(${threads})
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let lm = t % WM; let ln = t / WM;
  let om = wg.x * BM; let on = wg.y * BN;
  ${accs.join('\n  ')}
  ${regs.join(' ')}
  ${body}
  ${stores.join('\n  ')}
}`,
  };
};

// Q4_K 的 int8 点积版（dot4I8Packed）：激活先由 QUANT_Q8 量化好（int8 按 [n][k] 存，每 32 个 k 一对 (d, Σb)）；
// 大核每次搬 64 个 k，即 Q4_K 一段 32 字节（低半字节是子块 2c，高半字节是子块 2c+1）。权重的 4 位值不反量化，
// 与 0x0F0F0F0F 按位与就是 4 个 0..15 的 int8。每个子块先整数累加，再一次乘尺度：
//   Σ (d·sc·q − dmin·mn)·b ≈ d·sc·d8·Σ q·q8 − dmin·mn·Σ b。
// 整数累加器初值是 0x4B400000（f32 的 1.5·2^23）：点积和在 ±2^22 内，按位当 f32 读再减 1.5·2^23 即得，省掉整数转浮点。
// 各工作组在核里自己量化激活要慢一倍（重复量化、寄存器多），所以分两遍。ggml 补丁里的 mul_mat_q8_tile.wgsl 是同一做法。
// q81：激活按 ggml 的 q8_1 存（每 32 个 k 一块 9 个 u32：f16 d 与 s，再 8 个 int8×4）；q81 为 'block' 时每线程读
// 一整块（ggml 补丁现在的读法），为 'word' 时相邻线程读相邻的字再分拣（合并访存）。
const dp4aTile = ({ rm = 2, rn = 1, wm = 8, wn = 16, q81 = '' } = {}) => {
  const bm = wm * 4 * rm, bn = wn * 4 * rn, threads = wm * wn;
  // 每线程管几个（行, 半段）、（列, 子块）、（列, 第几个 vec4）；除不尽时多出来的线程跳过
  const aPer = Math.ceil((bm * 2) / threads), bPer = Math.ceil((bn * 2) / threads), qPer = Math.ceil((bn * 4) / threads);
  const guard = (units) => (units % threads ? `if (u < ${units}u)` : '');
  const aIf = guard(bm * 2), bIf = guard(bn * 2), qIf = guard(bn * 4);
  const accs = [], inits = [], dots = [], scales = [], stores = [];
  for (let j = 0; j < rn * 4; j++) for (let i = 0; i < rm; i++) {
    accs.push(`var c${j}_${i} = vec4<f32>(0.0); var s${j}_${i}: vec4<i32>;`);
    inits.push(`s${j}_${i} = vec4<i32>(MAGIC);`);
  }
  for (let i = 0; i < rm; i++) dots.push(`let a${i} = QA[row * (BM / 4u) + ${i}u * WM + lm];`);
  for (let jb = 0; jb < rn; jb++) {
    dots.push(`let b${jb} = QB[row * (BN / 4u) + ${jb}u * WN + ln];`);
    for (let jj = 0; jj < 4; jj++) for (let i = 0; i < rm; i++) {
      const b = `b${jb}[${jj}]`;
      dots.push(`s${jb * 4 + jj}_${i} += vec4<i32>(dot4I8Packed(a${i}.x, ${b}), dot4I8Packed(a${i}.y, ${b}), dot4I8Packed(a${i}.z, ${b}), dot4I8Packed(a${i}.w, ${b}));`);
    }
  }
  for (let i = 0; i < rm; i++) scales.push(`let sa${i} = SCA[s * (BM / 4u) + ${i}u * WM + lm]; let ma${i} = MNA[s * (BM / 4u) + ${i}u * WM + lm];`);
  for (let jb = 0; jb < rn; jb++) {
    scales.push(`let db${jb} = DB[s * (BN / 4u) + ${jb}u * WN + ln]; let sb${jb} = SBS[s * (BN / 4u) + ${jb}u * WN + ln];`);
    for (let jj = 0; jj < 4; jj++) for (let i = 0; i < rm; i++) {
      const c = `c${jb * 4 + jj}_${i}`;
      scales.push(`${c} = fma(bitcast<vec4<f32>>(s${jb * 4 + jj}_${i}) - MAGICF, sa${i} * db${jb}[${jj}], fma(-ma${i}, vec4<f32>(sb${jb}[${jj}]), ${c}));`);
    }
  }
  for (let jb = 0; jb < rn; jb++) for (let jj = 0; jj < 4; jj++) for (let i = 0; i < rm; i++)
    stores.push(`C4[((on + ${jb}u * WN * 4u + ln * 4u + ${jj}u) * p.m + om + ${i}u * WM * 4u + lm * 4u) / 4u] = c${jb * 4 + jj}_${i};`);
  const loadA = [], putA = [], loadB = [], putB = [], regs = [];
  for (let s = 0; s < aPer; s++) {
    regs.push(`var hd${s}: vec4<u32>; var hq${s}: vec4<u32>;`);
    const rh = `let u = t + ${s}u * T; let r = u / 2u; let h = u % 2u; let c = (k0 % 256u) / 64u;`;
    loadA.push(`{ ${rh} ${aIf} { let blk = ((om + r) * (p.k / 256u) + k0 / 256u) * 9u; hd${s} = A4[blk]; hq${s} = A4[blk + 1u + c * 2u + h]; } }`);
    putA.push(`{ ${rh} ${aIf} { let dm = unpack2x16float(hd${s}.x); let sm = scale_min(hd${s}.y, hd${s}.z, hd${s}.w, c * 2u + h);
      SCA[h * (BM / 4u) + r / 4u][r % 4u] = dm.x * f32(sm.x); MNA[h * (BM / 4u) + r / 4u][r % 4u] = dm.y * f32(sm.y);
      ${[0, 1, 2, 3].map((i) => `QA[(h * 4u + ${i}u) * (BM / 4u) + r / 4u][r % 4u] = hq${s}[${i}] & 0x0F0F0F0Fu; QA[(8u + h * 4u + ${i}u) * (BM / 4u) + r / 4u][r % 4u] = (hq${s}[${i}] >> 4u) & 0x0F0F0F0Fu;`).join(' ')} } }`);
  }
  // 激活：每列每 64 个 k 是 4 个 vec4<u32>（u % 4 是第几个），尺度每列两个 vec2
  if (q81 === 'block') for (let s = 0; s < bPer; s++) {
    regs.push(`var gw${s}: array<u32, 9>;`);
    const nh = `let u = t + ${s}u * T; let n = u / 2u; let h = u % 2u;`;
    loadB.push(`{ ${nh} ${bIf} { let w = ((on + n) * (p.k / 32u) + k0 / 32u + h) * 9u; for (var i = 0u; i < 9u; i++) { gw${s}[i] = QW[w + i]; } } }`);
    putB.push(`{ ${nh} ${bIf} { let f = unpack2x16float(gw${s}[0]); DB[h * (BN / 4u) + n / 4u][n % 4u] = f.x; SBS[h * (BN / 4u) + n / 4u][n % 4u] = f.y;
      for (var i = 0u; i < 8u; i++) { QB[(h * 8u + i) * (BN / 4u) + n / 4u][n % 4u] = gw${s}[i + 1u]; } } }`);
  }
  const wPer = Math.ceil((bn * 18) / threads);
  if (q81 === 'word') for (let s = 0; s < wPer; s++) {
    regs.push(`var gv${s}: u32;`);
    const nw = `let u = t + ${s}u * T; let n = u / 18u; let o = u % 18u;`;
    loadB.push(`{ ${nw} ${guard(bn * 18)} { gv${s} = QW[((on + n) * (p.k / 32u) + k0 / 32u) * 9u + o]; } }`);
    putB.push(`{ ${nw} ${guard(bn * 18)} { let h = o / 9u; let j = o % 9u;
      if (j == 0u) { let f = unpack2x16float(gv${s}); DB[h * (BN / 4u) + n / 4u][n % 4u] = f.x; SBS[h * (BN / 4u) + n / 4u][n % 4u] = f.y; }
      else { QB[(h * 8u + j - 1u) * (BN / 4u) + n / 4u][n % 4u] = gv${s}; } } }`);
  }
  for (let s = 0; !q81 && s < qPer; s++) {
    regs.push(`var gq${s}: vec4<u32>;`);
    const nq = `let u = t + ${s}u * T; let n = u / 4u; let q = u % 4u;`;
    loadB.push(`{ ${nq} ${qIf} { gq${s} = QG[(on + n) * (p.k / 16u) + k0 / 16u + q]; } }`);
    putB.push(`{ ${nq} ${qIf} { ${[0, 1, 2, 3].map((c) => `QB[((q / 2u) * 8u + (q % 2u) * 4u + ${c}u) * (BN / 4u) + n / 4u][n % 4u] = gq${s}[${c}];`).join(' ')} } }`);
  }
  for (let s = 0; !q81 && s < bPer; s++) {
    regs.push(`var gs${s}: vec2<f32>;`);
    const nh = `let u = t + ${s}u * T; let n = u / 2u; let h = u % 2u;`;
    loadB.push(`{ ${nh} ${bIf} { gs${s} = QS[(on + n) * (p.k / 32u) + k0 / 32u + h]; } }`);
    putB.push(`{ ${nh} ${bIf} { DB[h * (BN / 4u) + n / 4u][n % 4u] = gs${s}.x; SBS[h * (BN / 4u) + n / 4u][n % 4u] = gs${s}.y; } }`);
  }
  const step = `
    for (var s = 0u; s < 2u; s++) {
      ${inits.join(' ')}
      for (var kq = 0u; kq < 8u; kq++) { let row = s * 8u + kq; ${dots.join(' ')} }
      ${scales.join(' ')}
    }`;
  const body = `
  for (var k0 = 0u; k0 < p.k; k0 += 64u) {
    ${loadA.join(' ')} ${loadB.join(' ')}
    ${putA.join(' ')} ${putB.join(' ')}
    workgroupBarrier();
    ${step}
    workgroupBarrier();
  }`;
  return {
    name: `dp4a-${bm}x${bn}-r${rm}x${rn}${q81 ? `-q81-${q81}` : ''}`, bm, bn, threads, q4k: true,
    pre: { code: q81 ? QUANT_Q8_1 : QUANT_Q8, per: 32 * 256, q81: !!q81 },
    code: /* wgsl */ `
requires packed_4x8_integer_dot_product;
struct P { m: u32, n: u32, k: u32 }
@group(0) @binding(0) var<storage, read> A4: array<vec4<u32>>;
${q81 ? '@group(0) @binding(1) var<storage, read> QW: array<u32>;' : `@group(0) @binding(1) var<storage, read> QG: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read> QS: array<vec2<f32>>;`}
@group(0) @binding(2) var<storage, read_write> C4: array<vec4<f32>>;
@group(0) @binding(3) var<uniform> p: P;
fn sbyte(w0: u32, w1: u32, w2: u32, i: u32) -> u32 {
  let w = select(select(w2, w1, i < 8u), w0, i < 4u);
  return (w >> (8u * (i % 4u))) & 255u;
}
fn scale_min(w0: u32, w1: u32, w2: u32, j: u32) -> vec2<u32> {
  if (j < 4u) { return vec2<u32>(sbyte(w0, w1, w2, j) & 63u, sbyte(w0, w1, w2, j + 4u) & 63u); }
  let s = sbyte(w0, w1, w2, j + 4u);
  return vec2<u32>((s & 15u) | ((sbyte(w0, w1, w2, j - 4u) >> 6u) << 4u), (s >> 4u) | ((sbyte(w0, w1, w2, j) >> 6u) << 4u));
}
const WM = ${wm}u; const WN = ${wn}u; const T = ${threads}u; const BM = ${bm}u; const BN = ${bn}u;
const MAGIC = 0x4B400000i; const MAGICF = 12582912.0;
var<workgroup> QA: array<vec4<u32>, 16u * BM / 4u>;
var<workgroup> QB: array<vec4<u32>, 16u * BN / 4u>;
var<workgroup> SCA: array<vec4<f32>, BM / 2u>;
var<workgroup> MNA: array<vec4<f32>, BM / 2u>;
var<workgroup> DB: array<vec4<f32>, BN / 2u>;
var<workgroup> SBS: array<vec4<f32>, BN / 2u>;
@compute @workgroup_size(${threads})
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let lm = t % WM; let ln = t / WM;
  let om = wg.x * BM; let on = wg.y * BN;
  ${accs.join('\n  ')}
  ${regs.join('\n  ')}
  ${body}
  ${stores.join('\n  ')}
}`,
  };
};

// 激活量化：每线程一列里的 32 个 k，写 8 个 int8×4 与 (d, Σb)。
const QUANT_Q8 = /* wgsl */ `
requires packed_4x8_integer_dot_product;
@group(0) @binding(0) var<storage, read> B4: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> QG: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read_write> QS: array<vec2<f32>>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let g = gid.x;
  var v: array<vec4<f32>, 8>;
  var mx = vec4<f32>(0.0); var sum = vec4<f32>(0.0);
  for (var i = 0u; i < 8u; i++) { v[i] = B4[g * 8u + i]; mx = max(mx, abs(v[i])); sum += v[i]; }
  let amax = max(max(mx.x, mx.y), max(mx.z, mx.w));
  let id = select(0.0, 127.0 / amax, amax > 0.0);
  var w: array<u32, 8>;
  for (var i = 0u; i < 8u; i++) { w[i] = pack4xI8(bitcast<vec4<i32>>(fma(v[i], vec4<f32>(id), vec4<f32>(12582912.0)))); }
  QG[g * 2u] = vec4<u32>(w[0], w[1], w[2], w[3]); QG[g * 2u + 1u] = vec4<u32>(w[4], w[5], w[6], w[7]);
  QS[g] = vec2<f32>(amax / 127.0, (sum.x + sum.y) + (sum.z + sum.w));
}`;

// 同上，写成 ggml 的 q8_1 块：f16 d 与 s = d·Σq，再 8 个 int8×4。
const QUANT_Q8_1 = QUANT_Q8.replace(/@group\(0\) @binding\(1\)[^]*$/, `@group(0) @binding(1) var<storage, read_write> QW: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let g = gid.x;
  var v: array<vec4<f32>, 8>;
  var mx = vec4<f32>(0.0);
  for (var i = 0u; i < 8u; i++) { v[i] = B4[g * 8u + i]; mx = max(mx, abs(v[i])); }
  let amax = max(max(mx.x, mx.y), max(mx.z, mx.w));
  let d = amax / 127.0;
  let id = select(0.0, 127.0 / amax, amax > 0.0);
  var qsum = 0i;
  for (var i = 0u; i < 8u; i++) {
    let w = pack4xI8(bitcast<vec4<i32>>(fma(v[i], vec4<f32>(id), vec4<f32>(12582912.0))));
    QW[g * 9u + 1u + i] = w;
    qsum += dot4I8Packed(w, 0x01010101u);
  }
  QW[g * 9u] = pack2x16float(vec2<f32>(d, d * f32(qsum)));
}`);

// ggml-webgpu 补丁里的 mul_mat_big_tile.wgsl，按类型展开到 wgsl/ 下（wgsl-gen.sh 生成）；绑定与参数照 ggml 的 MulMatParams，
// 自带 m、n 越界保护，所以形状可以不是 128 的倍数。
const fileKernel = async (type) => ({
  name: `ggml-big-${type}`, bm: 128, bn: 128, threads: 256, src0: type, ggml: true,
  code: await (await fetch(`wgsl/big-${type}.wgsl`)).text(),
});

const KERNELS = {
  'ggml': ggmlRegTile,
  'big': () => bigTile(),
  'big-pf': () => bigTile({ prefetch: true }),
  'big-k32': () => bigTile({ bk: 32 }),
  'big-128x64': () => bigTile({ rn: 1 }),
  'big-r4x2': () => bigTile({ rm: 4, rn: 2, wm: 8, wn: 16 }),
  'big-64x64': () => bigTile({ wm: 8, wn: 8 }),
  'q4k': () => bigTile({ q4k: true }),
  'q4k-pf': () => bigTile({ q4k: true, prefetch: true }),
  'q4k-r4x2': () => bigTile({ q4k: true, rm: 4, rn: 2, wm: 8, wn: 16, bk: 8 }),
  'q4k-dp4a': () => dp4aTile(),
  'q4k-dp4a-128x64': () => dp4aTile({ wm: 16 }),
  'q4k-dp4a-q81-block': () => dp4aTile({ q81: 'block' }),
  'q4k-dp4a-q81-word': () => dp4aTile({ q81: 'word' }),
  'tile-f16': () => fileKernel('F16'),
  'tile-bf16': () => fileKernel('BF16'),
  'tile-q4k': () => fileKernel('Q4_K'),
  'tile-q5k': () => fileKernel('Q5_K'),
};

// Q4_K：每 256 个值一块 144 字节（d、dmin 各 f16，12 字节 6 位的子块尺度与最小值，128 字节 4 位量化值）。
// 随机造块，返回块字节与反量化后的浮点矩阵（参考值用）。
function randomQ4K(M, K) {
  const nb = K / 256, bytes = new Uint8Array(M * nb * 144), deq = new Float32Array(M * K);
  const h = new Float16Array(2);
  for (let r = 0; r < M; r++) for (let b = 0; b < nb; b++) {
    const o = (r * nb + b) * 144;
    h[0] = 0.002 + Math.random() * 0.004; h[1] = Math.random() * 0.004;
    bytes.set(new Uint8Array(h.buffer), o);
    for (let i = 4; i < 144; i++) bytes[o + i] = (Math.random() * 256) | 0;
    const s = bytes.subarray(o + 4, o + 16), q = bytes.subarray(o + 16, o + 144);
    for (let j = 0; j < 8; j++) {
      const sc = j < 4 ? s[j] & 63 : (s[j + 4] & 15) | ((s[j - 4] >> 6) << 4);
      const mn = j < 4 ? s[j + 4] & 63 : (s[j + 4] >> 4) | ((s[j] >> 6) << 4);
      const c = j >> 1, hi = j & 1;
      for (let l = 0; l < 32; l++) {
        const nib = (q[c * 32 + l] >> (4 * hi)) & 15;
        deq[r * K + b * 256 + j * 32 + l] = Number(h[0]) * sc * nib - Number(h[1]) * mn;
      }
    }
  }
  return { bytes, deq };
}

// Q5_K：每块 176 字节，比 Q4_K 多 32 字节高位（第 l 字节的第 j 位是子块 j 第 l 个值的第 5 位），放在尺度与 4 位值之间。
function randomQ5K(M, K) {
  const nb = K / 256, bytes = new Uint8Array(M * nb * 176), deq = new Float32Array(M * K);
  const h = new Float16Array(2);
  for (let r = 0; r < M; r++) for (let b = 0; b < nb; b++) {
    const o = (r * nb + b) * 176;
    h[0] = 0.001 + Math.random() * 0.002; h[1] = Math.random() * 0.004;
    bytes.set(new Uint8Array(h.buffer), o);
    for (let i = 4; i < 176; i++) bytes[o + i] = (Math.random() * 256) | 0;
    const s = bytes.subarray(o + 4, o + 16), qh = bytes.subarray(o + 16, o + 48), q = bytes.subarray(o + 48, o + 176);
    for (let j = 0; j < 8; j++) {
      const sc = j < 4 ? s[j] & 63 : (s[j + 4] & 15) | ((s[j - 4] >> 6) << 4);
      const mn = j < 4 ? s[j + 4] & 63 : (s[j + 4] >> 4) | ((s[j] >> 6) << 4);
      const c = j >> 1, hi = j & 1;
      for (let l = 0; l < 32; l++) {
        const v = ((q[c * 32 + l] >> (4 * hi)) & 15) | (((qh[l] >> j) & 1) << 4);
        deq[r * K + b * 256 + j * 32 + l] = Number(h[0]) * sc * v - Number(h[1]) * mn;
      }
    }
  }
  return { bytes, deq };
}

// BF16：取 f32 的高 16 位（截断），参考值用截断后的数。
function toBF16(a) {
  const f = new Float32Array(a), u = new Uint32Array(f.buffer), bytes = new Uint16Array(a.length), deq = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) { bytes[i] = u[i] >>> 16; u[i] &= 0xffff0000; deq[i] = f[i]; }
  return { bytes, deq };
}

async function run() {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const info = adapter.info ?? {};
  const lim = adapter.limits;
  const device = await adapter.requestDevice({
    requiredFeatures: ['shader-f16'],
    requiredLimits: {
      maxStorageBufferBindingSize: lim.maxStorageBufferBindingSize,
      maxBufferSize: lim.maxBufferSize,
      maxComputeWorkgroupStorageSize: lim.maxComputeWorkgroupStorageSize,
      maxComputeInvocationsPerWorkgroup: lim.maxComputeInvocationsPerWorkgroup,
    },
  });
  const out = { adapter: `${info.vendor} ${info.architecture} ${info.description}`, wgStorage: lim.maxComputeWorkgroupStorageSize, rows: [] };
  const names = (params.get('kernels') ?? Object.keys(KERNELS).join(',')).split(',');
  for (const [M, N, K] of SHAPES) {
    const a = new Float16Array(M * K), b = new Float32Array(N * K);
    for (let i = 0; i < a.length; i++) a[i] = (Math.random() - 0.5);
    for (let i = 0; i < b.length; i++) b[i] = (Math.random() - 0.5);
    const buf = (data, usage) => {
      const g = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(g, 0, data); return g;
    };
    const ga = buf(a, GPUBufferUsage.STORAGE), gb = buf(b, GPUBufferUsage.STORAGE);
    const want = (t) => names.some((n) => n.replace('tile-', '').startsWith(t));
    const src0 = {
      q4k: want('q4k') ? randomQ4K(M, K) : null,
      Q5_K: want('q5k') ? randomQ5K(M, K) : null,
      BF16: want('bf16') ? toBF16(a) : null,
    };
    src0.Q4_K = src0.q4k;
    const gsrc = Object.fromEntries(Object.entries(src0).filter(([, v]) => v).map(([k, v]) => [k, buf(v.bytes, GPUBufferUsage.STORAGE)]));
    const gc = device.createBuffer({ size: M * N * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const gp = buf(new Uint32Array([M, N, K, 0]), GPUBufferUsage.UNIFORM);
    const ggmlParams = (type) => {
      const s01 = type === 'F16' || type === 'BF16' ? K : K / 256;
      return buf(new Uint32Array([0, 0, 0, M, N, K, s01, K, M * s01, N * K, M * s01, N * K, 1, 1, 1, 1]), GPUBufferUsage.UNIFORM);
    };
    const read = device.createBuffer({ size: M * N * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    for (const name of names) {
      const kdef = await KERNELS[name]();
      const row = { shape: [M, N, K], kernel: kdef.name };
      if (!kdef.ggml && (M % kdef.bm || N % kdef.bn)) continue;
      try {
        device.pushErrorScope('validation');
        const module = device.createShaderModule({ code: kdef.code });
        const ci = await module.getCompilationInfo();
        const errs = ci.messages.filter((m) => m.type === 'error');
        if (errs.length) throw new Error(errs.map((m) => `${m.lineNum}:${m.message}`).join('; '));
        const t0 = performance.now();
        const pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
        row.compileMs = Math.round(performance.now() - t0);
        const ga0 = kdef.q4k ? gsrc.q4k : kdef.ggml && kdef.src0 !== 'F16' ? gsrc[kdef.src0] : ga;
        const bind = (p, bufs) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: bufs.map((buffer, binding) => ({ binding, resource: { buffer } })) });
        let bg, pre;
        if (kdef.pre) {
          const qpipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: kdef.pre.code }), entryPoint: 'main' } });
          const groups = (N * K) / kdef.pre.per;
          if (kdef.pre.q81) {   // q8_1 块：每 32 个 k 9 个字（f16 d、s 与 8 个 int8×4）
            const qw = device.createBuffer({ size: (N * K / 32) * 36, usage: GPUBufferUsage.STORAGE });
            pre = { pipe: qpipe, bg: bind(qpipe, [gb, qw]), groups };
            bg = bind(pipe, [ga0, qw, gc, gp]);
          } else {
            const qg = device.createBuffer({ size: N * K, usage: GPUBufferUsage.STORAGE });
            const qs = device.createBuffer({ size: (N * K) / 4, usage: GPUBufferUsage.STORAGE });
            pre = { pipe: qpipe, bg: bind(qpipe, [gb, qg, qs]), groups };
            bg = bind(pipe, [ga0, qg, gc, gp, qs]);
          }
        } else bg = bind(pipe, [ga0, gb, gc, kdef.ggml ? ggmlParams(kdef.src0) : gp]);
        const err = await device.popErrorScope();
        if (err) throw new Error(err.message);
        const dispatch = (reps) => {
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          for (let r = 0; r < reps; r++) {
            if (pre) { pass.setPipeline(pre.pipe); pass.setBindGroup(0, pre.bg); pass.dispatchWorkgroups(pre.groups); }
            pass.setPipeline(pipe); pass.setBindGroup(0, bg);
            if (kdef.ggml) pass.dispatchWorkgroups(Math.ceil(M / kdef.bm) * Math.ceil(N / kdef.bn));
            else pass.dispatchWorkgroups(M / kdef.bm, N / kdef.bn);
          }
          pass.end();
          return enc;
        };
        const enc = dispatch(1);
        enc.copyBufferToBuffer(gc, 0, read, 0, M * N * 4);
        device.queue.submit([enc.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const c = new Float32Array(read.getMappedRange().slice(0));
        read.unmap();
        let maxErr = 0;
        for (let s = 0; s < 64; s++) {
          const m = s ? (s * 7919) % M : M - 1, n = s ? (s * 104729) % N : N - 1; // 第一个抽最后一行一列
          const av = kdef.q4k ? src0.q4k.deq : kdef.ggml && kdef.src0 !== 'F16' ? src0[kdef.src0].deq : a;
          let ref = 0; for (let k = 0; k < K; k++) ref += av[m * K + k] * b[n * K + k];
          maxErr = Math.max(maxErr, Math.abs(c[n * M + m] - ref) / Math.sqrt(K));
        }
        row.err = Number(maxErr.toExponential(2));
        const flop = 2 * M * N * K;
        let best = Infinity;
        for (let round = 0; round < 5; round++) {
          const reps = 10;
          const t = performance.now();
          device.queue.submit([dispatch(reps).finish()]);
          await device.queue.onSubmittedWorkDone();
          best = Math.min(best, (performance.now() - t) / reps);
        }
        row.ms = Number(best.toFixed(3));
        row.tflops = Number((flop / best / 1e9).toFixed(2));
      } catch (e) {
        row.error = String(e.message ?? e).slice(0, 400);
      }
      out.rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
  return out;
}

window.result = run().catch((e) => ({ error: String(e) }));
