// [ClientGraphics] demandDds (off unless set): a world picture gets its storage on the card when it is first drawn.
// Until then the card holds a small version (its own levels of 64 texels and less). Drawing asks for the rest: it goes
// into a second texture in slices after each frame, and takes the small one's place when all of it is there, so what is
// drawn is always a complete texture. The file's bytes wait meanwhile (TextureSource.cpp in clientGraphics); if
// they had to go, the AsynchronousLoader reads the file again.
// Drawn sharp from the first frame, whatever it costs: everything skinned, and what is drawn while a picture is composed.
#include <algorithm>
#include <map>
extern "C" {
int swg_texture_source_ask(void*,int how) __attribute__((weak));  // 1 there, 0 on its way, -1 can't be read. how: 0 look, 1 ask the loader, 2 now
void swg_texture_source_copy(void*,double at,int bytes,void*to) __attribute__((weak));
void swg_texture_source_used(void*) __attribute__((weak));
void swg_texture_source_delete(void*) __attribute__((weak));
void swg_texture_source_frame(int entering,int busy) __attribute__((weak));
char const*swg_texture_source_name(void*) __attribute__((weak));
double swg_texture_source_time(double spentMs) __attribute__((weak)); // what the frame has left for such work
}
struct Gl08TextureData::Later {
 static bool read(Web::Tex&,TextureGraphicsData::LockData&),readDone(Web::Tex&,TextureGraphicsData::LockData&);
 Web::Tex*tiny=nullptr,*full=nullptr,*next=nullptr; // full is shown; next is being filled and takes its place
 void*source=nullptr;TextureFormat from=TF_Count;
 int base=0,cut=0,nextCut=0,level=0,row=0;double at=0; // tiny starts at level base, full at cut (0 unless the card is full); the next slice
 unsigned seen=0,shown=0,changes=0,tries=0,again=0,refusals=0,tinyMade=0,fullMade=0;float metres=0;double since=0;
 size_t place=0; // in all
 int order=0;unsigned char average[4]={128,128,128,255};
 unsigned enough=0; // since when it has more than needed, 0: it hasn't
 bool blank=false; // the small one got no storage: a texture of its average colour is shown until it has
 unsigned window=0;signed char needs=0,before=0;bool sure=false,sureBefore=false; // for the count of levels: this second and the one before
 bool done=false,listed=false,held=false,given=false,drawn=false,people=false,whole=false; // whole: needed with all levels; people: a character wears it, so it is never reduced
};
namespace Web { namespace Room{static void asked(bool);}
namespace Demand {
typedef Gl08TextureData::Later Later;
static bool on=false,ready=false;
static int smallest=64,sliceBytes=1<<20,frameBytes=3<<20,nearBytes=6<<20,loadBytes=48<<20;
static float nearMetres=30;
// [ClientGraphics] demandLevels (off unless set): of a picture that no character wears only the levels the screen can show, and demandReserve (1)
// more. The next level comes before it is needed: as soon as the reserve is used up. What is too much goes after ten seconds.
static bool bySize=false;static int reserve=1;
// [ClientGraphics] demandCardMb: megabytes for all game pictures; 0: as many as there are. The page can't
// ask how much the card has, so the start value is a careful one, and it goes down when the card refuses storage.
static double most=0,wanted=0;static unsigned lastRefused=0;static bool pressed=false,careful=false; // careful: refused once, so from then on the card is asked before anything is shown
// Every texture made here gets a number, and is shown only when the card has confirmed the storage of all up to it. A question for errors waits
// until the graphics process has caught up; so it is asked at the start of a frame, once a fence shows that it has.
static unsigned made=0,proven=0,fenceFrame=0;static GLsync fence=nullptr;static bool asking=false,answer=false;
static GLuint colours[256]={};static unsigned char colourOf[256][4];static int coloured=0; // made at the start, while there is room
static std::vector<Tex*> blanks;
static void askedElsewhere(bool);
static unsigned frame=1;static int now=0;
static std::vector<Tex*> wishes,all;
struct Counts{unsigned completed=0,drawn=0,atOnce=0,given=0,failed=0,refused=0,cut=0,asked=0;double askedMs=0,longestAsk=0;double savedBytes=0,longestSoft=0,longestSoftNear=0,longestStep=0;} counts;
static void configure(){
 if(ready)return;ready=true;
 on=ConfigFile::getKeyBool("ClientGraphics","demandDds",false)&&&swg_texture_source_ask;
 smallest=ConfigFile::getKeyInt("ClientGraphics","demandSmallSize",64);
 frameBytes=ConfigFile::getKeyInt("ClientGraphics","demandFrameKb",3072)*1024;
 bySize=ConfigFile::getKeyBool("ClientGraphics","demandLevels",false);reserve=ConfigFile::getKeyInt("ClientGraphics","demandReserve",1);
 nearBytes=ConfigFile::getKeyInt("ClientGraphics","demandNearKb",6144)*1024;
 most=ConfigFile::getKeyInt("ClientGraphics","demandCardMb",3584)*1048576.;wanted=most;if(on)cardAsked=askedElsewhere;
}
static int baseOf(int w,int h){
 int s=0;while(((w>h?w:h)>>s)>smallest&&(w>>(s+1))>=4&&(h>>(s+1))>=4)++s;
 return s;
}
static bool loading(){return (PerfBlock::block.flags&PerfBlock::Loading)!=0;}
// Copies rows [y,y+rows) of a level of the file into dst; the usual lock and unlock do the converting and uploading.
static bool put(Tex&dst,int level,TextureFormat f,int y,int rowsPx,unsigned char const*bytes,void*source,double at){
 TextureGraphicsData::LockData l(f,CF_none,level,0,y,0,mipDim(dst.w,level),rowsPx,1,true);
 dst.lock(l);if(!l.getPixelData())return false;
 int const n=pitch(f,mipDim(dst.w,level))*rows(f,rowsPx);
 if(bytes)memcpy(l.getPixelData(),bytes+size_t(at),n);else swg_texture_source_copy(source,at,n,l.getPixelData());
 dst.unlock(l);return dst.valid;
}
static double onCard(){return double(cardBytes.now);}
static void drop(Later&l){delete l.next;l.next=nullptr;l.row=0;l.at=0;l.fullMade=0;}
// A texture of one texel; the nearest colour when all 256 are taken.
static GLuint colourFor(Later const&l){
 int best=0,least=1<<30;
 for(int i=0;i<coloured;i++){int d=0;for(int k=0;k<4;k++){int const v=int(colourOf[i][k])-l.average[k];d+=v*v;}if(d<least){least=d;best=i;}}
 if(!least||coloured==256||!colours[0])return colours[best];
 memcpy(colourOf[coloured],l.average,4);glBindTexture(GL_TEXTURE_2D,colours[coloured]);
 glTexSubImage2D(GL_TEXTURE_2D,0,0,0,1,1,GL_RGBA,GL_UNSIGNED_BYTE,l.average);
 return colours[coloured++];
}
static void prepareColours(){
 if(colours[0])return;
 glGenTextures(256,colours);
 for(int i=0;i<256;i++){glBindTexture(GL_TEXTURE_2D,colours[i]);glTexStorage2D(GL_TEXTURE_2D,1,GL_RGBA8,1,1);glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAX_LEVEL,0);}
}
static void back(Tex&t){ // the small one again; the rest comes when it is drawn
 Later&l=*t.later;drop(l);if(!l.full)return;
 t.id=l.blank?colourFor(l):l.tiny->id;delete l.full;l.full=nullptr;l.done=false;l.cut=l.nextCut=0;++l.changes;++counts.given;
}
static void refused(double const fits){ // fits: about what the card holds
 if(most<=0||fits<most)most=fits;
 pressed=careful=true;lastRefused=frame;++counts.refused;
}
static void blankOut(Tex&t){
 Later&l=*t.later;if(!l.blank){l.blank=true;blanks.push_back(&t);}
 l.tinyMade=0;if(!l.full){t.id=colourFor(l);++l.changes;}
}
// The card refused. What isn't confirmed goes, as any of it may be empty; the farthest and the unseen make room (keepWithin).
static void noRoom(){
 for(Tex*t:all){
  Later&l=*t->later;
  if(l.next){
   bool const smaller=l.done&&l.nextCut>l.cut;int const c=l.nextCut;
   if(smaller){back(*t);l.nextCut=c;} // its own large one is what was in the way
   else{
    drop(l);
    if(l.done)l.nextCut=l.cut;                      // no room for the level yet
    else if(l.metres<=nearMetres&&++l.refusals<16)l.nextCut=c; // the farthest make room first
    else if(c+1<l.base)l.nextCut=c+1;
    else{l.given=true;l.again=frame;}               // it stays small and asks again in ten seconds
   }
  }
  if(l.full&&!l.next&&l.fullMade>proven)back(*t); // shown before it was confirmed
  if(l.tinyMade>proven)blankOut(*t);
 }
 if(fence){glDeleteSync(fence);fence=nullptr;}
 proven=made;refused(onCard()*.95); // counted without what was refused
}
static void askedElsewhere(bool const full){
 Room::asked(full);
 if(asking){answer=!full;if(!full)proven=made;return;}
 if(full)noRoom();else proven=made;
}
static void question(){
 double const start=emscripten_get_now();
 glCheckFrame("texture storage");
 double const ms=emscripten_get_now()-start;++counts.asked;counts.askedMs+=ms;if(ms>counts.longestAsk)counts.longestAsk=ms;
}
// Asked at once, whatever the graphics process still has to do: for characters, which are never shown unsharp.
static bool proved(){asking=true;answer=false;question();asking=false;return answer;}
static void begin(){ // before the first draw of a frame
 if(!on||!g.handle||g.lost||proven==made)return;
 if(!fence||frame==fenceFrame)return;
 GLenum const is=glClientWaitSync(fence,0,0);
 if(is==GL_TIMEOUT_EXPIRED&&frame-fenceFrame<8)return;
 glDeleteSync(fence);fence=nullptr;
 question();
}
static void after(){ // the frame has been handed over
 if(proven==made||fence||!g.handle||g.lost)return;
 fence=glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE,0);fenceFrame=frame;
}
// One slice of the full picture. Returns its bytes; 0: it can't be made. bytes: from memory instead of the source.
static int slice(Tex&t,int most,unsigned char const*bytes=nullptr){
 Later&l=*t.later;
 if(!l.next){
  int const c=l.nextCut;l.next=new Tex(t.w>>c,t.h>>c,1,t.levels-c,t.type,false,&t.format,1
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
   ,0,false,t.sharedSource
#endif
   );l.level=c;l.row=0;l.at=0;
  for(int m=0;m<c;m++)l.at+=double(pitch(l.from,mipDim(t.w,m)))*rows(l.from,mipDim(t.h,m));
  if(!l.next->valid)return 0;
 }
 int const w=mipDim(t.w,l.level),h=mipDim(t.h,l.level),line=pitch(l.from,w),step=bc(l.from)?4:1,all=rows(l.from,h);
 int count=most/line;if(count<1)count=1;if(count>all-l.row)count=all-l.row;
 int const y=l.row*step,px=l.row+count==all?h-y:count*step;
 if(!put(*l.next,l.level-l.nextCut,l.from,y,px,bytes,l.source,l.at))return 0;
 l.at+=double(line)*count;l.row+=count;
 if(l.row==all){l.row=0;++l.level;if(l.level==t.levels)l.fullMade=++made;}
 return line*count;
}
static void show(Tex&t){ // all levels are there
 Later&l=*t.later;t.id=l.next->id;delete l.full;l.full=l.next;l.next=nullptr;l.cut=l.nextCut;l.shown=frame;
 l.done=true;l.tries=l.refusals=0;++l.changes;++counts.completed;
 swg_texture_source_used(l.source);
}
static bool whole(Tex&t){return t.later->next&&t.later->level>=t.levels;}
static bool busy(Later const&l){return !l.done||l.nextCut!=l.cut;}
// sure: the card must have confirmed it, as it is copied into another picture. Else it is asked only when it is getting full (that stops until
// the graphics process has caught up); below that the question at the start of the next frame takes back what got no storage.
static bool finish(Tex&t,unsigned char const*bytes=nullptr,bool const sure=false){
 Later&l=*t.later;if(l.done&&!l.cut&&(!sure||l.fullMade<=proven||proved()))return true;
 if(l.done&&!l.cut)noRoom(); // refused after all
 if(!bytes&&swg_texture_source_ask(l.source,2)!=1){++counts.failed;return false;}
 if(l.next&&l.nextCut)drop(l);
 int const end=l.done?l.cut:l.base; // a reduced one: only for something better
 for(l.nextCut=0;l.nextCut<end;++l.nextCut){ // refused: one level less
  bool good=true;
  while(good&&!whole(t))good=slice(t,4<<20,bytes)>0;
  bool const storage=l.next&&l.next->valid;
  if(good&&((!sure&&!pressed)||proved())){show(t);++counts.atOnce;break;}
  int const c=l.nextCut;drop(l);
  if(!good&&storage)break; // the file, not the card
  noRoom();l.nextCut=c;l.given=false;l.again=frame;
 }
 if(l.done&&l.cut==l.nextCut)return true;
 l.nextCut=l.done?l.cut:0;++counts.failed;return false;
}
static void leave(Tex&t){Tex*last=all.back();all[t.later->place]=last;last->later->place=t.later->place;all.pop_back();}
static void unlist(Tex&t,Later&l){
 if(!l.listed)return;
 l.listed=false;for(size_t i=0;i<wishes.size();i++)if(wishes[i]==&t){wishes.erase(wishes.begin()+i);break;}
}
static void forgetBlank(Tex&t){for(size_t i=0;i<blanks.size();i++)if(blanks[i]==&t){blanks.erase(blanks.begin()+i);break;}}
// For good: from here on an ordinary texture with all its levels.
static void settle(Tex&t){
 Later*l=t.later;if(!l)return;
 if(!finish(t,nullptr,true)||l->cut){fail("texture","its file can't be read again");return;}
 drop(*l); // A full-size texture may still have a pending lower-resolution replacement.
 Tex*full=l->full;t.id=full->id;t.card=full->card;full->id=0;full->card=0; // the count moves along
 for(int i=0;i<6;i++){memcpy(t.first[i],full->first[i],4);t.representative[i]=full->representative[i];}
 t.order=l->order;leave(t);t.later=nullptr;forgetBlank(t);unlist(t,*l);delete full;delete l->tiny;swg_texture_source_delete(l->source);delete l;
}
static void waitFor(Tex&t){Later&l=*t.later;if(l.given){if(frame-l.again<600)return;l.given=false;l.tries=0;}if(!l.listed){l.listed=true;l.since=emscripten_get_now();wishes.push_back(&t);}}
static bool skinned(){
 Buffer const*b=g.streams[0];
 return b&&b->dynamic&&(g.streams[1]||b->own||b->bend);
}
static float toOrigin(){ // ground and the like has its origin nowhere near
 GlMatrix4x4 const&m=g.model;if(m.matrix[0][3]==0&&m.matrix[1][3]==0&&m.matrix[2][3]==0)return 10;
 float d=0;
 for(int i=0;i<3;i++){float v=g.view.matrix[i][3];for(int k=0;k<3;k++)v+=g.view.matrix[i][k]*m.matrix[k][3];d+=v*v;}
 return sqrtf(d);
}
// Count only, nothing is changed by it: which level could the screen show? The largest one of which at least one texel falls on a pixel,
// at the point of the object's box nearest to the camera, where its picture is stretched most (a fifth of its edges are stretched more).
// Not known, so counted with all levels: moving vertices, vertices without coordinates. Without demandLevels only
// the first coordinate set is read, and changes of the coordinates by the shader aren't seen. Every eighth frame.
// What the program about to draw reads: one digit per unit, the vertex coordinate it uses at its own scale or a coarser one, 15: not so or not
// known, then all levels. From measurements of the game's programs (DemandReads.inc); a changed program isn't found there.
struct Reads{unsigned long long program,units;};
static Reads const readsOf[]={
#include "DemandReads.inc"
};
static unsigned long long const unknownReads=~0ull;
static unsigned long long reads=unknownReads;static int sets[8]={};static int unit=0;
static int programs[2]={}; // not found in the list, found
static unsigned long long findReads(char const*text,size_t length,void const*tokens,size_t bytes){
 configure();if(!bySize||!text||!tokens)return unknownReads;
 unsigned long long x=1469598103934665603ull;for(size_t i=0;i<length;i++)x=(x^(unsigned char)text[i])*1099511628211ull;
 for(size_t i=0;i<bytes;i++)x=(x^static_cast<unsigned char const*>(tokens)[i])*1099511628211ull;
 size_t a=0,b=sizeof readsOf/sizeof*readsOf;while(a<b){size_t const m=(a+b)/2;if(readsOf[m].program<x)a=m+1;else b=m;}
 bool const found=a<sizeof readsOf/sizeof*readsOf&&readsOf[a].program==x;++programs[found];return found?readsOf[a].units:unknownReads;
}
// Until the end of the scope: what is bound belongs to this program.
struct Reading{Reading(unsigned long long r,int const*map,int n){reads=r;for(int i=0;i<8;i++)sets[i]=map&&i<n?map[i]:-1;}~Reading(){reads=unknownReads;}};
static int setOf(){ // the vertex's set the bound unit reads, -1: not known
 if(!bySize)return 0; // the counters alone: as before
 int const k=int(reads>>(4*unit)&15);return k<8?sets[k]:-1;
}
struct Shape{unsigned id=0;int count=0;void const*bytes=nullptr;bool box=false;float low[3],high[3],stretch[8]={};}; // stretch: coordinates per metre
static std::map<Buffer const*,Shape> shapes;
static Shape const&shapeOf(Buffer const&b){
 if(shapes.size()>20000)shapes.clear();
 Shape&s=shapes[&b];if(s.id==b.id&&s.count==b.count&&s.bytes==b.bytes&&s.id)return s;
 s=Shape();s.id=b.id;s.count=b.count;s.bytes=b.bytes;
 int const at=b.d.offsetPosition,sets=b.sets<8?b.sets:8;
 if(!b.bytes||b.count<1||at<0||b.d.offsetOoz>=0)return s;
 s.box=true;std::vector<float> all[8];float last[3]={},lastUv[8][2]={};int const step=b.count/512+1;
 for(int i=0;i<b.count;i++){
  float v[3],w[8][2]={};memcpy(v,b.bytes+size_t(i)*b.sz+at,12);
  for(int k=0;k<3;k++){if(!i||v[k]<s.low[k])s.low[k]=v[k];if(!i||v[k]>s.high[k])s.high[k]=v[k];}
  if(i%step>1&&step>1)continue;
  for(int k=0;k<sets;k++)if(b.dims[k]==2&&b.d.offsetTextureCoordinateSet[k]>=0)memcpy(w[k],b.bytes+size_t(i)*b.sz+b.d.offsetTextureCoordinateSet[k],8);
  if(i&&(step<2||i%step==1)){ // two neighbours in the buffer nearly always share a triangle
   float const x=v[0]-last[0],y=v[1]-last[1],z=v[2]-last[2],far2=x*x+y*y+z*z;
   if(far2>1e-8f)for(int k=0;k<sets;k++){float const p=w[k][0]-lastUv[k][0],q=w[k][1]-lastUv[k][1],uv2=p*p+q*q;if(uv2>1e-12f)all[k].push_back(sqrtf(uv2/far2));}
  }
  memcpy(last,v,sizeof v);memcpy(lastUv,w,sizeof w);
 }
 for(int k=0;k<8;k++)if(!all[k].empty()){std::sort(all[k].begin(),all[k].end());s.stretch[k]=all[k][all[k].size()/5];}
 return s;
}
// What is drawn now: metres from the camera to the nearest point of its box, else to its origin; and texture coordinates per pixel, 0: not known.
struct Look{float metres,perPixel;Shape const*shape;float coordinate()const{int const k=setOf();return shape&&k>=0&&k<8?shape->stretch[k]*perPixel:0;}}; // perPixel: metres
static Look const&look(){
 Buffer const*b=g.streams[0];
 static Buffer const*was=nullptr;static unsigned wasFrame=0;static GlMatrix4x4 wasModel,wasView;static Look at={10,0,nullptr};
 if(b==was&&wasFrame==frame&&!memcmp(&wasModel,&g.model,sizeof wasModel)&&!memcmp(&wasView,&g.view,sizeof wasView))return at;
 was=b;wasFrame=frame;wasModel=g.model;wasView=g.view;at.metres=toOrigin();at.perPixel=0;at.shape=nullptr;
 if(!b||b->dynamic||b->own||b->bend||g.streams[1])return at;
 Shape const&s=shapeOf(*b);if(!s.box)return at;
 float a[3][4];
 for(int i=0;i<3;i++)for(int j=0;j<4;j++){a[i][j]=j==3?g.view.matrix[i][3]:0;for(int k=0;k<3;k++)a[i][j]+=g.view.matrix[i][k]*g.model.matrix[k][j];}
 float in[3][3];for(int i=0;i<3;i++)for(int j=0;j<3;j++){int const p=(j+1)%3,q=(j+2)%3,u=(i+1)%3,v=(i+2)%3;in[i][j]=a[p][u]*a[q][v]-a[p][v]*a[q][u];}
 float const det=a[0][0]*in[0][0]+a[0][1]*in[1][0]+a[0][2]*in[2][0];if(fabsf(det)<1e-12f)return at;
 float to[3],d=0; // camera to the nearest point of the box, in the object's own space, then measured in metres
 for(int i=0;i<3;i++){float const eye=-(in[i][0]*a[0][3]+in[i][1]*a[1][3]+in[i][2]*a[2][3])/det;to[i]=(eye<s.low[i]?s.low[i]:eye>s.high[i]?s.high[i]:eye)-eye;}
 for(int i=0;i<3;i++){float const v=a[i][0]*to[0]+a[i][1]*to[1]+a[i][2]*to[2];d+=v*v;}
 d=sqrtf(d);at.metres=d;if(d<.1f)d=.1f;
 at.shape=&s;if(g.viewportH>0)at.perPixel=1/cbrtf(fabsf(det))*d*2/(fabsf(g.projection.matrix[1][1])*g.viewportH);
 return at;
}
static void note(Tex&t){
 Later&l=*t.later;unsigned const window=(frame>>6)+2;
 float const uv=look().coordinate(),texels=uv*float(t.w<t.h?t.w:t.h);
 int level=texels>1?int(log2f(texels)):0;if(level>l.base)level=l.base;
 if(l.window!=window){bool const last=l.window+1==window;l.before=last?l.needs:127;l.sureBefore=last?l.sure:true;l.window=window;l.needs=127;l.sure=true;}
 if(level<l.needs)l.needs=level;if(uv<=0)l.sure=false;
}
static double bytesFrom(Tex const&t,int level){return double(textureBytes(t.type,t.internal,t.format,t.compressed,mipDim(t.w,level),mipDim(t.h,level),1,t.levels-level));}
static bool seenNow(Later const&l){return l.window&&l.window+1>=(frame>>6)+2;} // in the last one to two seconds
static int levelFor(Later const&l,int reserve){int n=l.needs<l.before?l.needs:l.before;if(!l.sure||!l.sureBefore)n=0;return n>reserve?n-reserve:0;}
static double stored(Later const&l){double b=double(l.tiny->card);if(l.full)b+=double(l.full->card);if(l.next)b+=double(l.next->card);return b;}
static double sum(int what){ // 0 not stored, 1 of what is drawn: with all levels, 2 and 3 the levels the screen can show, without and with one more, 4 not known
 double b=0;
 for(Tex*t:all){
  Later const&l=*t->later;
  if(!what){b+=bytesFrom(*t,0)-stored(l);continue;}
  if(!seenNow(l))continue;
  if(what==4){if(!l.sure||!l.sureBefore)b+=bytesFrom(*t,0);}
  else b+=bytesFrom(*t,what==1?0:levelFor(l,what-2));
 }
 return b/1048576.;
}
// The level a picture should start at.
static int cutFor(Later const&l){
 if(!bySize||l.people||l.whole||!seenNow(l))return 0;
 int const n=levelFor(l,reserve);return n+1<l.base?n:l.base>1?l.base-1:0;
}
static bool moreToSave(std::pair<double,Tex*> const&a,std::pair<double,Tex*> const&b){return a.first>b.first;}
static void want(Tex&t){
 Later&l=*t.later;
 if(!l.drawn){l.drawn=true;++counts.drawn;}
 bool const people=skinned();if(people)l.people=true;
 if(now>0||people){if(finish(t,nullptr,(now&255)>0))return;}
 float const d=look().metres;
 if(l.seen!=frame||d<l.metres)l.metres=d;
 l.seen=frame;
 if(l.given){if(frame-l.again<600)return;l.given=false;l.tries=0;l.nextCut=0;} // the file couldn't be read, or no room: again in ten seconds
 waitFor(t);
}
// For programs that ask for a picture's size: always with all levels from now on.
static void needWhole(Tex&t){t.whole=true;if(t.later)t.later->whole=true;}
// Call before the picture is bound, with the unit it goes to already active.
static inline void useIt(Tex&t){
 if(!t.later){t.seen=Room::frame;if((now&255)>0){if(t.cut)Room::need(t);Room::ingredient(t.suspect,t.cut>0);}return;}
 Later&l=*t.later;
 if(!(frame&7)||(bySize&&!l.done&&l.window!=(frame>>6)+2))note(t);
 if(!l.full&&l.tinyMade>proven&&!l.blank&&pressed){l.blank=true;blanks.push_back(&t);t.id=colourFor(l);} // loaded just now and the card nearly full: its colour until it is confirmed
 if(!l.done){want(t);return;}
 if(pressed||(bySize&&l.cut)){
  float const d=look().metres;if(l.seen!=frame||d<l.metres)l.metres=d;
  if(l.cut&&(now>0||skinned())&&(!l.again||frame-l.again>=120)){l.people=true;finish(t);} // not every frame while the card is full
 }
 if((now&255)>0&&l.fullMade>proven)finish(t,nullptr,true); // drawn into a composed picture, which stays: only what the card has confirmed
 l.seen=frame;
}
static inline void use(Tex&t){useIt(t);if((now&255)>0&&t.later)Room::ingredient(false,!t.later->done||t.later->cut);}
static int orderOf(Tex const&t){return int(t.later?t.later->order:t.order);} // the same before and after
static int changesOf(Tex const&t){return t.later?int(t.later->changes<<8):t.changes<<8;}
static bool complete(Tex const&t){return !t.later||(t.later->done&&!t.later->cut);}
static bool before(Tex const*a,Tex const*b){ // what was in the last picture, then the nearest
 Later const&x=*a->later,&y=*b->later;
 bool const xs=x.done&&x.nextCut>=x.cut,ys=y.done&&y.nextCut>=y.cut;
 if(xs!=ys)return ys; // those that only get smaller come last
 bool const p=x.seen+2>=frame,q=y.seen+2>=frame;
 return p!=q?p:x.metres!=y.metres?x.metres<y.metres:x.since<y.since;
}
static bool grow(bool);static void mend();static void fit();
static void keepWithin();
static void step(){
 if(!on)return;
 bool const entering=loading();
 ++frame;
 if(!(frame&7)&&g.handle&&!g.lost)keepWithin();
 mend();
 bool const busy=grow(entering);
 after();
 swg_texture_source_frame(entering,busy); // after it: what was drawn just now has been taken already
}
// Every eighth frame. Too much on the card: first what wasn't drawn for ten seconds goes, then for two, the longest first. Only if what is
// in view is too much by itself, its farthest pictures lose their largest level, one by one. The level comes back when it fits again.
// By size on screen, every eighth frame: up when the reserve is used up, down when there was too much for ten seconds.
static bool shortest(Tex const*a,Tex const*b){return a->later->needs-a->later->cut<b->later->needs-b->later->cut;}
static void fit(){
 std::vector<Tex*> up;int down=8;
 for(Tex*t:all){
  Later&l=*t->later;if(!l.done||l.listed||l.people||!l.full||l.seen+2<frame)continue;
  int const c=cutFor(l);
  if(c<l.cut){l.enough=0;up.push_back(t);}
  else if(c==l.cut)l.enough=0;
  else if(!l.enough)l.enough=frame;
  else if(frame-l.enough>=600&&down>0){--down;l.enough=0;l.nextCut=c;waitFor(*t);}
 }
 std::sort(up.begin(),up.end(),shortest);
 for(size_t i=0;i<up.size()&&i<8;i++){
  Later&l=*up[i]->later;
  if(most>0&&onCard()+3.*double(l.full->card)>most&&l.metres>nearMetres)continue;
  l.nextCut=cutFor(l);waitFor(*up[i]);
 }
}
static bool longest(Tex const*a,Tex const*b){return a->later->seen<b->later->seen;}
static bool farthest(Tex const*a,Tex const*b){return a->later->metres>b->later->metres;}
static void keepWithin(){
 double const have=onCard();
 pressed=careful||(most>0&&have>.8*most);
 if(bySize)fit();
 if(most<=0)return;
 // Refused some time ago: every half minute a tenth more, as the room may be there again. Nothing is shown unproved meanwhile.
 if(careful&&have>.8*most&&frame-lastRefused>=1800&&(wanted<=0||most<wanted)){most*=1.1;if(wanted>0&&most>wanted)most=wanted;lastRefused=frame;}
 std::vector<Tex*> some;
 if(have>most){
  double left=have,unseen=0;
  for(int wait=600;wait>=120&&left>most;wait-=480){
   some.clear();
   for(Tex*t:all){Later const&l=*t->later;if(l.full&&!l.people&&!l.listed&&l.seen+wait<frame)some.push_back(t);}
   std::sort(some.begin(),some.end(),longest);
   for(size_t i=0;i<some.size()&&i<32&&left>.92*most;i++){left-=double(some[i]->later->full->card);back(*some[i]);}
  }
  if(left<=most)return;
  some.clear();
  for(Tex*t:all){
   Later const&l=*t->later;if(!l.full||l.people)continue;
   if(l.seen+2<frame)unseen+=double(l.full->card);
   else if(l.done&&!l.listed&&l.metres>1.5f*nearMetres&&l.cut<2&&l.cut+1<l.base)some.push_back(t);
  }
  if(left-unseen<=most&&left<1.3*most)return; // what just went out of view is enough, in two seconds
  std::sort(some.begin(),some.end(),farthest);
  for(size_t i=0;i<some.size()&&i<4;i++){Later&l=*some[i]->later;l.nextCut=l.cut+1;++counts.cut;waitFor(*some[i]);}
  return;
 }
 double room=.95*most-have;
 std::vector<Tex*> out; // out of view for two seconds: they make room for what is in view
 for(Tex*t:all){Later const&l=*t->later;if(l.cut>cutFor(l)&&l.done&&!l.listed&&l.seen+2>=frame)some.push_back(t);}
 if(some.empty())return;
 for(Tex*t:all){Later const&l=*t->later;if(l.full&&!l.people&&!l.listed&&l.seen+120<frame)out.push_back(t);}
 std::sort(out.begin(),out.end(),longest);size_t gone=0;
 std::sort(some.begin(),some.end(),farthest);
 for(size_t i=some.size();i>0&&i+4>some.size();i--){ // the nearest first
  Later&l=*some[i-1]->later;double const need=3.*double(l.full->card); // the next level has four times the texels
  while(need>room&&gone<out.size()){room+=double(out[gone]->later->full->card);back(*out[gone++]);}
  if(need>room&&l.metres>nearMetres)break;
  room-=need;l.nextCut=l.metres>nearMetres?l.cut-1:cutFor(l);waitFor(*some[i-1]);
 }
}
static bool grow(bool const entering){ // true: something went to the card
 if(wishes.empty()||!g.handle||g.lost)return false;
 double const start=emscripten_get_now();
 std::sort(wishes.begin(),wishes.end(),before);
 for(Tex*t:wishes)if(whole(*t)&&t->later->fullMade<=proven){ // confirmed since
  Later&l=*t->later;show(*t);double const soft=start-l.since;
  if(!entering){if(soft>counts.longestSoft)counts.longestSoft=soft;if(l.metres<=nearMetres&&soft>counts.longestSoftNear)counts.longestSoftNear=soft;}
 }
 // The loader reads for four at a time, so that a near one that comes now doesn't wait for a long row of far ones.
 int asked=0;bool close=false;
 for(size_t i=0;i<wishes.size()&&asked<(entering?16:4);i++){
  Later&l=*wishes[i]->later;if(!busy(l)||whole(*wishes[i]))continue;
  int const is=swg_texture_source_ask(l.source,1);
  if(!is)++asked;
  if(is<0&&++l.tries>=3){if(l.next)drop(l);l.given=true;l.again=frame;++counts.failed;fail("texture","its file can't be read again");}
 }
 for(size_t i=0;i<wishes.size()&&!close;i++)close=wishes[i]->later->metres<=nearMetres&&wishes[i]->later->seen+2>=frame;
 double const left=swg_texture_source_time(0),longest=entering?60.:left>3.?3.:left<1.?1.:left;
 bool moved=false;int bytes=entering?loadBytes:close?nearBytes:frameBytes;
 for(size_t i=0;i<wishes.size()&&bytes>0;i++){
  Tex&t=*wishes[i];Later&l=*t.later;
  if(l.given||!busy(l)||whole(t)||swg_texture_source_ask(l.source,0)!=1)continue;
  if(bySize&&!l.next&&(!careful||frame-lastRefused>600)&&(!l.done||l.nextCut<l.cut))l.nextCut=cutFor(l); // the player may have come nearer since it asked
  if(!l.next&&!l.done&&!l.nextCut&&most>0&&l.metres>nearMetres&&onCard()>1.3*most&&l.base>2)l.nextCut=1;
  while(!whole(t)&&bytes>0){
   int const n=slice(t,sliceBytes<bytes?sliceBytes:bytes);
   if(!n){
    if(!l.next->valid){noRoom();bytes=0;break;}
    drop(l);if(++l.tries>=3){l.given=true;l.again=frame;++counts.failed;}break;
   }
   moved=true;bytes-=n;
   // Time is up. Only the small levels at the end still go along: else each of them would take a frame of its own.
   if(emscripten_get_now()-start>=longest&&(whole(t)||pitch(l.from,mipDim(t.w,l.level))*rows(l.from,mipDim(t.h,l.level))>65536))bytes=0;
  }
 }
 // Not looked at for five seconds and not begun: it asks again when it is drawn again.
 size_t kept=0;
 for(size_t i=0;i<wishes.size();i++){
  Tex*t=wishes[i];Later&l=*t->later;
  if(!busy(l)||l.given||(!entering&&!l.next&&l.seen+300<frame)){l.listed=false;if(l.done)l.nextCut=l.cut;continue;}
  wishes[kept++]=t;
 }
 wishes.resize(kept);
 double const ms=emscripten_get_now()-start;if(!entering&&ms>counts.longestStep)counts.longestStep=ms;
 swg_texture_source_time(ms);return moved;
}
// Small ones that got no storage: made again, a few in a frame, once the file is there and the limit leaves room.
static void mend(){
 if(blanks.empty()||!g.handle||g.lost)return;
 size_t kept=0;int tries=8;
 for(size_t i=0;i<blanks.size();i++){
  Tex*t=blanks[i];Later&l=*t->later;
  if(l.tinyMade&&l.tinyMade<=proven){l.blank=false;if(!l.full)t->id=l.tiny->id;++l.changes;continue;}
  blanks[kept++]=t;
  if(l.tinyMade||tries<1||frame-lastRefused<30||swg_texture_source_ask(l.source,1)!=1)continue;
  --tries;delete l.tiny;l.tiny=new Tex(t->w>>l.base,t->h>>l.base,1,t->levels-l.base,GL_TEXTURE_2D,false,&t->format,1
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
   ,0,false,t->sharedSource
#endif
   );
  double at=0;bool good=l.tiny->valid;
  for(int m=0;m<t->levels;m++){
   if(m>=l.base&&good)good=put(*l.tiny,m-l.base,l.from,0,mipDim(t->h,m),nullptr,l.source,at);
   at+=double(pitch(l.from,mipDim(t->w,m)))*rows(l.from,mipDim(t->h,m));
  }
  if(good)l.tinyMade=++made;else refused(onCard()*.95);
 }
 blanks.resize(kept);
}
static int soft(){int n=0;for(Tex*t:all){Later const&l=*t->later;if(l.seen+2>=frame&&seenNow(l)&&(l.full?l.cut:l.base)>levelFor(l,0))++n;}return n;}
static int waiting(bool all){ // else only what is in the last picture or near
 int n=0;
 for(Tex*t:wishes){Later const&l=*t->later;if(!l.given&&!l.done&&(all||l.seen+2>=frame||l.metres<=nearMetres))++n;}
 return n;
}
static bool readSmall(Tex&t,TextureGraphicsData::LockData&l){return Later::read(t,l);} // LockData lets only the texture in
static bool readDone(Tex&t,TextureGraphicsData::LockData&l){return Later::readDone(t,l);}
static TextureGraphicsData*make(Texture const&v,TextureFormat const*formats,int n){
 Next const with=next;next=Next();
 int const w=v.getWidth(),h=v.getHeight(),levels=v.getMipmapLevelCount();
 Later*l=new Later;l->source=with.source;l->from=TextureFormat(with.format);l->base=baseOf(w,h);l->seen=frame;
 prepareColours();
 Tex::making=l;Tex*t=new Tex(w,h,1,levels,GL_TEXTURE_2D,false,formats,n
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
   ,0,false,!v.isDynamic()&&!v.isRenderTarget()&&SwgSharedGpu::gameTexture(v.getName())
#endif
   );
 if(Tex::making){Tex::making=nullptr;swg_texture_source_delete(l->source);delete l;return t;} // refused, and it has said why
 l->place=all.size();all.push_back(t);
 auto const*bytes=static_cast<unsigned char const*>(with.bytes);
 l->tiny=new Tex(w>>l->base,h>>l->base,1,levels-l->base,GL_TEXTURE_2D,false,&t->format,1
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
   ,0,false,t->sharedSource
#endif
   );
 double at=0;bool good=l->tiny->valid;
 for(int m=0;m<levels;m++){
  if(m>=l->base&&good)good=put(*l->tiny,m-l->base,l->from,0,mipDim(h,m),bytes,nullptr,at);
  at+=double(pitch(l->from,mipDim(w,m)))*rows(l->from,mipDim(h,m));
 }
 // The colour of the last level, for the case that the card has no room left.
 if(good){int const last=pitch(l->from,1)*rows(l->from,1);if(bc(l->from)){if(l->tiny->representative[0])memcpy(l->average,l->tiny->first[0],4);}else{unsigned char const*c=bytes+size_t(at)-last;l->average[0]=c[2];l->average[1]=c[1];l->average[2]=c[0];l->average[3]=c[3];}}
 t->id=l->tiny->id;l->order=int(t->id);t->writes=levels;l->people=now>=256;l->tinyMade=++made;
 if(!l->tiny->valid)blankOut(*t);
 if(now>0||!good)finish(*t,bytes);
 return t;
}
static void forget(Tex&t){ // the texture goes
 Later*l=t.later;if(!l)return;leave(t);t.later=nullptr;t.id=0;forgetBlank(t);
 unlist(t,*l);
 delete l->tiny;delete l->full;delete l->next;swg_texture_source_delete(l->source);delete l;
}
}}
// The colour question (the last level, one texel) is answered by the small version.
bool Gl08TextureData::Later::read(Web::Tex&t,TextureGraphicsData::LockData&l){
 Later&w=*t.later;if(!l.m_readOnly||l.m_level!=t.levels-1)return false;
 l.m_level-=w.base;w.tiny->lock(l);l.m_level+=w.base;w.held=l.getPixelData()!=nullptr;return true;
}
bool Gl08TextureData::Later::readDone(Web::Tex&t,TextureGraphicsData::LockData&l){
 if(!t.later->held)return false;
 t.later->held=false;t.later->tiny->unlock(l);return true;
}
// What the engine calls (Texture.cpp and others in clientGraphics).
// Would the renderer make the next picture this way?
extern "C" int swg_texture_demand_on(int w,int h){
 using namespace Web;Demand::configure();
 return Demand::on&&g.handle&&!g.lost&&Demand::baseOf(w,h)>0;
}
// The next createTextureData() is for this picture. bytes: all its levels, valid until that call returns.
extern "C" void swg_texture_demand_next(void*source,void const*bytes,int format){Web::Demand::next=Web::Demand::Next{source,bytes,format};}
// While above 0: what is loaded or drawn is complete at once. 256 and more: for a character.
extern "C" void swg_texture_demand_now(int change){Web::Demand::now+=change;}
extern "C" void swg_texture_demand_need(TextureGraphicsData const*data){
 using namespace Web;Tex*t=const_cast<Tex*>(static_cast<Tex const*>(data));
 if(Demand::on&&t&&t->later&&g.handle&&!g.lost)Demand::finish(*t,nullptr,true);
}
extern "C" EMSCRIPTEN_KEEPALIVE int swg_texture_demand_waiting(){return Web::Demand::on?Web::Demand::waiting(false):-1;}
// For the record of MEASURING. Megabytes of these pictures on the card; pictures drawn small now; drawn for the first time since
// the start; longest time of one frame spent on uploads, ms, not while entering; given back since the start.
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_stored_mb(){double b=0;for(Web::Tex*t:Web::Demand::all){auto const&l=*t->later;b+=double(l.tiny->card)+(l.full?double(l.full->card):0.)+(l.next?double(l.next->card):0.);}return b/1048576.;}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_waiting(){return Web::Demand::waiting(true);}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_drawn(){return Web::Demand::counts.drawn;}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_longest_ms(){return Web::Demand::counts.longestStep;}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_given_back(){return Web::Demand::counts.given;}
// What the switch saves now: these pictures with all levels, less what the card holds of them (their small versions included).
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_unstored_mb(){return Web::Demand::sum(0);}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_refused(){return Web::Demand::counts.refused;}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_soft(){return Web::Demand::soft();} // drawn now with less than the screen can show
extern "C" EMSCRIPTEN_KEEPALIVE int swg_gl_dds_programs(int found){return Web::Demand::programs[found!=0];} // with demandLevels: programs whose scale is known (1), not known (0)
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_blank(){return double(Web::Demand::blanks.size());} // shown as one colour
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_ask_ms(){return Web::Demand::counts.longestAsk;} // longest question to the card
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_reduced(){return Web::Demand::counts.cut;}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_limit_mb(){return Web::Demand::most/1048576.;}
// Drawn in the last one to two seconds: with all levels; with those the screen can show; with one level more; of them size not known.
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_inview_mb(){return Web::Demand::sum(1);}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_wanted_mb(){return Web::Demand::sum(2);}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_wanted1_mb(){return Web::Demand::sum(3);}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_dds_unknown_mb(){return Web::Demand::sum(4);}
// Prints the twenty of them that would save most, one line each; returns how many.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_texture_demand_print(){
 using namespace Web;using namespace Web::Demand;
 std::vector<std::pair<double,Tex*> > some;
 for(Tex*t:all){Later const&l=*t->later;double const save=bytesFrom(*t,0)-bytesFrom(*t,levelFor(l,0));if(seenNow(l)&&save>0)some.push_back(std::make_pair(save,t));}
 std::sort(some.begin(),some.end(),moreToSave);int n=0;
 for(;n<int(some.size())&&n<20;n++){Tex&t=*some[n].second;int const c=levelFor(*t.later,0);
  printf("SWG dds %.2f MB of %.2f, %dx%d, shown %dx%d, %s\n",some[n].first/1048576.,bytesFrom(t,0)/1048576.,t.w,t.h,mipDim(t.w,c),mipDim(t.h,c),swg_texture_source_name?swg_texture_source_name(t.later->source):"?");}
 return n;
}
// For measuring: 0 pictures kept this way, 1 completed since the start, 2 of these at once, 3 failed, 4 waiting now, 5 longest soft
// time in ms, 6 the same within 30 m, 7 longest step in ms, 8 storage refused, 9 pictures made one level smaller, 10 the limit in MB.
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_demand(int what){
 using namespace Web::Demand;
 switch(what){case 0:return double(all.size());case 1:return counts.completed;case 2:return counts.atOnce;case 3:return counts.failed;case 4:return waiting(true);
  case 5:return counts.longestSoft;case 6:return counts.longestSoftNear;case 7:return counts.longestStep;case 8:return counts.refused;case 9:return counts.cut;case 10:return most/1048576.;}
 return 0;
}
