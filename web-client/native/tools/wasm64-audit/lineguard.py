# lineguard.py <master> <rel...>: after each wasm64-only block in a patches/ file (#if defined(__wasm64__) ...
# #endif, except the SWG_W64_FMT header block, which carries its own #line), insert "#line N" so every following
# line keeps the native source's line number (__LINE__ in DEBUG_FATAL/WARNING text). N comes from aligning the
# patch with the upstream nextgen file. Idempotent. Backups: logs/lineguard-backups/<rel>.
import difflib, os, re, shutil, sys
M = sys.argv[1]; U = os.path.expandvars('${SWG_NEXTGEN_SRC}/')
for rel in sys.argv[2:]:
    p = os.path.join(M, 'patches', rel)
    b = os.path.join(M, 'logs', 'lineguard-backups', rel)
    if not os.path.exists(b): os.makedirs(os.path.dirname(b), exist_ok=True); shutil.copy2(p, b)
    s = open(p, newline='', encoding='latin-1').read(); nl = '\r\n' if '\r\n' in s else '\n'
    a = s.split(nl); o = open(U + rel, newline='', encoding='latin-1').read().split(nl)
    sm = difflib.SequenceMatcher(None, a, o, autojunk=False)
    amap = {}
    for x, y, n in sm.get_matching_blocks():
        for k in range(n): amap[x + k] = y + k
    out = []; cur = 1; depth = None; added = 0   # cur: the line number the compiler gives the next output line
    for i, x in enumerate(a):
        out.append(x)
        m = re.match(r'^#line (\d+)$', x)
        cur = int(m.group(1)) if m else cur + 1
        if re.match(r'^\s*#\s*if\s+defined\(__wasm64__\)', x) and not (i > 0 and a[i - 1].startswith('//') and 'SWG_W64_FMT' in ''.join(a[max(0, i - 3):i])):
            depth = 0
        elif depth is not None:
            if re.match(r'^\s*#\s*if', x): depth += 1
            elif re.match(r'^\s*#\s*endif', x):
                if depth: depth -= 1
                else:
                    depth = None
                    n = i + 1
                    if n < len(a) and not a[n].startswith('#line') and n in amap and amap[n] + 1 != cur:
                        out.append('#line %d' % (amap[n] + 1)); cur = amap[n] + 1; added += 1
    open(p, 'w', newline='', encoding='latin-1').write(nl.join(out))
    print(rel, 'line directives', added)
