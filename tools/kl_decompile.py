#!/usr/bin/env python3
"""Batch decompile March-2014 KL bytecode (1B 4B 4C 81) -> Lua source.

Pipeline (verified against forfun5134/els0114 tools/luasrc.py decompile_bc):
  header swap: b'\\x1bKL\\x81' + rest  ->  b'\\x1bLJ\\x01' + rest   (stock LuaJIT 2.0)
  then vendored LJD (els0114 elstools/vendor/ljd, slotworks fix baked in).

Usage: kl_decompile.py <in_dir> <out_dir>
Mirrors the directory tree; writes <name>.dec.lua? No: keeps same relative path
and name (overwrites nothing - out_dir is separate). Failures are logged.
"""
import os, sys, shutil, traceback, multiprocessing as mp

import os
# Vendored LJD (with slotworks fix) from forfun5134/els0114, path overridable:
#   git clone --filter=blob:none --sparse --depth 1 https://github.com/forfun5134/els0114.git
#   cd els0114 && git sparse-checkout set elstools/vendor/ljd
LJD_ROOT = os.environ.get('LJD_ROOT', '/tmp/els/els0114/elstools/vendor/ljd')
STD_BC = b'\x1bLJ\x01'

def decompile_one(args):
    src, dst = args
    try:
        data = open(src, 'rb').read()
        if data[:4] == b'\x1bKL\x81':
            stock = STD_BC + data[4:]
        elif data[:4] == b'\x1bLJ\x01':
            stock = data
        else:
            return (src, 'skip-header %s' % data[:4].hex())
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        tmp_in = dst + '.tmp.luac'
        tmp_out = dst + '.tmp.lua'
        open(tmp_in, 'wb').write(stock)
        import subprocess
        try:
            r = subprocess.run([sys.executable, os.path.join(LJD_ROOT, 'main.py'), '-f', tmp_in, '-o', tmp_out],
                               capture_output=True, timeout=300)
        except subprocess.TimeoutExpired:
            os.remove(tmp_in)
            return (src, 'ljd timeout')
        if r.returncode != 0 or not os.path.isfile(tmp_out):
            for p in (tmp_in, tmp_out):
                try: os.remove(p)
                except OSError: pass
            return (src, 'ljd rc %s: %s' % (r.returncode, r.stderr.decode('utf-8','replace')[-200:]))
        if not os.path.isfile(tmp_out):
            os.remove(tmp_in)
            return (src, 'no output')
        shutil.move(tmp_out, dst)
        os.remove(tmp_in)
        return (src, 'ok')
    except Exception as e:
        return (src, 'ERR %s: %s' % (type(e).__name__, e))

def main():
    in_dir, out_dir = sys.argv[1], sys.argv[2]
    jobs = []
    for root, d, fs in os.walk(in_dir):
        for fn in fs:
            if fn.lower().endswith('.lua'):
                src = os.path.join(root, fn)
                rel = os.path.relpath(src, in_dir)
                dst = os.path.join(out_dir, rel)
                jobs.append((src, dst))
    print('jobs', len(jobs))
    ok = fail = 0
    with mp.Pool(8) as pool:
        for i, (src, status) in enumerate(pool.imap_unordered(decompile_one, jobs, chunksize=8)):
            if status == 'ok':
                ok += 1
            else:
                fail += 1
                print('FAIL', src, status, flush=True)
            if (i + 1) % 200 == 0:
                print('... %d/%d ok=%d fail=%d' % (i + 1, len(jobs), ok, fail), flush=True)
    print('DONE ok=%d fail=%d' % (ok, fail))

if __name__ == '__main__':
    main()
