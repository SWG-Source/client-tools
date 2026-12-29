"""Keep Emscripten 7.0.5's proxy main but transfer no canvases.

The SDK's crt1_proxy_main.c passes a -1 token. An empty compiler setting
removes the branch that consumes the token in libpthread.js. A nonempty
marker preserves the branch and this step empties just its transfer list.
"""
from pathlib import Path
import os
import re
import sys

if len(sys.argv) != 2:
    raise SystemExit('usage: page-canvas.py SwgClient.mjs')
path = Path(sys.argv[1])
source = path.read_bytes()
marker = b'SWG_SHARED_GPU_PAGE_ONLY'
guard = re.compile(
    rb'(\bif\s*\(\s*transferredCanvasNames\s*===?\s*MAX_PTR\s*\)\s*\{?\s*'
    rb'transferredCanvasNames\s*=\s*)(["\'])' + marker + rb'\2(\s*;?\s*\}?\s*else\b)'
)
if source.count(marker) != 1 or b'_swg_shared_gpu_abi' not in source:
    raise SystemExit('shared GPU needs exactly one transfer marker and its renderer ABI')
new, count = guard.subn(rb'\1\2\2\3', source)
if count != 1 or marker in new:
    raise SystemExit('unexpected Emscripten proxy-main canvas transfer, inspect libpthread.js')
target = path.with_suffix('.page-tmp')
with target.open('xb') as out:
    out.write(new)
os.chmod(target, path.stat().st_mode & 0o777)
os.replace(target, path)
