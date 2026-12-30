// Decode straight RGBA bytes. Semantic interpretation (sRGB color vs linear
// masks, normal vectors and alpha coverage) belongs to the material binding.
function header(bytes,cube=false) {
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) throw Error('Invalid DDS');
  let data;
  try {
    data = ArrayBuffer.isView(bytes)
      ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new DataView(bytes);
  } catch { throw Error('Invalid DDS'); }
  const u32 = offset => data.getUint32(offset, true);
  if (data.byteLength < 128 || u32(0) !== 0x20534444) throw Error('Invalid DDS');
  const width = u32(16), height = u32(12);
  if (!width || !height || width > 4096 || height > 4096) throw Error('Invalid texture size');
  if (cube) {
    // Restrict this path to small, complete, square DXT environments. Six
    // 512px chains expand to 8 MiB, independent of the 2D texture limit.
    if (u32(4)!==124 || u32(76)!==32 || u32(80)!==4 || u32(24)>1 ||
        u32(112)!==0xfe00 || width!==height || width>512 || (width & (width-1)) ||
        u32(28)!==Math.log2(width)+1) throw Error('Invalid DDS cubemap');
  } else if (u32(24) > 1 || (u32(112) & 0x20fe00)) throw Error('Expected a 2D texture');
  const format = String.fromCharCode(...new Uint8Array(data.buffer, data.byteOffset + 84, 4));
  const flags = u32(80), mipCount = u32(28) || 1;
  // Retain the original minimal DXT headers in the web client fixtures.
  if (['DXT1','DXT3','DXT5'].includes(format) && (!flags || (flags & 4))) {
    return {data, width, height, mipCount, format, block: format === 'DXT1' ? 8 : 16};
  }
  const bpp = u32(88) / 8;
  const bgr = u32(92) === 0xff0000 && u32(100) === 0xff;
  const rgb = u32(92) === 0xff && u32(100) === 0xff0000;
  const alpha = !!(flags & 1);
  if (u32(4) !== 124 || u32(76) !== 32 || (flags !== 0x40 && flags !== 0x41) ||
      (!bgr && !rgb) || u32(96) !== 0xff00 || (bpp !== 3 && bpp !== 4) ||
      (alpha ? bpp !== 4 || u32(104) !== 0xff000000 : u32(104) !== 0))
    throw Error('Unsupported texture');
  const pitch = u32(8) & 8 ? u32(20) : bpp * width;
  if (pitch < bpp * width) throw Error('Invalid DDS pitch');
  return {data, width, height, mipCount, bpp, pitch, bgr, alpha};
}

// The normal path only allocates the top level. Callers that opt in to the
// file's authored mip chain get the same record type for every level.
export function decodeDDS(bytes) {
  const info = header(bytes);
  return decodeLevel(info, info.width, info.height, 128, info.pitch);
}

export function decodeDDSMipmaps(bytes,firstMip=0) {
  const info = header(bytes);
  let {width, height, mipCount, pitch, bpp} = info;
  if (mipCount > 1 + Math.floor(Math.log2(Math.max(width, height)))) throw Error('Invalid mip count');
  const levels = [];
  let offset = 128;
  for (let i = 0; i < mipCount; i++) {
    levels.push([width, height, offset, pitch]);
    offset += levelSize(info, width, height, pitch);
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
    // Legacy DDS stores only the top pitch. Tight lower rows are the
    // observed Source convention. Reject ambiguous padded chains below.
    if (bpp) pitch = bpp * width;
  }
  if (offset !== info.data.byteLength) throw Error('Unexpected DDS mip chain size');
  if(!Number.isInteger(firstMip) || firstMip<0 || firstMip>=levels.length)throw Error('Invalid starting mip');
  return levels.slice(firstMip).map(args => decodeLevel(info, ...args));
}

// DDS stores all levels of +X, -X, +Y, -Y, +Z, -Z consecutively.
// Validate the entire layout before allocating any decoded face.
export function decodeDDSCube(bytes) {
  const info=header(bytes,true);
  if(!info.block)throw Error('Unsupported DDS cubemap');
  const layout=[];
  let stride=0;
  for(let size=info.width;size>=1;size>>=1){
    layout.push({size,offset:stride});
    stride+=levelSize(info,size,size);
  }
  if(128+6*stride!==info.data.byteLength)throw Error('Unexpected DDS cubemap size');
  return Array.from({length:6},(_,face)=>layout.map(({size,offset})=>
    decodeLevel(info,size,size,128+face*stride+offset)));
}

function levelSize(info, width, height, pitch) {
  return info.block ? Math.ceil(width/4) * Math.ceil(height/4) * info.block : height * pitch;
}

function decodeLevel(info, width, height, start, pitch) {
  const {data, format, block, bpp, bgr} = info;
  if (start + levelSize(info, width, height, pitch) > data.byteLength) throw Error('Truncated DDS');
  const pixels = new Uint8Array(width * height * 4);
  if (bpp) {
    const src = new Uint8Array(data.buffer, data.byteOffset + start, height * pitch);
    for (let y = 0, dst = 0; y < height; y++) {
      for (let x = 0, at = y * pitch; x < width; x++, at += bpp, dst += 4) {
        pixels[dst] = src[at + (bgr ? 2 : 0)];
        pixels[dst+1] = src[at+1];
        pixels[dst+2] = src[at + (bgr ? 0 : 2)];
        pixels[dst+3] = info.alpha ? src[at+3] : 255;
      }
    }
    return {pixels, width, height};
  }
  const palette = new Uint8Array(16);
  const alpha = new Uint8Array(8);
  for (let y=0, offset=start; y<height; y+=4) {
    for (let x=0; x<width; x+=4, offset+=block) {
      const colors = offset + block - 8;
      const a = data.getUint16(colors,true), b = data.getUint16(colors+2,true);
      for (let k=0; k<2; k++) {
        const rgb = k ? b : a;
        palette[4*k] = Math.round((rgb >> 11)*255/31);
        palette[4*k+1] = Math.round(((rgb >> 5)&63)*255/63);
        palette[4*k+2] = Math.round((rgb&31)*255/31);
      }
      const transparent = block === 8 && a<=b;
      for (let k=0;k<3;k++) {
        const u=palette[k], v=palette[k+4];
        palette[k+8] = transparent ? Math.round((u+v)/2) : Math.round((2*u+v)/3);
        palette[k+12] = transparent ? 0 : Math.round((u+2*v)/3);
      }
      if (format === 'DXT5') {
        const u = alpha[0] = data.getUint8(offset);
        const v = alpha[1] = data.getUint8(offset+1);
        const n = u>v ? 7 : 5;
        for (let i=1; i<n; i++) alpha[i+1] = Math.round(((n-i)*u+i*v)/n);
        if (u<=v) { alpha[6]=0; alpha[7]=255; }
      }
      let indices = data.getUint32(colors+4,true);
      for (let j=0; j<16; j++,indices>>>=2) {
        const px=x+(j&3), py=y+(j>>2);
        if (px>=width || py>=height) continue;
        const k=(indices&3)*4, dst=4*(py*width+px);
        pixels[dst]=palette[k]; pixels[dst+1]=palette[k+1]; pixels[dst+2]=palette[k+2];
        let opacity = transparent && k===12 ? 0 : 255;
        if (format==='DXT3') opacity = ((data.getUint8(offset+(j>>1))>>((j&1)*4))&15)*17;
        if (format==='DXT5') opacity = alpha[(data.getUint16(offset+2+((j*3)>>3),true)>>((j*3)&7))&7];
        pixels[dst+3] = opacity;
      }
    }
  }
  return { pixels, width, height };
}
