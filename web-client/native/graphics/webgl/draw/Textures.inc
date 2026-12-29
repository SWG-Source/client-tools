namespace Web {
// Memory reused for texture locks (0) and pixel conversion (1). Game thread only. A second lock at the same time gets
// its own memory. At most KEEP bytes per kind stay allocated; anything larger is given back, as before.
struct Scratch {
 static size_t const KEEP=24*1024*1024;
 static Bytes&spare(int kind){static Bytes b[2];return b[kind];}
 static void take(int kind,Bytes&out,size_t size){
  if(uploadReuse()&&out.capacity()<size&&spare(kind).capacity()>=size)out.swap(spare(kind));
  if(out.size()<size)out.resize(size);
 }
 static void give(int kind,Bytes&in){
  if(uploadReuse()&&in.capacity()<=KEEP&&in.capacity()>spare(kind).capacity())in.swap(spare(kind));
  Bytes().swap(in);
 }
};
}
namespace Web {
// Bytes of all living game textures by the sizes they were created with (no driver padding). For the frame record: WebGL has no
// question for it.
struct CardBytes { unsigned long long now=0,peak=0; unsigned count=0; };
static CardBytes cardBytes;
static unsigned long long textureBytes(GLenum type,GLenum internal,TextureFormat f,bool compressed,int w,int h,int d,int levels){
 unsigned long long sum=0;
 for(int m=0;m<levels;m++){
  unsigned long long const x=(w>>m)?(w>>m):1,y=(h>>m)?(h>>m):1,z=(d>>m)?(d>>m):1;
  sum+=compressed?((x+3)/4)*((y+3)/4)*(f==TF_DXT1?8:16)*z:x*y*z*(internal==GL_RGBA32F?16:internal==GL_RGBA16F?8:4);
 }
 return type==GL_TEXTURE_CUBE_MAP?6*sum:sum;
}
}
namespace Web { namespace Demand {
struct Next{void*source=nullptr;void const*bytes=nullptr;int format=0;};
static Next next;
static void forget(Gl08TextureData&),settle(Gl08TextureData&);
static bool readSmall(Gl08TextureData&,TextureGraphicsData::LockData&),readDone(Gl08TextureData&,TextureGraphicsData::LockData&);
static TextureGraphicsData*make(Texture const&,TextureFormat const*,int);
}
namespace Room { // Room.inc: what happens when the card has no room
static unsigned frame=1;static bool careful=false;static int taken=0,planning=0;static bool proved();
static int planned(Gl08TextureData const&);static void composing(Gl08TextureData&,int),ingredient(bool,bool);
static void leave(Gl08TextureData&),need(Gl08TextureData&),retry(Gl08TextureData&),colour(Gl08TextureData&,TextureFormat,unsigned char const*);
static void keep(Gl08TextureData&,int,void const*,size_t);
static TextureGraphicsData*create(Texture const&,TextureFormat const*,int,GLenum);
}}
class Gl08TextureData final:public TextureGraphicsData {
public:
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 bool sharedSource=false;
#endif
 int w,h,d,levels;
 bool render,compressed=false,valid=false;
 GLenum type,internal;
 TextureFormat format;
 GLuint id=0,fbo=0,depthBuffer=0;
 int dw=0,dh=0,fboKey=-1;
 int writes=0;std::string file;
 struct Later;Later*later=nullptr;static inline Later*making=nullptr; // Demand.inc: large levels come when it is drawn
 bool composed=false,blurred=false;unsigned char again=0;unsigned poor=0;bool there=false; // there: the card has confirmed its storage; composed on the card; the frame from which it has to be composed again, 0: it is good
 LockData*active=nullptr;unsigned long long card=0;
 // Room.inc. cut: its storage starts at this level (levels and more: one colour). borrowed: the id is shared. missing: refused, no storage.
 int cut=0,changes=0,filed=-1,young=-1;unsigned order=0,seen=0,tried=0;bool room=false,borrowed=false,missing=false,suspect=false,whole=false;unsigned char tries=0;
 Web::Bytes small; // its levels of 64 texels and less as the card takes them (2 to 21 KB), so that it can be made small without its file
 Web::Bytes staging;size_t stagingBytes=0;   // staging may be larger than the lock
 // The native representative-color query locks the last mip as ARGB.
 // WebGL cannot attach a BC surface to a framebuffer, so cache exactly
 // the single affected pixel, not a duplicate texture allocation.
 unsigned char first[6][4]={};bool representative[6]={};
 Gl08TextureData(int width,int height,int depth,int mips,GLenum type_,bool rt,TextureFormat const*formats,int n,int cut_=0,bool room_=false
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 ,bool sharedSource_=false
#endif
 )
 :w(width),h(height),d(depth),levels(mips),render(rt),type(type_),internal(GL_RGBA8),format(TF_Count),cut(cut_),room(room_){
  using namespace Web;
  if(!g.handle||g.lost||w<=0||h<=0||d<=0||w>16384||h>16384||d>2048||!formats||n<1||
     (type==GL_TEXTURE_CUBE_MAP&&w!=h)||(type!=GL_TEXTURE_3D&&d!=1)){
   fail("create texture","bad dimensions or missing context");return;
  }
  int count=1;
  while((w>>count)||(h>>count)||(d>>count))++count;
  if(!levels)levels=count;
  if(levels<1||levels>count){fail("create texture","bad mip count");return;}
  for(int i=0;i<n;i++){
   auto f=formats[i];
   if(!unit(f)||f==TF_P_8||(render&&high(f)&&!g.floatRT))continue;
   // Without OES_texture_float_linear a filtered 32F texture would sample black: prefer a later 16F candidate.
   if(f==TF_ABGR_32F&&!g.floatLinear){bool alt=false;for(int k=i+1;k<n;k++)if(formats[k]==TF_ABGR_16F)alt=true;if(alt)continue;}
   format=f;break;
  }
  if(format==TF_Count){fail("create texture","no supported runtime format");return;}
  compressed=bc(format)&&type!=GL_TEXTURE_3D&&(format==TF_BC5?g.rgtc:g.s3tc)&&!render&&!(w%4)&&!(h%4)&&(w&(w-1))==0&&(h&(h-1))==0;
  internal=compressed?s3format(format):format==TF_ABGR_16F?GL_RGBA16F:format==TF_ABGR_32F?GL_RGBA32F:GL_RGBA8;
  if(!compressed&&bc(format))format=TF_ARGB_8888;
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
  sharedSource=sharedSource_;
#endif
  if(making){later=making;making=nullptr;valid=true;return;}
  if(room&&Room::careful&&!cut)cut=Room::planned(*this);
  storage(room&&Room::careful);
 }
 // ask: is it really there? Without it only strict mode asks.
 void storage(bool ask){
  using namespace Web;ask=ask||g.strictGL;
  if(ask)glDrain("texture (earlier)"); // an older error must not cost this picture its storage
  int const w=mipDim(this->w,cut),h=mipDim(this->h,cut),d=type==GL_TEXTURE_3D?mipDim(this->d,cut):1,levels=this->levels-cut;
  there=false;if(card){cardBytes.now-=card;cardBytes.count--;card=0;}
  if(id&&!borrowed)glDeleteTextures(1,&id);borrowed=false;fboKey=-1;
  glGenTextures(1,&id);
  glBindTexture(type,id);
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
  if(id&&type==GL_TEXTURE_2D&&sharedSource&&!render)SwgSharedGpu::mark(true);
#endif
  if(type==GL_TEXTURE_3D)glTexStorage3D(type,levels,internal,w,h,d);
  else glTexStorage2D(type,levels,internal,w,h);
  glTexParameteri(type,GL_TEXTURE_MIN_FILTER,levels==1?GL_LINEAR:GL_LINEAR_MIPMAP_LINEAR);
  glTexParameteri(type,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
  glTexParameteri(type,GL_TEXTURE_MAX_LEVEL,levels-1);
  valid=!ask||(room?Room::proved():glCheckAlways("allocate texture"));missing=!valid;there=ask&&valid;
  if(valid){card=textureBytes(type,internal,format,compressed,w,h,d,levels);cardBytes.now+=card;cardBytes.count++;if(cardBytes.now>cardBytes.peak)cardBytes.peak=cardBytes.now;}
 }
 ~Gl08TextureData()override{
  using namespace Web;
  if(card){cardBytes.now-=card;cardBytes.count--;}
  if(later)Demand::forget(*this);
  if(filed>=0||young>=0||suspect||poor)Room::leave(*this);
  for(auto &entry:g.globals)if(entry.tex==this)entry={};
  if(g.target==this)detachTarget();
  if(!g.handle||g.lost)return;
  if(id&&!borrowed)glDeleteTextures(1,&id);
  if(fbo)glDeleteFramebuffers(1,&fbo);
  if(depthBuffer)glDeleteRenderbuffers(1,&depthBuffer);
 }
 GLenum face(CubeFace cf)const{return type==GL_TEXTURE_CUBE_MAP?GL_TEXTURE_CUBE_MAP_POSITIVE_X+int(cf):type;}
 TextureFormat getNativeFormat()const override{return format;}
 void lock(LockData&l)override;
 bool nowhere=false;void lockNowhere(LockData&l);
 void unlock(LockData&l)override;
 void copyFrom(int,TextureGraphicsData const&,int,int,int,int,int,int,int,int)override;
 static TextureGraphicsData *create(Texture const&t,TextureFormat const*formats,int n){
  if(Web::Demand::next.source)return Web::Demand::make(t,formats,n);
  GLenum const type=t.isCubeMap()?GL_TEXTURE_CUBE_MAP:t.isVolumeMap()?GL_TEXTURE_3D:GL_TEXTURE_2D;
  if(Web::g.handle&&!Web::g.lost)return Web::Room::create(t,formats,n,type);
  return new Gl08TextureData(t.getWidth(),t.getHeight(),t.getDepth(),t.getMipmapLevelCount(),type,t.isRenderTarget(),formats,n);
 }
};
namespace Web {
namespace Primary { static GLuint id(); }
GLuint attached(){return g.target?g.target->fbo:Primary::id();}
Tex *texture(Texture const&v){return const_cast<Tex*>(static_cast<Tex const*>(v.getGraphicsData()));}
bool canRead(Tex const&t){return t.type!=GL_TEXTURE_3D&&!t.compressed&&!high(t.format);}
bool accessFace(Tex const&t,GLenum face,int level,GLenum target,GLuint &fb){
 glGenFramebuffers(1,&fb);glBindFramebuffer(target,fb);
 glFramebufferTexture2D(target,GL_COLOR_ATTACHMENT0,face,t.id,level-t.cut);
 if(!g.strictGL&&t.internal==GL_RGBA8)return true;   // always complete
 return glCheckFramebufferStatus(target)==GL_FRAMEBUFFER_COMPLETE;
}
}
// The card refused the storage, or the lock can't be done. Whoever asked writes the picture all the same (Texture::loadSurface), and without
// memory it went to address 0, which a browser lets it write: it destroyed the program's own data. So it gets memory; unlock forgets it.
void Gl08TextureData::lockNowhere(LockData&l){
 using namespace Web;
 if(l.m_format==TF_Native)l.m_format=format;
 auto f=l.m_format;int const width=l.m_width,height=l.m_height,depth=l.m_depth;
 if(width<=0||height<=0||depth<=0)return; // nothing to write
 int const rowBytes=unit(f)?pitch(f,width):width*16,slice=rowBytes*(unit(f)?rows(f,height):height);size_t const all=size_t(slice)*depth;
 l.m_pitch=rowBytes;l.m_slicePitch=slice;
 if(active){l.m_pixelData=Web::nowhere(all);return;} // a lock within a lock: the outer one goes on
 stagingBytes=all;Scratch::take(0,staging,stagingBytes);memset(&staging[0],0,stagingBytes);
 l.m_pixelData=&staging[0];active=&l;nowhere=true;
}
void Gl08TextureData::lock(LockData&l){
 using namespace Web;
 if(later){if(Demand::readSmall(*this,l))return;Demand::settle(*this);if(later){lockNowhere(l);return;}}
 if(missing)Room::retry(*this);
 if(cut&&filed>=0&&writes>=levels*(type==GL_TEXTURE_CUBE_MAP?6:1)&&(!l.m_readOnly||l.m_level<cut))Room::need(*this); // read, or changed by something else than its file
 if(cut&&unsigned(l.m_level)<unsigned(cut)){lockNowhere(l);return;}
 int m=l.m_level,x=l.m_x,y=l.m_y,z=l.m_z,width=l.m_width,height=l.m_height,depth=l.m_depth;
 if(l.m_format==TF_Native)l.m_format=format;
 auto f=l.m_format;
 if(active||!valid||unsigned(m)>=unsigned(levels)||!inRange(x,width,mipDim(w,m))||
   !inRange(y,height,mipDim(h,m))||!inRange(z,depth,mipDim(d,m))||!unit(f)||
   (type==GL_TEXTURE_CUBE_MAP&&unsigned(l.m_cubeFace)>=6)||g.target==this||
   size_t(pitch(f,width))*rows(f,height)>size_t(256*1024*1024/depth)){
  fail("texture lock","invalid lock or allocation failed");lockNowhere(l);return;
 }
 int rowBytes=pitch(f,width),slice=rowBytes*rows(f,height);
 stagingBytes=size_t(slice)*depth;Scratch::take(0,staging,stagingBytes);
 if(uploadReuse())memset(&staging[0],0,stagingBytes);   // callers have always received zeros
 l.m_pitch=rowBytes;l.m_slicePitch=slice;l.m_pixelData=&staging[0];active=&l;
 if(l.m_readOnly){
  bool ok=false;
  int slot=type==GL_TEXTURE_CUBE_MAP?int(l.m_cubeFace):0;
  if(compressed&&representative[slot]&&m==levels-1&&x==0&&y==0&&width==1&&height==1)
   ok=encode(f,first[slot],1,&staging[0]);
  else if(canRead(*this)&&!bc(f)){
   GLuint fb=0;
   if(accessFace(*this,face(l.m_cubeFace),m,GL_FRAMEBUFFER,fb)){
    Bytes data(4*width*height);
    glReadPixels(x,y,width,height,GL_RGBA,GL_UNSIGNED_BYTE,&data[0]);
    ok=encode(f,&data[0],width*height,&staging[0]);
   }
   glBindFramebuffer(GL_FRAMEBUFFER,attached());glDeleteFramebuffers(1,&fb);
  }
  if(!ok)fail("texture read","unsupported compressed, volume or floating lock");
 }
}
void Gl08TextureData::unlock(LockData&l){
 using namespace Web;
 if(later&&Demand::readDone(*this,l))return;
 if(active!=&l){fail("texture unlock","unpaired lock");return;}
 if(nowhere){
  if(cut&&!l.m_readOnly&&l.m_level<cut){++writes;if(l.m_level==levels-1&&l.m_width==1&&l.m_height==1)Room::colour(*this,l.m_format,&staging[0]);}
  nowhere=false;l.m_pitch=l.m_slicePitch=0;l.m_pixelData=nullptr;active=nullptr;Scratch::give(0,staging);return;}
 if(!l.m_readOnly){
  const int x=l.m_x,y=l.m_y,z=l.m_z,m=l.m_level,width=l.m_width,height=l.m_height,depth=l.m_depth;
  GLenum target=face(l.m_cubeFace);TextureFormat f=l.m_format;
  auto *data=&staging[0];
  ++writes;
  glBindTexture(type,id);
  if(compressed&&f==format&&!(x&3)&&!(y&3)){
   glCompressedTexSubImage2D(target,m-cut,x,y,width,height,internal,GLsizei(stagingBytes),data);
   if(filed>=0&&width==mipDim(w,m)&&height==mipDim(h,m))Room::keep(*this,m,data,stagingBytes);
   if(!glCheck("texture upload"))valid=false;
   if(m==levels-1&&x==0&&y==0){
    int slot=type==GL_TEXTURE_CUBE_MAP?int(l.m_cubeFace):0;
    block(f,data,first[slot],1,1,1);representative[slot]=true;
   }
  }
  else if(!compressed){
   // RT-01-02: the upload type follows the immutable storage (internal), not the lock format; a rejected
   // source fails this upload only and leaves the texture usable, as a D3D9 UnlockRect would.
   GLenum component=GL_UNSIGNED_BYTE;Bytes converted;
   struct Held{Bytes b;~Held(){Scratch::give(1,b);}}held;Bytes&rgba=held.b;
   bool ok=true;
   size_t const texels=size_t(width)*height*depth;
   Upload::Source source=Upload::U8;
   if(high(f))source=f==TF_ABGR_16F?Upload::Half:Upload::Float;
   else if(texels<=64*1024*1024){
    // four bytes in, four bytes out: convert in place, the lock's memory isn't read again
    bool const inPlace=(f==TF_ARGB_8888||f==TF_XRGB_8888)&&uploadReuse();
    if(!inPlace)Scratch::take(1,rgba,4*texels);
    unsigned char*to=inPlace?&staging[0]:&rgba[0];
    if(!decode(f,data,width,height,depth,to))ok=fail("texture upload","unsupported source format");
    data=to;
   }else ok=fail("texture upload","decoded bytes exceed bound");
   void const*pixels=ok?Upload::prepare(source,internal,data,4*texels,converted,component):nullptr;
   if(ok&&!pixels)ok=fail("texture upload","converted bytes exceed bound");
   if(ok){
    if(type==GL_TEXTURE_3D)glTexSubImage3D(target,m-cut,x,y,z,width,height,depth,GL_RGBA,component,pixels);
    else glTexSubImage2D(target,m-cut,x,y,width,height,GL_RGBA,component,pixels);
    if(filed>=0&&component==GL_UNSIGNED_BYTE&&width==mipDim(w,m)&&height==mipDim(h,m))Room::keep(*this,m,pixels,4*texels);
    if(!glCheck("texture upload"))valid=false;
   }
  }else fail("texture upload","incompatible BC source");
 }
 l.m_pitch=l.m_slicePitch=0;l.m_pixelData=nullptr;active=nullptr;Scratch::give(0,staging);
}
void Gl08TextureData::copyFrom(int m,TextureGraphicsData const&rhs,int sx,int sy,int sw,int sh,int dx,int dy,int dw_,int dh_){
 using namespace Web;
 auto const&r=static_cast<Tex const&>(rhs);
 if(later)Demand::settle(*this);
 if(r.later)Demand::settle(const_cast<Tex&>(r));
 if(later||r.later)return;
 if(missing)Room::retry(*this);if(cut)Room::need(*this);if(r.cut)Room::need(const_cast<Tex&>(r));
 if(m<cut||m<r.cut)return;
 if(&r==this||type!=GL_TEXTURE_2D||r.type!=GL_TEXTURE_2D||r.compressed||compressed||!r.valid||!valid||
   m<0||m>=r.levels||m>=levels||!inRange(sx,sw,mipDim(r.w,m))||!inRange(sy,sh,mipDim(r.h,m))||
   !inRange(dx,dw_,mipDim(w,m))||!inRange(dy,dh_,mipDim(h,m))){
  fail("copyFrom","invalid texture region");return;
 }
 writes=1000; // no longer the picture of its file
 GLuint src=0,dst=0;
 if(accessFace(r,type,m,GL_READ_FRAMEBUFFER,src)&&accessFace(*this,type,m,GL_DRAW_FRAMEBUFFER,dst)){
   const bool clipped=glIsEnabled(GL_SCISSOR_TEST);
   if(clipped)glDisable(GL_SCISSOR_TEST);
   glBlitFramebuffer(sx,sy,sx+sw,sy+sh,dx,dy,dx+dw_,dy+dh_,GL_COLOR_BUFFER_BIT,GL_NEAREST);
   if(clipped)glEnable(GL_SCISSOR_TEST);
   glCheck("copyFrom");
 }else fail("copyFrom","incomplete framebuffer");
 glBindFramebuffer(GL_FRAMEBUFFER,attached());
 glDeleteFramebuffers(1,&src);glDeleteFramebuffers(1,&dst);
}
