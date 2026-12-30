# Extract real skinning inputs from the SWG archive data (serverdata extraction of the client TREs):
# mesh <mgn> (SKMG 0004: POSN, TWHD, TWDT, NORM, DOT3, XFNM) and its skeleton (SLOD/SKTM 0002 LOD0:
# NAME, PRNT, RPRE, RPST, BPTR, BPRO). Writes skin.bin for skin_parity_test.cpp.
# Per vertex: hard skinning uses the first transform of the vertex (as SoftwareBlendSkeletalShaderPrimitive's
# "Hard" path does). Per joint: a rigid model-space transform chained through PRNT from BPTR and
# RPRE*BPRO*RPST (real skeleton numbers; the exact engine pose composition is not needed to compare two
# implementations of the same matrix-vector product).
import struct, sys
def chunks(b, o, end):
    while o < end:
        tag = b[o:o+4].decode('latin1'); n = struct.unpack('>I', b[o+4:o+8])[0]
        if tag == 'FORM': yield ('FORM', b[o+8:o+12].decode('latin1'), o+12, o+8+n)
        else: yield (tag, None, o+8, o+8+n)
        o += 8 + n
def sub(b, o, end, path):
    for t, f, s, e in chunks(b, o, end):
        if t == 'FORM' and f == path[0]:
            return (s, e) if len(path) == 1 else sub(b, s, e, path[1:])
        if t == path[0] and len(path) == 1: return (s, e)
    raise KeyError(path)
def data(b, rng, tag):
    for t, f, s, e in chunks(b, *rng):
        if t == tag: return b[s:e]
    raise KeyError(tag)
mgn, skt, out = sys.argv[1:4]
m = open(mgn, 'rb').read(); r = sub(m, 0, len(m), ['SKMG', '0004'])
names = [n.decode() for n in data(m, r, 'XFNM').split(b'\0')[:-1]]
posn = data(m, r, 'POSN'); twhd = data(m, r, 'TWHD'); twdt = data(m, r, 'TWDT'); norm = data(m, r, 'NORM'); dot3 = data(m, r, 'DOT3')
np = len(posn)//12; P = [struct.unpack_from('<3f', posn, 12*i) for i in range(np)]
counts = struct.unpack('<%di' % np, twhd); W = [struct.unpack_from('<if', twdt, 8*i) for i in range(len(twdt)//8)]
N = [struct.unpack_from('<3f', norm, 12*i) for i in range(len(norm)//12)]
nd = struct.unpack_from('<i', dot3, 0)[0]; D = [struct.unpack_from('<4f', dot3, 4+16*i) for i in range(nd)]
first = []; k = 0
for c in counts: first.append(W[k]); k += c
s = open(skt, 'rb').read()
try: r = sub(s, 0, len(s), ['SLOD', '0000', 'SKTM', '0002'])
except KeyError: r = sub(s, 0, len(s), ['SKTM', '0002'])
jn = [n.decode() for n in data(s, r, 'NAME').split(b'\0')[:-1]]; J = len(jn)
prnt = struct.unpack('<%di' % J, data(s, r, 'PRNT'))
q = lambda tag: [struct.unpack_from('<4f', data(s, r, tag), 16*i) for i in range(J)]  # w x y z
rpre, rpst, bpro = q('RPRE'), q('RPST'), q('BPRO'); bptr = [struct.unpack_from('<3f', data(s, r, 'BPTR'), 12*i) for i in range(J)]
def qm(a, b):
    aw, ax, ay, az = a; bw, bx, by, bz = b
    return (aw*bw-ax*bx-ay*by-az*bz, aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw)
def rot(qq):
    w, x, y, z = qq; n = (w*w+x*x+y*y+z*z) ** 0.5; w, x, y, z = w/n, x/n, y/n, z/n
    return [[1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)], [2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)], [2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)]]
model = [None]*J
for j in range(J):
    R = rot(qm(qm(rpre[j], bpro[j]), rpst[j])); t = bptr[j]
    if prnt[j] >= 0:
        PR, Pt = model[prnt[j]]
        R = [[sum(PR[a][c]*R[c][b] for c in range(3)) for b in range(3)] for a in range(3)]
        t = [sum(PR[a][c]*t[c] for c in range(3)) + Pt[a] for a in range(3)]
    model[j] = (R, t)
mesh2joint = [[x.lower() for x in jn].index(n.lower()) for n in names]  # joint names are case-insensitive (CrcLowerString)
with open(out, 'wb') as f:
    f.write(struct.pack('<ii', J, np))
    for R, t in model:  # PoseModelTransform layout: matrix[col][row], row 3 = translation, column 3 = 0,0,0,1
        f.write(struct.pack('<16f', R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, t[0], t[1], t[2], 1))
    for i in range(np):
        idx, w = first[i]; d = D[i % nd]
        f.write(struct.pack('<if3f3f4f', mesh2joint[idx], w, *P[i], *N[i % len(N)], *d))
print('joints', J, 'vertices', np, 'dot3', nd, 'mesh transforms', len(names))
