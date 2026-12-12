"""基线对照：每个组合的图跟参考组合（ref：DiT Q8_0 + TE Q8_0）同提示词同种子的图比 PSNR、LPIPS。

用法（工作站，度量 venv）：py/bin/python -I repo/engine/native/metrics.py out/baseline [ref]
读 <目录>/<组合>--<提示词>.png，按组合打印每张和平均；LPIPS 用 alex 网络（越小越像，0.1 以下肉眼难分）。
"""
import math
import sys
from collections import defaultdict
from pathlib import Path

import lpips
import numpy as np
import torch
from PIL import Image


def load(path: Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.float32) / 255.0


def psnr(a: np.ndarray, b: np.ndarray) -> float:
    mse = float(np.mean((a - b) ** 2))
    return math.inf if mse == 0 else 10 * math.log10(1.0 / mse)


def main() -> None:
    root = Path(sys.argv[1])
    ref = sys.argv[2] if len(sys.argv) > 2 else "ref"
    net = lpips.LPIPS(net="alex", verbose=False)
    tensor = lambda x: torch.from_numpy(x).permute(2, 0, 1)[None] * 2 - 1  # noqa: E731
    rows: dict[str, list[tuple[str, float, float]]] = defaultdict(list)
    for path in sorted(root.glob("*--*.png")):
        combo, prompt = path.stem.split("--", 1)
        base = root / f"{ref}--{prompt}.png"
        if combo == ref or not base.exists():
            continue
        a, b = load(path), load(base)
        with torch.no_grad():
            d = float(net(tensor(a), tensor(b)))
        rows[combo].append((prompt, psnr(a, b), d))
    for combo, items in rows.items():
        cells = "  ".join(f"{p} {v:.1f}dB/{d:.3f}" for p, v, d in items)
        mean_p = sum(v for _, v, _ in items) / len(items)
        mean_d = sum(d for _, _, d in items) / len(items)
        print(f"{combo:20s} 平均 {mean_p:5.1f} dB  LPIPS {mean_d:.3f}   {cells}")


if __name__ == "__main__":
    main()
