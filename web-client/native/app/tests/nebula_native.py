# Runs the native x64 statement of ClientNebula::populate that rotates a world-oriented quad (0x1408555b0-0x1408555e6)
# under unicorn, with the CRT's cosf/sinf/sqrtf taken from Python (rounded to float).
import os
import struct,pefile,math
from unicorn import *; from unicorn.x86_const import *
EXE=os.environ['SWG_REFERENCE_EXE']  # x64 reference executable matching the addresses below
pe=pefile.PE(EXE,fast_load=True); base=pe.OPTIONAL_HEADER.ImageBase; img=pe.get_memory_mapped_image()
mu=Uc(UC_ARCH_X86,UC_MODE_64); mu.mem_map(base,(max(len(img),pe.OPTIONAL_HEADER.SizeOfImage)+0xffff)&~0xffff); mu.mem_write(base,img)
S=0x7000000; mu.mem_map(S,0x100000); G=0x6000000; mu.mem_map(G,0x10000); f=lambda v: struct.pack('<f',v)
mu.mem_write(0x142325fc8,struct.pack('<Q',G)); mu.mem_write(0x1422207e8,f(2*math.pi)); mu.mem_write(0x142227de0,f(2*math.pi))
FN={0x1412d2fa0:math.cos,0x1412d3700:math.sin,0x1412d19d8:math.sqrt}
get=lambda r: struct.unpack('<f',mu.reg_read(r).to_bytes(16,'little')[:4])[0]
def setx(r,v): mu.reg_write(r,int.from_bytes(f(v),'little'))
def hook(m,a,s,u):
    if a in FN:
        setx(UC_X86_REG_XMM0,FN[a](get(UC_X86_REG_XMM0))); sp=m.reg_read(UC_X86_REG_RSP)
        m.reg_write(UC_X86_REG_RIP,struct.unpack('<Q',m.mem_read(sp,8))[0]); m.reg_write(UC_X86_REG_RSP,sp+8)
mu.hook_add(UC_HOOK_CODE,hook,begin=0x1412d0000,end=0x1412d4000)
for seed in(1,2,3,77,12345,987654321):
    mu.mem_write(G,struct.pack('<ii',-seed,0)+b'\0'*1288)
    for i in range(10):
        sp=S+0x40000; mu.reg_write(UC_X86_REG_RSP,sp); mu.reg_write(UC_X86_REG_RBP,sp+0x100); setx(UC_X86_REG_XMM0,0.0)
        mu.emu_start(0x1408555a8,0x1408555e6,count=200000)
        print(seed,i,*['%.9g'%x for x in struct.unpack('<2f',mu.mem_read(sp+0x78,8))+struct.unpack('<f',mu.mem_read(sp+0x80,4))])
