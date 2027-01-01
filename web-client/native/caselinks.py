#!/usr/bin/env python3
# Case-correct overlay links. The native build ran on case-insensitive NTFS, so some
# #include lines spell a path with the wrong case (e.g. "archive/AutoDeltaSet.h" for
# include/Archive/AutoDeltaSet.h). For each such include in library code (not
# applications), add a symlink at the mis-cased path pointing to the real file, so the
# upstream source is used unchanged. Run by overlay.sh after all layers; prints each link.
import os, re, sys
R=sys.argv[1]
roots=[]
for base in ['engine/shared/library','engine/client/library','game/shared/library','game/client/library']:
    b=os.path.join(R,base)
    if not os.path.isdir(b): continue
    for l in os.listdir(b):
        for sub in ['include/public','include/private','src/shared']:
            p=os.path.join(b,l,sub)
            if os.path.isdir(p): roots.append(p)
E=os.path.join(R,'external/ours/library')
for l in os.listdir(E):
    for sub in ['include','include/public']:
        p=os.path.join(E,l,sub)
        if os.path.isdir(p): roots.append(p)
# client-libraries worker additions (requested for master caselinks.py): the ui library roots.
U=os.path.join(R,'external/3rd/library/ui')
for sub in ['include','src/win32','src/shared']+['src/shared/'+d for d in sorted(os.listdir(os.path.join(U,'src/shared'))) if os.path.isdir(os.path.join(U,'src/shared',d))]:
    roots.append(os.path.join(U,sub))
def ci_resolve(root, rel):
    # Case-insensitive resolution with backtracking (exact spelling tried first).
    parts=rel.split('/')
    def go(cur, k):
        if k==len(parts): return [] if os.path.isfile(cur) else None
        part=parts[k]
        if part=='..': 
            r=go(os.path.dirname(cur),k+1); return None if r is None else ['..']+r
        try: names=os.listdir(cur)
        except Exception: return None
        cands=([part] if part in names else [])+[n for n in names if n!=part and n.lower()==part.lower()]
        for c in cands:
            r=go(os.path.join(cur,c),k+1)
            if r is not None: return [c]+r
        return None
    r=go(root,0)
    return '/'.join(r) if r else None
inc=re.compile(r'^\s*#\s*include\s*["<]([^">]+)[">]',re.M)
seen={}
for base in ['engine/shared/library','engine/client/library','game/shared/library','game/client/library','external/ours/library','external/3rd/library/ui','external/3rd/library/blat194','external/3rd/library/lcdui_src','external/3rd/library/vivoxSharedWrapper','nextgen']:
    for dp,dn,fn in os.walk(os.path.join(R,base)):
        # Keep the directory filters inside the source tree. A checkout
        # under build-*, or a user-selected parent called build or win32,
        # must produce the same header aliases as any other checkout.
        local='/' + os.path.relpath(dp,R).replace(os.sep,'/') + '/'
        if ('/win32/' in local and not any(k in local for k in ('/3rd/library/ui/','/clientBugReporting/','/blat194/','/lcdui_src/'))) or '/build/' in local: continue
        for f in fn:
            if not f.endswith(('.h','.cpp','.hpp','.inl')): continue
            fp=os.path.join(dp,f)
            try: s=open(fp,errors='replace').read()
            except Exception: continue
            for rel in inc.findall(s):
                if rel in seen: continue
                ok=os.path.exists(os.path.join(dp,rel)) or any(os.path.exists(os.path.join(r,rel)) for r in roots)
                if ok: seen[rel]=None; continue
                fix=ci_resolve(dp,rel) and (dp,ci_resolve(dp,rel))
                if not fix:
                    for r in roots:
                        c=ci_resolve(r,rel)
                        if c: fix=(r,c); break
                seen[rel]=fix
                if fix:
                    link=os.path.normpath(os.path.join(fix[0],rel)); target=os.path.realpath(os.path.join(fix[0],fix[1]))
                    if os.path.lexists(link): continue
                    os.makedirs(os.path.dirname(link),exist_ok=True); os.symlink(target,link)
                    print(os.path.relpath(link,R),'->',os.path.relpath(os.path.join(fix[0],fix[1]),R))
