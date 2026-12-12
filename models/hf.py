#!/usr/bin/env python3
"""Pin and fetch model files from Hugging Face, stdlib only.

  hf.py pin <manifest.json>                 fill rev/size/sha256 for entries that lack them
  hf.py get <manifest.json> <dir> [name...] download (resumable) and verify sha256

Manifest: {"<name>": {"repo": "owner/repo", "file": "path/in/repo", "rev"?, "size"?, "sha256"?}}.
Token (optional): $HF_TOKEN or $HF_TOKEN_FILE; sent to huggingface.co only, never to redirect targets.
"""
import hashlib
import json
import os
import sys
import time
import urllib.parse
import urllib.request

HF = "https://huggingface.co"
CHUNK = 8 << 20


def token():
    tok = os.environ.get("HF_TOKEN", "")
    path = os.environ.get("HF_TOKEN_FILE", "")
    if not tok and path and os.path.exists(path):
        with open(path) as f:
            tok = f.read().strip()
    return tok


def request(url, data=None, headers=None):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    tok = token()
    if tok and url.startswith(HF + "/"):
        req.add_unredirected_header("Authorization", f"Bearer {tok}")
    return req


def api(path, form=None):
    data = urllib.parse.urlencode(form, doseq=True).encode() if form else None
    with urllib.request.urlopen(request(f"{HF}/api/{path}", data), timeout=60) as r:
        return json.load(r)


def pin(manifest_path):
    with open(manifest_path) as f:
        manifest = json.load(f)
    for name, e in manifest.items():
        if all(k in e for k in ("rev", "size", "sha256")):
            continue
        rev = e.get("rev") or api(f"models/{e['repo']}/revision/main")["sha"]
        info = api(f"models/{e['repo']}/paths-info/{rev}", {"paths": [e["file"]]})
        if not info:
            sys.exit(f"{name}: {e['file']} not found in {e['repo']}@{rev}")
        lfs = info[0].get("lfs") or {}
        if not lfs.get("oid"):
            sys.exit(f"{name}: {e['file']} is not an LFS file, no sha256 from the API")
        e.update(rev=rev, size=info[0]["size"], sha256=lfs["oid"])
        print(f"{name}: {e['repo']}@{rev[:10]} {e['file']} {e['size'] / 2**30:.3f} GiB")
    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
        f.write("\n")


def sha256_of(path, h=None):
    h = h or hashlib.sha256()
    with open(path, "rb") as f:
        while block := f.read(CHUNK):
            h.update(block)
    return h


def get_one(name, e, dest):
    out = os.path.join(dest, os.path.basename(e["file"]))
    part = out + ".part"
    if os.path.exists(out) and os.path.getsize(out) == e["size"]:
        print(f"{name}: present {out}")
        return
    h = hashlib.sha256()
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if have > e["size"]:
        os.remove(part)
        have = 0
    if have:
        sha256_of(part, h)
    url = f"{HF}/{e['repo']}/resolve/{e['rev']}/{urllib.parse.quote(e['file'])}"
    attempt = 0
    while have < e["size"]:
        try:
            req = request(url, headers={"Range": f"bytes={have}-"})
            with urllib.request.urlopen(req, timeout=60) as r, open(part, "ab") as f:
                if r.status != 206 and have:
                    sys.exit(f"{name}: server ignored Range (status {r.status})")
                t0, n0 = time.time(), have
                while block := r.read(CHUNK):
                    f.write(block)
                    h.update(block)
                    have += len(block)
                    if time.time() - t0 >= 30:
                        rate = (have - n0) / (time.time() - t0) / 2**20
                        print(f"{name}: {have / e['size']:6.1%} {rate:6.1f} MiB/s", flush=True)
                        t0, n0 = time.time(), have
            attempt = 0
        except OSError as err:
            attempt += 1
            if attempt > 8:
                raise
            print(f"{name}: {err!r}, retry {attempt} at {have} B", flush=True)
            time.sleep(min(60, 2**attempt))
    if have != e["size"] or h.hexdigest() != e["sha256"]:
        os.remove(part)
        sys.exit(f"{name}: size or sha256 mismatch, part file removed")
    os.replace(part, out)
    print(f"{name}: ok {out}", flush=True)


def get(manifest_path, dest, names):
    with open(manifest_path) as f:
        manifest = json.load(f)
    os.makedirs(dest, exist_ok=True)
    for name in names or manifest:
        get_one(name, manifest[name], dest)


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "pin":
        pin(sys.argv[2])
    elif len(sys.argv) >= 4 and sys.argv[1] == "get":
        get(sys.argv[2], sys.argv[3], sys.argv[4:])
    else:
        sys.exit(__doc__)
