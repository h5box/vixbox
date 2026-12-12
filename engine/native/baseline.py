#!/usr/bin/env python3
"""Native baseline: Turbo text-to-image over a prompt x weight-combination grid, with images, logs and wall times.

  baseline.py <sd-cli> <models dir> <out dir> [combo...]

Weights are the names of models/candidates.json, looked up as files in <models dir>. Prompts are our own test
prompts (photo, Chinese and English lettering, illustration, RGBA). Every run is a fresh process, so its wall time
includes loading; the step and stage times are in its log. Results append to <out dir>/runs.jsonl.
"""
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MANIFEST = os.path.join(HERE, "..", "..", "models", "candidates.json")

PROMPTS = {
    "fox": "a red fox sitting in a snowy pine forest at dawn, soft golden light, photorealistic, 85mm",
    "teahouse": "一家老式茶馆门口的木质招牌，上面用毛笔写着“清风茶舍”四个大字，傍晚暖光，街景摄影",
    "poster": "a minimalist poster with the word \"VIXBOX\" in bold white sans-serif letters on a teal background, "
              "a small folded paper boat below the word",
    "island": "an isometric illustration of a tiny island with a lighthouse and two palm trees, flat pastel colors",
}
SEEDS = (42, 43)  # stems of seeds after the first get a "-s<seed>" suffix

# name: (diffusion model, text encoder); "ref" is the Q8_0 pair everything else is compared with.
COMBOS = {
    "ref": ("dit-q8", "te-q8"),
    "dit-ad-q4k": ("dit-ad-q4k", "te-q8"),
    "dit-unsloth-q4km": ("dit-unsloth-q4km", "te-q8"),
    "dit-unsloth-q3kxl": ("dit-unsloth-q3kxl", "te-q8"),
    "te-q4km": ("dit-q8", "te-q4km"),
    "te-iq4xs": ("dit-q8", "te-iq4xs"),
    "te-q3km": ("dit-q8", "te-q3km"),
    "te-darrell-q4km": ("dit-q8", "te-darrell-q4km"),
    "ship": ("dit-ad-q4k", "te-q4km"),
    "ship-iq4": ("dit-ad-q4k", "te-iq4xs"),
}


def main(sdcli, models, out, combos):
    with open(MANIFEST) as f:
        files = {k: os.path.join(models, os.path.basename(v["file"])) for k, v in json.load(f).items()}
    os.makedirs(out, exist_ok=True)
    for combo in combos or COMBOS:
        dit, te = COMBOS[combo]
        for seed, (pname, prompt) in ((s, p) for s in SEEDS for p in PROMPTS.items()):
            stem = os.path.join(out, f"{combo}--{pname}" + ("" if seed == SEEDS[0] else f"-s{seed}"))
            if os.path.exists(stem + ".png"):
                continue
            cmd = [sdcli, "--diffusion-model", files[dit], "--llm", files[te], "--vae", files["vae-texfix"],
                   "-p", prompt, "--sigmas", "qwen-image-2.1-turbo", "--steps", "8", "--cfg-scale", "1.0",
                   "--sampling-method", "euler", "-W", "1024", "-H", "1024", "-s", str(seed),
                   "-o", stem + ".png", "-v"]
            t0 = time.time()
            with open(stem + ".log", "w") as log:
                code = subprocess.call(cmd, stdout=log, stderr=subprocess.STDOUT)
            rec = {"combo": combo, "prompt": pname, "dit": dit, "te": te, "seed": seed, "code": code,
                   "wall_s": round(time.time() - t0, 2)}
            with open(os.path.join(out, "runs.jsonl"), "a") as f:
                f.write(json.dumps(rec) + "\n")
            print(json.dumps(rec), flush=True)


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:])
