// Capture.inc (Claude ENGINE lane, GU-26/GU-27, 21 Dec 2026): Gl_api::screenShot for the WebGL renderer.
// Native x64 (Direct3d9.cpp Direct3d9Namespace::screenShot) copies the displayed frame and writes
// <fileName>.tga / .bmp / .jpg in the format Options > Graphics picked (Graphics::ms_screenShotFormat,
// default jpg, quality 100). Here the displayed frame is the preserved backbuffer (State.inc install keeps
// preserveDrawingBuffer, as D3DSWAPEFFECT_COPY), read through lockBack(): BGRA, top row first, the same
// byte layout as the locked A8R8G8B8 D3D surface. Files go through the CRT, so they land in the game folder
// (userfs) beside native's ./screenshots/, where the page exporter (FILES-18, FORK-HOST) picks them up.
// - tga: the same bytes as native WriteTGA::write(name, w, h, bits, true, pitch) (32-bit, descriptor 8,
//   bottom row first). Native returns true even when fopen fails (WriteTGA::write is void); kept.
// - bmp: native uses D3DXSaveSurfaceToFile(D3DXIFF_BMP); written here as an uncompressed 24-bit BI_RGB BMP.
// - jpg: baseline JFIF with libjpeg 6b's jpeg_set_defaults choices (Annex K tables scaled by
//   jpeg_set_quality, 2x2 luma / 1x1 chroma sampling, standard Huffman tables, no restart markers).
//   The DCT here is exact (double precision), so bytes can differ slightly from libjpeg's integer islow DCT.
// Errors use native's Graphics::setLastError("engine", ...) names.
// SWG_CAPTURE_STANDALONE: only the encoders (unit test, no GL, no engine headers).
#include <cstdio>
#include <cstring>
#include <cmath>
#include <vector>
#ifndef SWG_CAPTURE_STANDALONE
#include "clientGraphics/Graphics.h"
#endif
namespace Web {
namespace Capture {
#ifdef SWG_CAPTURE_STANDALONE
enum Format { tga=0, bmp=1, jpg=2 };
#else
enum Format { tga=GSSF_tga, bmp=GSSF_bmp, jpg=GSSF_jpg };
#endif
typedef std::vector<unsigned char> Bytes;
static void put16le(Bytes &b,unsigned v){b.push_back(v&255);b.push_back((v>>8)&255);}
static void put32le(Bytes &b,unsigned v){put16le(b,v&0xffff);put16le(b,v>>16);}
static void put16be(Bytes &b,unsigned v){b.push_back((v>>8)&255);b.push_back(v&255);}
static bool save(char const *name,Bytes const &b){
 FILE *f=fopen(name,"wb");if(!f)return false;
 bool ok=b.empty()||fwrite(&b[0],1,b.size(),f)==b.size();
 return fclose(f)==0&&ok;
}
// --- TGA: native WriteTGA::write(name, w, h, data, hasAlpha=true, pitch) ---------------------------------
static bool tgaBytes(Bytes &o,int w,int h,unsigned char const *bgra,int pitch){
 unsigned char hdr[18]={};hdr[2]=2;hdr[12]=w&255;hdr[13]=(w>>8)&255;hdr[14]=h&255;hdr[15]=(h>>8)&255;hdr[16]=32;hdr[17]=8;
 o.assign(hdr,hdr+18);o.reserve(18+size_t(w)*h*4);
 for(int y=h-1;y>=0;--y){unsigned char const *r=bgra+size_t(y)*pitch;o.insert(o.end(),r,r+size_t(w)*4);}
 return true;
}
// --- BMP: 24-bit BI_RGB, bottom-up, rows padded to 4 bytes -------------------------------------------
static bool bmpBytes(Bytes &o,int w,int h,unsigned char const *bgra,int pitch){
 const unsigned row=(unsigned(w)*3+3)&~3u,img=row*unsigned(h);
 o.clear();o.reserve(54+img);
 o.push_back('B');o.push_back('M');put32le(o,54+img);put32le(o,0);put32le(o,54);
 put32le(o,40);put32le(o,w);put32le(o,h);put16le(o,1);put16le(o,24);put32le(o,0);put32le(o,img);
 put32le(o,2835);put32le(o,2835);put32le(o,0);put32le(o,0);
 for(int y=h-1;y>=0;--y){
  unsigned char const *r=bgra+size_t(y)*pitch;
  for(int x=0;x<w;++x){o.push_back(r[x*4]);o.push_back(r[x*4+1]);o.push_back(r[x*4+2]);}
  for(unsigned p=unsigned(w)*3;p<row;++p)o.push_back(0);
 }
 return true;
}
// --- JPEG (baseline, libjpeg 6b defaults) ------------------------------------------------------------
static const unsigned char kZig[64]={0,1,8,16,9,2,3,10,17,24,32,25,18,11,4,5,12,19,26,33,40,48,41,34,27,20,13,6,7,14,21,28,
 35,42,49,56,57,50,43,36,29,22,15,23,30,37,44,51,58,59,52,45,38,31,39,46,53,60,61,54,47,55,62,63};
static const unsigned kLumQ[64]={16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,
 18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99};
static const unsigned kChrQ[64]={17,18,24,47,99,99,99,99,18,21,26,66,99,99,99,99,24,26,56,99,99,99,99,99,47,66,99,99,99,99,99,99,
 99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99};
static const unsigned char kDcLumBits[16]={0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0};
static const unsigned char kDcChrBits[16]={0,3,1,1,1,1,1,1,1,1,1,0,0,0,0,0};
static const unsigned char kDcVals[12]={0,1,2,3,4,5,6,7,8,9,10,11};
static const unsigned char kAcLumBits[16]={0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,0x7d};
static const unsigned char kAcLumVals[162]={0x01,0x02,0x03,0x00,0x04,0x11,0x05,0x12,0x21,0x31,0x41,0x06,0x13,0x51,0x61,0x07,
 0x22,0x71,0x14,0x32,0x81,0x91,0xa1,0x08,0x23,0x42,0xb1,0xc1,0x15,0x52,0xd1,0xf0,0x24,0x33,0x62,0x72,0x82,0x09,0x0a,0x16,
 0x17,0x18,0x19,0x1a,0x25,0x26,0x27,0x28,0x29,0x2a,0x34,0x35,0x36,0x37,0x38,0x39,0x3a,0x43,0x44,0x45,0x46,0x47,0x48,0x49,
 0x4a,0x53,0x54,0x55,0x56,0x57,0x58,0x59,0x5a,0x63,0x64,0x65,0x66,0x67,0x68,0x69,0x6a,0x73,0x74,0x75,0x76,0x77,0x78,0x79,
 0x7a,0x83,0x84,0x85,0x86,0x87,0x88,0x89,0x8a,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0xa2,0xa3,0xa4,0xa5,0xa6,0xa7,
 0xa8,0xa9,0xaa,0xb2,0xb3,0xb4,0xb5,0xb6,0xb7,0xb8,0xb9,0xba,0xc2,0xc3,0xc4,0xc5,0xc6,0xc7,0xc8,0xc9,0xca,0xd2,0xd3,0xd4,
 0xd5,0xd6,0xd7,0xd8,0xd9,0xda,0xe1,0xe2,0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xf1,0xf2,0xf3,0xf4,0xf5,0xf6,0xf7,0xf8,
 0xf9,0xfa};
static const unsigned char kAcChrBits[16]={0,2,1,2,4,4,3,4,7,5,4,4,0,1,2,0x77};
static const unsigned char kAcChrVals[162]={0x00,0x01,0x02,0x03,0x11,0x04,0x05,0x21,0x31,0x06,0x12,0x41,0x51,0x07,0x61,0x71,
 0x13,0x22,0x32,0x81,0x08,0x14,0x42,0x91,0xa1,0xb1,0xc1,0x09,0x23,0x33,0x52,0xf0,0x15,0x62,0x72,0xd1,0x0a,0x16,0x24,0x34,
 0xe1,0x25,0xf1,0x17,0x18,0x19,0x1a,0x26,0x27,0x28,0x29,0x2a,0x35,0x36,0x37,0x38,0x39,0x3a,0x43,0x44,0x45,0x46,0x47,0x48,
 0x49,0x4a,0x53,0x54,0x55,0x56,0x57,0x58,0x59,0x5a,0x63,0x64,0x65,0x66,0x67,0x68,0x69,0x6a,0x73,0x74,0x75,0x76,0x77,0x78,
 0x79,0x7a,0x82,0x83,0x84,0x85,0x86,0x87,0x88,0x89,0x8a,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0xa2,0xa3,0xa4,0xa5,
 0xa6,0xa7,0xa8,0xa9,0xaa,0xb2,0xb3,0xb4,0xb5,0xb6,0xb7,0xb8,0xb9,0xba,0xc2,0xc3,0xc4,0xc5,0xc6,0xc7,0xc8,0xc9,0xca,0xd2,
 0xd3,0xd4,0xd5,0xd6,0xd7,0xd8,0xd9,0xda,0xe2,0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xf2,0xf3,0xf4,0xf5,0xf6,0xf7,0xf8,
 0xf9,0xfa};
struct Huff { unsigned short code[256]; unsigned char size[256]; };
static void buildHuff(Huff &h,unsigned char const *bits,unsigned char const *vals){
 memset(&h,0,sizeof(h));unsigned code=0;int k=0;
 for(int len=1;len<=16;++len){for(int i=0;i<bits[len-1];++i){h.code[vals[k]]=code++;h.size[vals[k]]=len;++k;}code<<=1;}
}
struct BitWriter {
 Bytes &o; unsigned acc=0; int n=0;
 explicit BitWriter(Bytes &b):o(b){}
 void put(unsigned v,int bits){
  for(int i=bits-1;i>=0;--i){acc=(acc<<1)|((v>>i)&1);if(++n==8){o.push_back(acc&255);if((acc&255)==0xff)o.push_back(0);acc=0;n=0;}}
 }
 void flush(){if(n)put(0x7f,8-n);}
};
// jpeg_quality_scaling + jpeg_add_quant_table(force_baseline=TRUE)
static void quantTable(unsigned q[64],unsigned const *base,int quality){
 if(quality<=0)quality=1;if(quality>100)quality=100;
 const long scale=quality<50?5000/quality:200-quality*2;
 for(int i=0;i<64;++i){long t=(long(base[i])*scale+50)/100;if(t<=0)t=1;if(t>255)t=255;q[i]=unsigned(t);}
}
static int category(int v){if(v<0)v=-v;int n=0;while(v){++n;v>>=1;}return n;}
static void codeBlock(BitWriter &bw,float const in[64],unsigned const q[64],int &prevDc,Huff const &dc,Huff const &ac){
 static double cosTab[8][8];static bool init=false;
 if(!init){for(int x=0;x<8;++x)for(int u=0;u<8;++u)cosTab[x][u]=std::cos((2*x+1)*u*3.14159265358979323846/16);init=true;}
 double tmp[64];int coef[64];
 for(int y=0;y<8;++y)for(int u=0;u<8;++u){double s=0;for(int x=0;x<8;++x)s+=in[y*8+x]*cosTab[x][u];tmp[y*8+u]=s;}
 for(int v=0;v<8;++v)for(int u=0;u<8;++u){
  double s=0;for(int y=0;y<8;++y)s+=tmp[y*8+u]*cosTab[y][v];
  s*=0.25*(u?1:std::sqrt(0.5))*(v?1:std::sqrt(0.5));
  double d=s/q[v*8+u];coef[v*8+u]=int(d<0?-std::floor(-d+0.5):std::floor(d+0.5));
 }
 const int diff=coef[0]-prevDc;prevDc=coef[0];
 int nb=category(diff);bw.put(dc.code[nb],dc.size[nb]);
 if(nb)bw.put(unsigned(diff<0?diff-1:diff)&((1u<<nb)-1),nb);
 int run=0;
 for(int k=1;k<64;++k){
  const int c=coef[kZig[k]];
  if(!c){++run;continue;}
  while(run>15){bw.put(ac.code[0xf0],ac.size[0xf0]);run-=16;}
  nb=category(c);const int sym=(run<<4)|nb;
  bw.put(ac.code[sym],ac.size[sym]);bw.put(unsigned(c<0?c-1:c)&((1u<<nb)-1),nb);run=0;
 }
 if(run)bw.put(ac.code[0],ac.size[0]);
}
static void dqt(Bytes &o,int id,unsigned const q[64]){
 o.push_back(0xff);o.push_back(0xdb);put16be(o,67);o.push_back(id);for(int k=0;k<64;++k)o.push_back(q[kZig[k]]);
}
static void dht(Bytes &o,int cls,int id,unsigned char const *bits,unsigned char const *vals){
 int n=0;for(int i=0;i<16;++i)n+=bits[i];
 o.push_back(0xff);o.push_back(0xc4);put16be(o,19+n);o.push_back((cls<<4)|id);
 o.insert(o.end(),bits,bits+16);o.insert(o.end(),vals,vals+n);
}
static bool jpgBytes(Bytes &o,int w,int h,unsigned char const *bgra,int pitch,int quality){
 // native: jpeg_set_defaults (quality 75); jpeg_set_quality(clamp(0,quality,100)) only when quality > 0
 if(quality<=0)quality=75;
 unsigned ql[64],qc[64];quantTable(ql,kLumQ,quality);quantTable(qc,kChrQ,quality);
 o.clear();
 static const unsigned char head[]={0xff,0xd8,0xff,0xe0,0,16,'J','F','I','F',0,1,1,0,0,1,0,1,0,0};
 o.insert(o.end(),head,head+sizeof(head));
 dqt(o,0,ql);dqt(o,1,qc);
 o.push_back(0xff);o.push_back(0xc0);put16be(o,17);o.push_back(8);put16be(o,h);put16be(o,w);o.push_back(3);
 o.push_back(1);o.push_back(0x22);o.push_back(0);o.push_back(2);o.push_back(0x11);o.push_back(1);o.push_back(3);o.push_back(0x11);o.push_back(1);
 dht(o,0,0,kDcLumBits,kDcVals);dht(o,1,0,kAcLumBits,kAcLumVals);dht(o,0,1,kDcChrBits,kDcVals);dht(o,1,1,kAcChrBits,kAcChrVals);
 static const unsigned char sos[]={0xff,0xda,0,12,3,1,0x00,2,0x11,3,0x11,0,63,0};
 o.insert(o.end(),sos,sos+sizeof(sos));
 Huff dcL,acL,dcC,acC;buildHuff(dcL,kDcLumBits,kDcVals);buildHuff(acL,kAcLumBits,kAcLumVals);
 buildHuff(dcC,kDcChrBits,kDcVals);buildHuff(acC,kAcChrBits,kAcChrVals);
 BitWriter bw(o);int pY=0,pCb=0,pCr=0;
 // libjpeg rgb_ycc_convert fixed point (SCALEBITS 16)
 auto fix=[](double v){return long(v*65536.0+0.5);};
 const long yr=fix(0.299),yg=fix(0.587),yb=fix(0.114),cbr=fix(0.16874),cbg=fix(0.33126),half=fix(0.5),crg=fix(0.41869),crb=fix(0.08131);
 const long off=128L<<16,oneHalf=1L<<15;
 const int mw=(w+15)&~15,mh=(h+15)&~15;
 std::vector<unsigned char> Y(size_t(mw)*16),Cb(size_t(mw)*16),Cr(size_t(mw)*16);
 for(int my=0;my<mh;my+=16){
  for(int r=0;r<16;++r){
   const int sy=my+r<h?my+r:h-1;unsigned char const *row=bgra+size_t(sy)*pitch;
   for(int x=0;x<mw;++x){
    const int sx=x<w?x:w-1;const long b=row[sx*4],g=row[sx*4+1],rr=row[sx*4+2];
    const size_t i=size_t(r)*mw+x;
    Y[i]=(unsigned char)((yr*rr+yg*g+yb*b+oneHalf)>>16);
    Cb[i]=(unsigned char)((-cbr*rr-cbg*g+half*b+off+oneHalf-1)>>16);
    Cr[i]=(unsigned char)((half*rr-crg*g-crb*b+off+oneHalf-1)>>16);
   }
  }
  for(int mx=0;mx<mw;mx+=16){
   float blk[64];
   for(int by=0;by<2;++by)for(int bx=0;bx<2;++bx){
    for(int y=0;y<8;++y)for(int x=0;x<8;++x)blk[y*8+x]=float(Y[size_t(by*8+y)*mw+mx+bx*8+x])-128.f;
    codeBlock(bw,blk,ql,pY,dcL,acL);
   }
   // libjpeg h2v2_downsample: (sum of 4 + bias) >> 2, bias alternating 1,2 along the row
   for(int c=0;c<2;++c){
    std::vector<unsigned char> const &P=c?Cr:Cb;
    for(int y=0;y<8;++y){int bias=1;for(int x=0;x<8;++x){
     const size_t a=size_t(2*y)*mw+mx+2*x,b2=a+mw;
     blk[y*8+x]=float((P[a]+P[a+1]+P[b2]+P[b2+1]+bias)>>2)-128.f;bias^=3;}}
    codeBlock(bw,blk,qc,c?pCr:pCb,dcC,acC);
   }
  }
 }
 bw.flush();o.push_back(0xff);o.push_back(0xd9);
 return true;
}
// Encode one BGRA (top row first) image to <fileName>.<ext>. *error gets native's setLastError text.
static bool writeImage(int format,int quality,char const *fileName,unsigned char const *bgra,int w,int h,int pitch,char const **error){
 *error=nullptr;
 if(!fileName||!bgra||w<=0||h<=0||pitch<w*4){*error="screenshot_failed_unknown";return false;}
 char path[1024];Bytes b;
 switch(format){
 case tga:
  snprintf(path,sizeof(path),"%s.tga",fileName);tgaBytes(b,w,h,bgra,pitch);
  save(path,b);return true; // native WriteTGA::write is void: screenShot returns true even if fopen failed
 case bmp:
  snprintf(path,sizeof(path),"%s.bmp",fileName);bmpBytes(b,w,h,bgra,pitch);
  if(!save(path,b)){*error="screenshot_failed_write_problem";return false;}
  return true;
 case jpg:
  snprintf(path,sizeof(path),"%s.jpg",fileName);jpgBytes(b,w,h,bgra,pitch,quality);
  if(!save(path,b)){*error="screenshot_failed_write_problem";return false;}
  return true;
 default:
  *error="screenshot_failed_unknown_format";return false;
 }
}
#ifndef SWG_CAPTURE_STANDALONE
// Gl_api::screenShot: read the displayed frame (preserved backbuffer) and write it like native.
static bool screenShot(GlScreenShotFormat format,int quality,char const *fileName){
 Gl_pixelRect r;
 if(!lockBack(r,nullptr)){Graphics::setLastError("engine","screenshot_failed_unknown");return false;}
 char const *error=nullptr;
 const bool ok=writeImage(int(format),quality,fileName,static_cast<unsigned char const*>(r.pixels),g.width,g.height,int(r.pitch),&error);
 unlockBack();
 if(!ok)Graphics::setLastError("engine",error?error:"screenshot_failed_unknown");
 return ok;
}
#endif
}
}
