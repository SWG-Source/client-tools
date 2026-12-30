# printf-long64.py <compile-list> <tree> <out>: find printf/scanf-family %l integer conversions (and MSVC %l in
# SOE's own formatters) whose argument is a type that is 8 bytes on native x64 too (size_t, ptrdiff_t, intptr_t,
# *_PTR, SIZE_T, time_t, sizeof, pointer difference, container size()): native x64 (LLP64) reads 32 bits of it, so
# values >= 2^32 print truncated natively and in full on wasm64 (LP64). clang -Wformat cannot see this (the types
# match on wasm64). A plain `long`/`unsigned long` variable is fine: it is 32-bit natively.
# compile-list lines: <file>\t<args...> (tab separated). Output lines: file:line:col<TAB>conv<TAB>type<TAB>expr
import os, re, sys
from multiprocessing import Pool
import clang.cindex as ci
K = ci.CursorKind
NATIVE8 = re.compile(r'^(size_t|ssize_t|ptrdiff_t|intptr_t|uintptr_t|SIZE_T|SSIZE_T|(U?LONG|U?INT|DWORD)_PTR|time_t|off_t|size_type|difference_type|__size_t|__ptrdiff_t)$')
CONV = re.compile(r'%(?:\d+\$)?[-+ #0]*(?:\*|\d+)?(?:\.(?:\*|\d+))?(hh|h|ll|l|L|I64|I32|I|z|j|t|q|w)?([diouxXcsSpneEfgGaA%\[])')
def lit_text(c):
    toks = [t.spelling for t in c.get_tokens() if t.kind == ci.TokenKind.LITERAL and t.spelling.endswith('"')]
    return ''.join(re.sub(r'^[LuU8]*"|"$', '', t) for t in toks)
def strip(c):
    while c.kind in (K.UNEXPOSED_EXPR, K.PAREN_EXPR) and len(list(c.get_children())) == 1:
        c = next(c.get_children())
    return c
def native8(c, t):
    s = t
    for _ in range(12):
        n = s.spelling.split('::')[-1].replace('const ', '').strip()
        if NATIVE8.match(n): return n
        if s.kind != ci.TypeKind.TYPEDEF and s.kind != ci.TypeKind.ELABORATED: break
        s = s.get_declaration().underlying_typedef_type if s.kind == ci.TypeKind.TYPEDEF else s.get_named_type()
    c = strip(c)
    if c.kind == K.CXX_UNARY_EXPR or (c.kind == K.UNEXPOSED_EXPR and 'sizeof' in ' '.join(x.spelling for x in c.get_tokens())[:8]): return 'sizeof'
    if c.kind == K.BINARY_OPERATOR:
        kids = list(c.get_children())
        if len(kids) == 2 and all(k.type.get_canonical().kind == ci.TypeKind.POINTER for k in kids): return 'pointer difference'
    return None
def work(item):
    f, args = item
    out = []
    try:
        tu = ci.Index.create().parse(f, args=args, options=ci.TranslationUnit.PARSE_SKIP_FUNCTION_BODIES * 0)
    except Exception as e:
        return [('ERROR', f, str(e))]
    if not tu: return [('ERROR', f, 'parse')]
    errs = [d for d in tu.diagnostics if d.severity >= ci.Diagnostic.Error]
    if errs: out.append(('ERROR', f, str(errs[0])))
    def visit(c):
        for ch in c.get_children():
            if ch.kind == K.CALL_EXPR and ch.location.file and not str(ch.location.file).startswith(os.path.expandvars('${EMSDK}')):
                check(ch)
            visit(ch)
    def check(call):
        args_ = list(call.get_arguments())
        for i, a in enumerate(args_):
            s = strip(a)
            if s.kind == K.STRING_LITERAL:
                fmt = lit_text(s)
                if '%' not in fmt: return
                rest = args_[i + 1:]; k = 0
                for m in CONV.finditer(fmt):
                    ln, cv = m.group(1), m.group(2)
                    if cv == '%': continue
                    k += m.group(0).count('*')
                    if k >= len(rest): return
                    arg = rest[k]; k += 1
                    if ln == 'l' and cv in 'diouxXn':
                        t = arg.type
                        if t.get_canonical().kind == ci.TypeKind.POINTER: t = t.get_pointee()   # scanf
                        if t.get_canonical().kind in (ci.TypeKind.LONG, ci.TypeKind.ULONG):
                            n = native8(arg, t)
                            if n:
                                loc = arg.location
                                expr = ' '.join(x.spelling for x in arg.get_tokens())[:120]
                                out.append(('HIT', '%s:%d:%d' % (loc.file, loc.line, loc.column), m.group(0), n, expr))
                return
    visit(tu.cursor)
    return out
if __name__ == '__main__':
    lst, tree, outp = sys.argv[1:4]
    items = []
    for l in open(lst):
        p = l.rstrip('\n').split('\t'); items.append((p[0], p[1:]))
    hits = set(); errors = []
    with Pool(int(os.environ.get('JOBS', '16'))) as pool:
        for res in pool.imap_unordered(work, items, chunksize=4):
            for r in res:
                if r[0] == 'HIT': hits.add('\t'.join((os.path.normpath(r[1].replace(tree.rstrip('/') + '/', '')),) + r[2:]))
                else: errors.append('%s %s' % (r[1], r[2]))
    open(outp, 'w').write(''.join(h + '\n' for h in sorted(hits)))
    open(outp + '.errors', 'w').write(''.join(e + '\n' for e in errors))
    print('files=%d hits=%d parse-errors=%d' % (len(items), len(hits), len(errors)))
