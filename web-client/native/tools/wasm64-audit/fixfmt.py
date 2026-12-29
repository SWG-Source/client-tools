# fixfmt.py <mismatch-list> <master>: wrap each mismatched printf argument in SWG_W64_FMT*(...) in the file's
# patches/ copy (created with mkpatch.sh when missing). The macros pass, on wasm64 only, exactly the value native
# x64 (LLP64) prints: the format reads 32 bits for int/long and the low 32 bits of an 8-byte slot (size_t,
# time_t, pointers). On wasm32 they expand to (x). Prints one line per edit; exits 1 if any site is unparsed.
import collections, os, re, subprocess, sys
lst, M = sys.argv[1], sys.argv[2]
HDR = '''#ifndef SWG_W64_FMT
// wasm64 (LP64): printf-family arguments are passed at the size the format reads on native x64 (LLP64), with the
// value native prints (32-bit long; low 32 bits of an 8-byte argument). wasm32: unchanged. See NOTES.md "wasm64".
#if defined(__wasm64__)
#define SWG_W64_FMT(T, x)     static_cast<T>(x)
#define SWG_W64_FMTL(T, N, x) static_cast<T>(static_cast<N>(x))
#define SWG_W64_FMTP(T, x)    static_cast<T>(reinterpret_cast<unsigned long long>(x))
#else
#define SWG_W64_FMT(T, x)     (x)
#define SWG_W64_FMTL(T, N, x) (x)
#define SWG_W64_FMTP(T, x)    (x)
#endif
#endif
'''
by = collections.defaultdict(list)
for ln in open(lst):
    loc, kind = ln.rstrip('\n').split('\t')[:2]
    f, l, c = loc.rsplit(':', 2); f = os.path.normpath(f)
    by[f].append((int(l), int(c), kind))
bad = 0; total = 0
for rel, ents in sorted(by.items()):
    p = os.path.join(M, 'patches', rel)
    if os.path.exists(p):   # existing patch (possibly another worker's): keep a backup before editing
        b = os.path.join(M, 'logs', 'fmt64-backups', rel)
        if not os.path.exists(b): os.makedirs(os.path.dirname(b), exist_ok=True); subprocess.check_call(['cp', '-p', p, b])
    else:
        subprocess.check_call([os.path.join(M, 'mkpatch.sh'), 'patches', rel], cwd=M, stdout=subprocess.DEVNULL)
    s = open(p, newline='', encoding='latin-1').read()
    hdr = re.search(r'#ifndef SWG_W64_FMT\r?\n.*?#endif\r?\n#endif\r?\n#line \d+\r?\n', s, re.S)
    if hdr: s = s[:hdr.start()] + s[hdr.end():]   # scan lines refer to the file without the block: edit, then re-insert
    starts = [0] + [i + 1 for i, ch in enumerate(s) if ch == '\n']
    edits = []
    for l, c, kind in sorted(set(ents)):
        exp, got = [x.strip() for x in kind.split('<-')]
        a = starts[l - 1] + c - 1
        i, d = a, 0
        while i < len(s):
            ch = s[i]
            if ch in '"\'':
                q = ch; i += 1
                while s[i] != q: i += 2 if s[i] == '\\' else 1
            elif ch in '([{': d += 1
            elif ch in ')]}':
                if d == 0: break
                d -= 1
            elif ch in ',;' and d == 0: break
            i += 1
        e = i
        while s[e - 1] in ' \t\r\n': e -= 1
        arg = s[a:e]
        if not arg or 'SWG_W64_FMT' in arg or ';' in arg:
            print('UNPARSED %s:%d:%d %r' % (rel, l, c, arg)); bad += 1; continue
        if got.endswith('*') or '(*)' in got: w = 'SWG_W64_FMTP(%s, %s)' % (exp, arg)
        elif exp in ('long', 'unsigned long'):
            w = 'SWG_W64_FMTL(%s, %s, %s)' % (exp, 'int' if exp == 'long' else 'unsigned int', arg)
        else: w = 'SWG_W64_FMT(%s, %s)' % (exp, arg)
        edits.append((a, e, w)); print('%s:%d:%d %s -> %s' % (rel, l, c, kind, w.replace('\n', ' ')))
    for a, e, w in sorted(edits, reverse=True): s = s[:a] + w + s[e:]
    total += len(edits)
    nl = '\r\n' if '\r\n' in s else '\n'
    if 'SWG_W64_FMT(T, x)' not in s:
        m = re.search(r'^#include[^\n]*\n', s, re.M)
        k = s.count('\n', 0, m.end())   # lines up to and including the first #include
        s = s[:m.end()] + (HDR + '#line %d\n' % (k + 1)).replace('\n', nl) + s[m.end():]   # __LINE__ as native
    open(p, 'w', newline='', encoding='latin-1').write(s)
print('edited', total, 'unparsed', bad, 'files', len(by))
sys.exit(1 if bad else 0)
