# npos32.py <compile-list> <tree> <out>: find comparisons of basic_string::npos with
# an unsigned type of <= 4 bytes (unsigned int/short/char, uint32...), in either spelling: T::npos, s.npos, p->npos.
# Native x64 STLport (MSVC config, _STLP_STATIC_CONST_INIT_BUG) has enum { npos = -1 }, which equals a 32-bit unsigned -1;
# ours is size_t 2^64-1, so on wasm64 such a compare has the opposite result (TextManager abort, RemoteDebug hang).
# Complements clang -Wtautological-constant-out-of-range-compare, which misses the s.npos / p->npos member forms.
# A static_cast<unsigned int>(npos) operand (SWG_NPOS32) is the native value and is not reported.
# Output lines: file:line:col<TAB>op<TAB>other-type<TAB>expr
import os, sys
from multiprocessing import Pool
import clang.cindex as ci
K = ci.CursorKind; TK = ci.TypeKind
NARROW = (TK.UINT, TK.USHORT, TK.UCHAR, TK.CHAR_U)
OPS = ('==', '!=', '<', '>', '<=', '>=')
def strip(c):
    while c.kind in (K.UNEXPOSED_EXPR, K.PAREN_EXPR) and len(list(c.get_children())) == 1:
        c = next(c.get_children())
    return c
def is_npos(c):
    c = strip(c)
    return c.kind in (K.DECL_REF_EXPR, K.MEMBER_REF_EXPR) and c.spelling == 'npos'
def narrow(c):
    # the operand's own type, below the implicit conversion to size_t
    while c.kind in (K.UNEXPOSED_EXPR, K.PAREN_EXPR) and len(list(c.get_children())) == 1:
        t = c.type.get_canonical().kind
        if t in NARROW: return c.type.spelling
        c = next(c.get_children())
    t = c.type.get_canonical().kind
    return c.type.spelling if t in NARROW else None
def op_of(b, l, r):
    le = l.extent.end
    for t in b.get_tokens():
        if (t.extent.start.line, t.extent.start.column) >= (le.line, le.column) and t.spelling in OPS: return t.spelling
    return None
def work(item):
    f, args = item
    out = []
    try:
        tu = ci.Index.create().parse(f, args=args)
    except Exception as e:
        return [('ERROR', f, str(e))]
    if not tu: return [('ERROR', f, 'parse')]
    errs = [d for d in tu.diagnostics if d.severity >= ci.Diagnostic.Error]
    if errs: out.append(('ERROR', f, str(errs[0])))
    def visit(c):
        for ch in c.get_children():
            if ch.kind == K.BINARY_OPERATOR and ch.location.file and not str(ch.location.file).startswith(os.path.expandvars('${EMSDK}')):
                kids = list(ch.get_children())
                if len(kids) == 2:
                    l, r = kids
                    for a, b in ((l, r), (r, l)):
                        if is_npos(a) and not is_npos(b):
                            n = narrow(b)
                            o = op_of(ch, l, r)
                            if n and o:
                                loc = ch.location
                                expr = ' '.join(x.spelling for x in ch.get_tokens())[:140]
                                out.append(('HIT', '%s:%d:%d' % (loc.file, loc.line, loc.column), o, n, expr))
            visit(ch)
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
