# Runs native x64 calculateHashQuick (+ tolower) and calculateHashWithLower from SwgClient_r.exe under unicorn.
import os
import sys,re,glob,struct,hashlib,pefile
from unicorn import *; from unicorn.x86_const import *
M=os.path.expandvars('${SWG_PORT_ROOT}'); U=M+'/logs/perf-fanout/ub'
EXE=os.environ['SWG_REFERENCE_EXE']  # x64 reference executable matching the addresses below
pe=pefile.PE(EXE,fast_load=True); base=pe.OPTIONAL_HEADER.ImageBase
mu=Uc(UC_ARCH_X86,UC_MODE_64); img=pe.get_memory_mapped_image(); sz=(max(len(img),pe.OPTIONAL_HEADER.SizeOfImage)+0xffff)&~0xffff
mu.mem_map(base,sz); mu.mem_write(base,img)
S=0x7000000; mu.mem_map(S,0x100000); A=0x6000000; mu.mem_map(A,0x10000)
RET=A+0xf000
def call(fn,b):
    mu.mem_write(A,b+b'\0'); sp=S+0x80000-8; mu.mem_write(sp,struct.pack('<Q',RET))
    mu.reg_write(UC_X86_REG_RSP,sp); mu.reg_write(UC_X86_REG_RCX,A); mu.emu_start(fn,RET,count=2000000); return mu.reg_read(UC_X86_REG_RAX)
names=set()
for f in glob.glob(U+'/ui-data/merged/ui/**/*',recursive=True):
    if not f.endswith(('.ui','.inc')): continue
    s=open(f,'rb').read()
    for m in re.finditer(rb"([^\s<>='\"]+)\s*=\s*(['\"])(.*?)\2",s,re.S):
        names.add(m[1])
        v=m[3]
        if v and len(v)<100 and b'\n' not in v and (v[:1]==b'/' or m[1].lower()==b'name'): names.add(v)
    for m in re.finditer(rb"<([A-Za-z]\w*)",s): names.add(m[1])
for p in ['OnShow','OnHide','OnPress','OnEnable','OnDisable','OnSet','a','ab','abc','abcd','abcde','abcdefgh','abcdefghi','ABCDEFGHIJ']: names.add(p.encode())
names=sorted(names)
with open(U+'/part1/native_hash.tsv','w') as o:
    for n in names:
        assert b'\t' not in n
        o.write('%016x\t%016x\t%s\n'%(call(0x14120e0c0,n),call(0x14120e130,n),n.hex()))
print(len(names),'names', 'exe',hashlib.sha256(open(EXE,'rb').read()).hexdigest()[:16], 'zero',sum(call(0x14120e0c0,n)==0 for n in names), 'nonascii',sum(any(c>127 for c in n) for n in names))
