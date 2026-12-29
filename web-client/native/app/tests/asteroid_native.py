# Runs native x64 AsteroidGenerationManager::generateAsteroidDataCube (0x140d3f970) / Spline (0x140d3fca0) under unicorn.
import os
import struct,pefile,sys
from unicorn import *; from unicorn.x86_const import *
EXE=os.environ['SWG_REFERENCE_EXE']  # x64 reference executable matching the addresses below
pe=pefile.PE(EXE,fast_load=True); base=pe.OPTIONAL_HEADER.ImageBase
mu=Uc(UC_ARCH_X86,UC_MODE_64); img=pe.get_memory_mapped_image(); mu.mem_map(base,(max(len(img),pe.OPTIONAL_HEADER.SizeOfImage)+0xffff)&~0xffff); mu.mem_write(base,img)
S=0x7000000; mu.mem_map(S,0x100000); A=0x6000000; mu.mem_map(A,0x10000); RET=A+0xf000
RNG=0x142317bd0
f=lambda *v: struct.pack('<%df'%len(v),*v)
mu.mem_write(0x142226ed0,f(6.283185307179586))                       # PI_TIMES_2, dynamically initialised
def xmm(r,v): mu.reg_write(r,int.from_bytes(f(v),'little'))
def ret(m):
    sp=m.reg_read(UC_X86_REG_RSP); m.reg_write(UC_X86_REG_RIP,struct.unpack('<Q',m.mem_read(sp,8))[0]); m.reg_write(UC_X86_REG_RSP,sp+8)
P=[(0.,0.,0.),(9000.,1000.,-4000.)]
def hook(m,a,s,u):
    if a in(0x140df1830,0x140479f40): ret(m)                           # frees of the by-value vector
    elif a==0x140de6750:                                               # WaveForm3D::getValue: straight line; positions are not compared for splines
        t=struct.unpack('<f',m.reg_read(UC_X86_REG_XMM1).to_bytes(16,'little')[:4])[0]
        m.mem_write(m.reg_read(UC_X86_REG_R8),f(*[p+(q-p)*t for p,q in zip(*P)])); ret(m)
mu.hook_add(UC_HOOK_CODE,hook,begin=0x140479f40,end=0x140df1830)
CR=[(0x11111111,.25),(0x22222222,.25),(0x33333333,.5)]
def one(kind):
    c=A+0x100; mu.mem_write(c,f(100.,-200.,300.)); arr=A+0x400; mu.mem_write(arr,b''.join(struct.pack('<If',*x) for x in CR)); v=A+0x200
    mu.mem_write(v,struct.pack('<4Q',0,0,0,0)); 
    b=VOFF; mu.mem_write(v+b,struct.pack('<3Q',arr,arr+24,arr+24))
    sp=S+0x80000-8; mu.mem_write(sp,struct.pack('<Q',RET)); mu.reg_write(UC_X86_REG_RSP,sp); mu.reg_write(UC_X86_REG_RCX,A)
    if kind=='cube':
        mu.reg_write(UC_X86_REG_RDX,c); xmm(UC_X86_REG_XMM2,40000.); xmm(UC_X86_REG_XMM3,.5)
        for i,x in enumerate((f(4.)+b'\0'*4,f(-.3)+b'\0'*4,f(.7)+b'\0'*4,struct.pack('<Q',v))): mu.mem_write(sp+0x28+8*i,x)
        fn=0x140d3f970
    else:
        mu.reg_write(UC_X86_REG_RDX,A+0x800); xmm(UC_X86_REG_XMM2,40000.); xmm(UC_X86_REG_XMM3,-1. if kind=='spline' else 30000.); mu.mem_write(A+0x300,f(5.,90000.,7.))
        for i,x in enumerate((struct.pack('<Q',A+0x300),f(.5)+b'\0'*4,f(4.)+b'\0'*4,f(-.3)+b'\0'*4,f(.7)+b'\0'*4,struct.pack('<Q',v))): mu.mem_write(sp+0x28+8*i,x)
        fn=0x140d3fca0
    mu.emu_start(fn,RET,count=200000); return struct.unpack('<11I',mu.mem_read(A,44))
VOFF=0
if __name__=='__main__':
    for kind in('cube','spline','ribbon'):
        for seed in(1,2,77,12345,987654321):
            mu.mem_write(RNG,struct.pack('<ii',-seed,0)+b'\0'*1288)
            for i in range(12): print(kind,seed,i,*['%08x'%x for x in one(kind)])
