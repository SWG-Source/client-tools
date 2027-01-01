# unfixfmt.py <files...>: undo fixfmt.py (remove the SWG_W64_FMT header block + #line, unwrap the call sites).
import re, sys
for p in sys.argv[1:]:
    s = open(p, newline='', encoding='latin-1').read()
    s = re.sub(r'#ifndef SWG_W64_FMT\r?\n.*?#endif\r?\n#endif\r?\n#line \d+\r?\n', '', s, flags=re.S)
    out = []; i = 0
    while True:
        j = s.find('SWG_W64_FMT', i)
        if j < 0: out.append(s[i:]); break
        k = s.index('(', j); d = 0; e = k
        while True:
            if s[e] == '(': d += 1
            elif s[e] == ')':
                d -= 1
                if d == 0: break
            e += 1
        name = s[j:k]; n = 2 if name == 'SWG_W64_FMTL' else 1
        inner = s[k+1:e]; parts = inner.split(', ', n)
        out.append(s[i:j]); out.append(parts[n]); i = e + 1
    open(p, 'w', newline='', encoding='latin-1').write(''.join(out))
