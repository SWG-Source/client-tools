#!/usr/bin/env python3
# capture_check.py WORKDIR: judges the files capture_main wrote.
# Oracles: native x64 WriteTga.cpp output (byte-identical TGA); the source pixels (lossless BMP);
# host libjpeg (cjpeg, same jpeg_set_quality tables, 4:2:0) for the JPEG quant tables and quality.
import sys, os, subprocess, math, io
from PIL import Image
D = sys.argv[1]; os.chdir(D)
res = []
def check(name, ok, info=''):
    res.append(ok); print(('ok   ' if ok else 'FAIL ') + name + (': ' + info if info else ''))
log = open('run.out').read()
def logline(prefix):
    for l in log.splitlines():
        if l.startswith(prefix): return l
    return ''
def markers(b):
    i, out = 2, []
    while i < len(b) and b[i] == 0xff:
        m = b[i + 1]; n = (b[i + 2] << 8) | b[i + 3]; out.append((m, b[i + 4:i + 2 + n])); i += 2 + n
        if m == 0xda: break
    return out
def dqts(b): return [p for m, p in markers(b) if m == 0xdb]
def psnr(a, b):
    a = a.tobytes(); b = b.tobytes(); se = sum((x - y) ** 2 for x, y in zip(a, b)) / len(a)
    return 99.0 if se == 0 else 10 * math.log10(255 * 255 / se)
for k, (w, h) in enumerate([(173, 97), (640, 360)]):
    raw = open('img%d.raw' % k, 'rb').read()
    src = Image.frombytes('RGBA', (w, h), raw, 'raw', 'BGRA').convert('RGB')
    check('write calls k%d' % k, all(logline(p + ' ').split()[len(p.split())] == '1' for p in ['write tga%d' % k, 'write bmp%d' % k] + ['write jpg%d q%d' % (k, q) for q in (100, 50, 0)]))
    t = open('screenshots/screenShot%04d.tga' % (k * 10), 'rb').read(); n = open('native%d.tga' % k, 'rb').read()
    check('tga k%d byte-identical to native WriteTGA' % k, t == n, '%d bytes' % len(t))
    bm = Image.open('screenshots/screenShot%04d.bmp' % (k * 10 + 1)); bm.load()
    check('bmp k%d decodes to the exact pixels' % k, bm.size == (w, h) and bm.convert('RGB').tobytes() == src.tobytes(), '%s %s' % (bm.format, bm.mode))
    src.save('src%d.ppm' % k)
    for q in (100, 50, 0):
        f = 'screenshots/q%d_%d.jpg' % (q, k); b = open(f, 'rb').read()
        qq = 75 if q == 0 else q
        ref = subprocess.run(['cjpeg', '-quality', str(qq), '-sample', '2x2,1x1,1x1', '-dct', 'int', 'src%d.ppm' % k], capture_output=True).stdout
        dj = subprocess.run(['djpeg', '-ppm', f], capture_output=True)
        im = Image.open(io.BytesIO(b)); im.load(); rim = Image.open(io.BytesIO(ref)); rim.load()
        mk = [m for m, _ in markers(b)]
        check('jpg k%d q%d valid baseline JFIF (djpeg rc 0, SOF0, APP0 JFIF)' % (k, q), dj.returncode == 0 and b[:2] == b'\xff\xd8' and b[-2:] == b'\xff\xd9' and 0xc0 in mk and b[6:11] == b'JFIF\0' and im.size == (w, h))
        check('jpg k%d q%d quant tables equal libjpeg jpeg_set_quality(%d)' % (k, q, qq), dqts(b) == dqts(ref))
        sof = [p for m, p in markers(b) if m == 0xc0][0]
        check('jpg k%d q%d sampling 2x2/1x1/1x1 (jpeg_set_defaults)' % (k, q), sof[6:15] == bytes([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]))
        p_ours, p_ref = psnr(im.convert('RGB'), src), psnr(rim.convert('RGB'), src)
        check('jpg k%d q%d fidelity within 0.5 dB of libjpeg (ours %.2f, libjpeg %.2f dB)' % (k, q, p_ours, p_ref), p_ours >= p_ref - 0.5)
check('unknown format -> false, screenshot_failed_unknown_format', logline('unknown') == 'unknown 0 screenshot_failed_unknown_format')
check('bmp unwritable -> false, screenshot_failed_write_problem', logline('missingdir-bmp') == 'missingdir-bmp 0 screenshot_failed_write_problem')
check('jpg unwritable -> false, screenshot_failed_write_problem', logline('missingdir-jpg') == 'missingdir-jpg 0 screenshot_failed_write_problem')
check('tga unwritable -> true (native WriteTGA::write is void)', logline('missingdir-tga') == 'missingdir-tga 1 -')
print('capture_runtime: %d checks, %d failures' % (len(res), res.count(False)))
sys.exit(1 if False in res else 0)
