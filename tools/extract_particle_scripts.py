#!/usr/bin/env python3
"""extract_particle_scripts — 粒子腳本全檔萃取（粒子深化 2026-12-18）

cpp 載入鏈（X2Game.cpp:1579-1625 REALTIME_SCRIPT_PATCH）：
  GameMajorParticle.txt → GameMajorParticle2..23.txt → GameMinorParticle.txt
  （_INT 系列在 INT_RESOURCE_DEVIDE 下另載；UI*.txt 由 UI 系統載 → 不在本批）

本 tool 從 data036.kom 萃取上述 **23 個其餘檔**（base 檔先前已抽）到
port/public/data/particle/（gitignore local assets）。已存在 → 跳過
（--force 重抽）。供 main.ts 載入鏈與 build_particle_atlas 全檔收集使用。

用法：python3 tools/extract_particle_scripts.py [--kom /tmp/els/kom/data036.kom]
      [--force]
"""
import argparse, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kom_extract import parse_kom, extract_member  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'port', 'public', 'data', 'particle')

# cpp X2Game.cpp:1580-1625 順序（base :1579 先前已抽）
FILES = ([f'GameMajorParticle{i}.txt' for i in range(2, 24)]
         + ['GameMinorParticle.txt'])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--kom', default='/tmp/els/kom/data036.kom')
    ap.add_argument('--force', action='store_true', help='已存在也重抽')
    args = ap.parse_args()
    if not os.path.exists(args.kom):
        print(f'kom not found: {args.kom}', file=sys.stderr)
        return 1
    ver, files, data = parse_kom(args.kom)
    by_name = {f['name'].lower(): f for f in files}
    os.makedirs(OUT_DIR, exist_ok=True)
    ok = skip = miss = 0
    for name in FILES:
        f = by_name.get(name.lower())
        if f is None:
            print(f'MISSING in kom: {name}', file=sys.stderr)
            miss += 1
            continue
        out = os.path.join(OUT_DIR, name)
        if os.path.exists(out) and not args.force:
            skip += 1
            continue
        blob = extract_member(files, data, f['name'])
        if blob is None:
            print(f'extract failed: {name}', file=sys.stderr)
            miss += 1
            continue
        with open(out, 'wb') as fh:
            fh.write(blob)
        ok += 1
        print(f'  + {name} ({len(blob)} B)')
    print(f'done: extracted {ok}, skipped {skip}, missing {miss} → {OUT_DIR}')
    return 1 if miss else 0


if __name__ == '__main__':
    raise SystemExit(main())
