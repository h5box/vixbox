#!/usr/bin/env python3
"""Copy a GGUF file without some of its tensors (metadata and the other tensors byte for byte).

  strip_gguf.py <in.gguf> <out.gguf> <tensor name>...

Used for the text encoder: Qwen-Image reads the LLM's hidden states, never the LM head (output.weight), so that
can go. The final norm (output_norm.weight) stays: sd.cpp checks that it is in the file although it does not use
it. Follows gguf-py's own gguf_new_metadata.py copy loop; needs the gguf package.
"""
import sys

import gguf


def main(src, dst, drop):
    reader = gguf.GGUFReader(src)
    names = {t.name for t in reader.tensors}
    missing = set(drop) - names
    if missing:
        sys.exit(f"not in {src}: {sorted(missing)}")
    arch = reader.fields[gguf.Keys.General.ARCHITECTURE]
    writer = gguf.GGUFWriter(dst, arch=arch.contents(), endianess=reader.endianess)
    for field in reader.fields.values():
        if field.name == gguf.Keys.General.ARCHITECTURE or field.name.startswith("GGUF."):
            continue
        array = field.types[0] == gguf.GGUFValueType.ARRAY
        writer.add_key_value(field.name, field.contents(), field.types[0],
                             sub_type=field.types[-1] if array else None)
    keep = [t for t in reader.tensors if t.name not in drop]
    for t in keep:
        writer.add_tensor_info(t.name, t.data.shape, t.data.dtype, t.data.nbytes, t.tensor_type)
    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_ti_data_to_file()
    for t in keep:
        writer.write_tensor_data(t.data)
    writer.close()
    dropped = sum(int(t.n_bytes) for t in reader.tensors if t.name in drop)
    print(f"{dst}: {len(keep)} tensors, dropped {len(drop)} ({dropped / 2**20:.1f} MiB)")


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
