# classify.py <warnings.txt> <audit-tree-prefix>: wasm64 format warnings whose expected and passed argument sizes
# differ (wasm varargs: each argument at its own size), plus %l given an 8-byte non-long (native reads 32 bits). Prints "rel:line:col<TAB>expected <- passed<TAB>fmt".
import re, sys
S = {'char':1,'signed char':1,'unsigned char':1,'short':2,'unsigned short':2,'int':4,'unsigned int':4,
     'long':8,'unsigned long':8,'long long':8,'unsigned long long':8,'__int64':8,'unsigned __int64':8,'float':4,'double':8,'wchar_t':2}
def size(t):
    t = t.strip()
    if t.endswith('*') or '(*)' in t or t.startswith('std::nullptr'): return 8
    t = re.sub(r'^(const |volatile )+', '', t)
    return S.get(t)
pre = sys.argv[2].rstrip('/') + '/'
rx = re.compile(r"^(.*?):(\d+):(\d+): warning: format specifies type '([^']+)'(?: \(aka '([^']+)'\))? but the argument has (?:underlying )?type '([^']+)'(?: \(aka '([^']+)'\))?")
for line in open(sys.argv[1]):
    m = rx.match(line)
    if not m: continue
    f, l, c, exp0, eaka, got, aka = m.groups()
    exp = eaka or exp0; g = aka or got
    a, b = size(exp), size(g)
    if a is None or b is None: continue
    if a == b:
        # same size on wasm64, but %l reads a 32-bit long on native x64: an 8-byte non-long argument (time_t, size_t,
        # long long, pointer) prints its low 32 bits there.
        e = re.sub(r'^(const |volatile )+', '', exp.strip()); gg = re.sub(r'^(const |volatile )+', '', g.strip())
        if not (e in ('long', 'unsigned long') and gg not in ('long', 'unsigned long')): continue
    print('%s:%s:%s\t%s <- %s' % (f.replace(pre, ''), l, c, exp, g))
