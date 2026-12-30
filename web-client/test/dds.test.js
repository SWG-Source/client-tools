import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeDDS, decodeDDSMipmaps} from '../public/dds.js';
function dds(width, height, size, type='DXT1', mips=1) {
  const b=Buffer.alloc(128+size);
  b.write('DDS ');
  b.writeUInt32LE(124,4); b.writeUInt32LE(height,12); b.writeUInt32LE(width,16);
  b.writeUInt32LE(mips,28); b.writeUInt32LE(32,76);
  if (type.startsWith('DXT')) {
    b.writeUInt32LE(4,80); b.write(type,84);
  } else {
    const alpha=type.endsWith('A'), bgr=type.startsWith('B');
    b.writeUInt32LE(8,8); b.writeUInt32LE(type.length*width,20);
    b.writeUInt32LE(alpha?65:64,80); b.writeUInt32LE(type.length*8,88);
    b.writeUInt32LE(bgr?0xff0000:255,92); b.writeUInt32LE(0xff00,96);
    b.writeUInt32LE(bgr?255:0xff0000,100);
    if (alpha) b.writeUInt32LE(0xff000000,104);
  }
  return b;
}
test('DDS preserves unassociated alpha, channel order and view boundaries',()=>{
  for (const fmt of ['BGRA','RGBA','BGRX','RGBX','BGR','RGB']) {
    const b=dds(1,2,16,fmt);
    b.writeUInt32LE(8,20);
    b.set([4,33,156,0],128); b.set([8,54,221,71],136);
    const wrapped=Buffer.concat([Buffer.alloc(17),b,Buffer.alloc(11)]).subarray(17,17+b.length);
    const raw=decodeDDS(new DataView(wrapped.buffer,wrapped.byteOffset,wrapped.length));
    const rgb=fmt[0]==='B'?[156,33,4]:[4,33,156];
    assert.deepEqual([...raw.pixels.slice(0,3)],rgb);
    assert.equal(raw.pixels[3],fmt.endsWith('A')?0:255);
    assert.equal(raw.pixels[5],54);
    assert.equal(raw.pixels[7],fmt.endsWith('A')?71:255);
    assert.throws(()=>decodeDDS(wrapped.subarray(0,-1)),/Truncated/);
  }
});
test('DDS BC1 punch-through and BC2/3 explicit alpha do not cross block boundaries',()=>{
  const bc1=dds(5,3,16);
  bc1.fill(255,132,136); bc1.writeUInt16LE(0xf800,136);
  const pixels=decodeDDS(bc1).pixels;
  assert.equal(pixels.length,5*3*4);
  assert.equal(pixels[3],0);
  assert.deepEqual([...pixels.slice(-4)],[255,0,0,255]);
  const bc2=dds(4,4,16,'DXT3');
  for(let i=0;i<8;i++)bc2[128+i]=i*2+16*(i*2+1);
  const bc3=dds(4,4,16,'DXT5');
  for(let i=0;i<16;i++) {
    const bit=i*3, at=130+(bit>>3);
    bc3.writeUInt16LE(bc3.readUInt16LE(at)|((i%8)<<(bit%8)),at);
  }
  for(const [u,v,palette] of [[0,250,[0,250,50,100,150,200,0,255]],[210,0,[210,0,180,150,120,90,60,30]]]){
    bc3[128]=u;bc3[129]=v;
    const a=decodeDDS(bc3).pixels;
    for(let i=0;i<16;i++)assert.equal(a[i*4+3],palette[i%8]);
  }
  const c=decodeDDS(bc2).pixels;
  for(let i=0;i<16;i++)assert.equal(c[i*4+3],17*i);
});
test('DDS reads authored mips in order down to a single pixel',()=>{
  const b=dds(5,3,32,'DXT1',3);
  b.writeUInt16LE(0xf800,128); b.writeUInt16LE(0x07e0,144); b.writeUInt16LE(31,152);
  const levels=decodeDDSMipmaps(b);
  assert.deepEqual(levels.map(i=>[i.width,i.height]),[[5,3],[2,1],[1,1]]);
  assert.deepEqual(levels[0],decodeDDS(b));
  assert.deepEqual([...levels[1].pixels.slice(0,4)],[0,255,0,255]);
  assert.deepEqual([...levels[2].pixels],[0,0,255,255]);
  const u=dds(2,2,20,'BGRA',2);
  u.set([6,90,11,210],144);
  assert.deepEqual([...decodeDDSMipmaps(u)[1].pixels],[11,90,6,210]);
  assert.throws(()=>decodeDDSMipmaps(b.subarray(0,-1)),/size/);
  assert.throws(()=>decodeDDSMipmaps(dds(2,2,24,'DXT1',3)),/mip/);
});
test('DDS rejects non-2D assets, invalid layouts and truncated payloads',()=>{
  for(const [offset,value]of [[24,32],[112,0xfe00],[112,0x200000],[16,4097],[20,2],[92,1],[104,0],[80,2]]) {
    const b=dds(2,2,16,'BGRA');b.writeUInt32LE(value,offset);
    assert.throws(()=>decodeDDS(b));
  }
  assert.throws(()=>decodeDDS(dds(4096,4096,16,'DXT5')),/Truncated/);
  assert.throws(()=>decodeDDS(dds(2,2,16,'DXT7')),/Unsupported/);
});
test('DDS accepts 4096 edges with a complete payload',()=>{
  const b=dds(4096,4096,8*1024*1024);
  b.writeUInt16LE(31,b.length-8);
  const {pixels}=decodeDDS(b);
  assert.equal(pixels.length,64*1024*1024);
  assert.deepEqual([...pixels.slice(-4)],[0,0,255,255]);
});
