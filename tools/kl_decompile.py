#!/usr/bin/env python3
"""Batch decompile March-2014 KL bytecode (1B 4B 4C 81) -> Lua source.

Pipeline (verified against forfun5134/els0114 tools/luasrc.py decompile_bc):
  header swap: b'\\x1bKL\\x81' + rest  ->  b'\\x1bLJ\\x01' + rest   (stock LuaJIT 2.0)
  then vendored LJD (els0114 elstools/vendor/ljd, slotworks fix baked in).

Usage: kl_decompile.py <in_dir> <out_dir>
Mirrors the directory tree (in_dir may be a root containing many packages);
keeps same relative path and name. Auto-recovery ladder per docs/assets/02 §2:
  plain -> recursionlimit(50000) -> --no-unwarp (OOM/timeout fallbacks).
Failures are logged. Needs LJD_ROOT (vendored LJD from forfun5134/els0114).
"""
import os, sys, shutil, traceback, multiprocessing as mp

import os
# Vendored LJD (with slotworks fix) from forfun5134/els0114, path overridable:
#   git clone --filter=blob:none --sparse --depth 1 https://github.com/forfun5134/els0114.git
#   cd els0114 && git sparse-checkout set elstools/vendor/ljd
LJD_ROOT = os.environ.get('LJD_ROOT', '/tmp/els/els0114/elstools/vendor/ljd')
STD_BC = b'\x1bLJ\x01'

MAIN_PY = os.path.join(LJD_ROOT, 'main.py')

def _run_ljd(tmp_in, tmp_out, timeout, no_unwarp=False, recursionlimit=False):
    """一次 LJD 嘗試。回傳 (rc, stderr, timed_out)。"""
    import subprocess
    try:
        if recursionlimit:
            # 提高遞迴上限（docs/assets/02 §2 降級法 1：RecursionError）
            py = ("import sys; sys.setrecursionlimit(50000); "
                  "sys.path.insert(0, %r); sys.argv = ['main.py', '-f', %r, '-o', %r%s]; "
                  "__file__ = %r; "
                  "exec(compile(open(%r, 'rb').read(), %r, 'exec'))"
                  % (LJD_ROOT, tmp_in, tmp_out, ", '--no-unwarp'" if no_unwarp else "",
                     MAIN_PY, MAIN_PY, MAIN_PY))
            r = subprocess.run([sys.executable, '-c', py], capture_output=True,
                               timeout=timeout, cwd=LJD_ROOT)
        else:
            cmd = [sys.executable, MAIN_PY, '-f', tmp_in, '-o', tmp_out]
            if no_unwarp:
                cmd.append('--no-unwarp')  # 降級法 2：跳過 unwarper（OOM/rc=137）
            r = subprocess.run(cmd, capture_output=True, timeout=timeout, cwd=LJD_ROOT)
        return r.returncode, r.stderr, False
    except subprocess.TimeoutExpired:
        return -1, b'timeout', True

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
        try:
            # 嘗試梯（docs/assets/02 §2）：plain → recursionlimit → --no-unwarp
            rc, err, timed = _run_ljd(tmp_in, tmp_out, 600)
            if rc == 0 and os.path.isfile(tmp_out):
                shutil.move(tmp_out, dst)
                return (src, 'ok')
            errtxt = err.decode('utf-8', 'replace')
            steps = []
            if timed or 'RecursionError' in errtxt:
                steps.append({'recursionlimit': True, 'no_unwarp': False, 'timeout': 1200})
            steps.append({'recursionlimit': True, 'no_unwarp': True, 'timeout': 1200})
            if not timed and 'RecursionError' not in errtxt:
                steps.insert(0, {'recursionlimit': False, 'no_unwarp': True, 'timeout': 1200})
            for st in steps:
                try:
                    os.remove(tmp_out)
                except OSError:
                    pass
                rc2, err2, timed2 = _run_ljd(tmp_in, tmp_out, st['timeout'],
                                             no_unwarp=st['no_unwarp'],
                                             recursionlimit=st['recursionlimit'])
                if rc2 == 0 and os.path.isfile(tmp_out):
                    shutil.move(tmp_out, dst)
                    tag = 'ok(recover %s%s)' % ('+rlim' if st['recursionlimit'] else '',
                                                '+nounwarp' if st['no_unwarp'] else '')
                    return (src, tag)
                errtxt = err2.decode('utf-8', 'replace')
            return (src, 'ljd rc %s: %s' % (rc2, errtxt[-200:]))
        finally:
            try:
                os.remove(tmp_in)
            except OSError:
                pass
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
            if status == 'ok' or status.startswith('ok('):
                ok += 1
            else:
                fail += 1
                print('FAIL', src, status, flush=True)
            if (i + 1) % 200 == 0:
                print('... %d/%d ok=%d fail=%d' % (i + 1, len(jobs), ok, fail), flush=True)
    print('DONE ok=%d fail=%d' % (ok, fail))

if __name__ == '__main__':
    main()
