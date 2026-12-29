// screenshot_capture_test driver. Built against the judged graphics draw/ dir
// (-I<draw>) with -DSWG_CAPTURE_STANDALONE, plus native x64's own WriteTga.cpp as the TGA oracle.
// Writes into the current directory (NODERAWFS); capture_check.py judges the files.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "Capture.inc"
#include "WriteTGA.h"
#include <new>
// STLport's node allocator calls sharedMemoryManager's placement new; the unit test has no memory manager.
enum MemoryManagerNotALeak { MM_notALeak };
void *operator new(size_t size, MemoryManagerNotALeak) throw (std::bad_alloc) { void *p=malloc(size?size:1); if(!p) throw std::bad_alloc(); return p; }
static unsigned char *image(int w,int h,int pitch){
 unsigned char *p=(unsigned char*)calloc(size_t(pitch)*h,1);unsigned s=12345;
 for(int y=0;y<h;++y)for(int x=0;x<w;++x){
  unsigned char *q=p+size_t(y)*pitch+x*4;s=s*1103515245u+12345u;
  q[0]=(unsigned char)(x*255/(w-1));q[1]=(unsigned char)(y*255/(h-1));q[2]=(unsigned char)(((x/8+y/8)&1)?200:40)+((s>>16)&7);q[3]=255;
 }
 return p;
}
int main(){
 const int W[2]={173,640},H[2]={97,360};
 for(int k=0;k<2;++k){
  const int w=W[k],h=H[k],pitch=w*4+(k?0:12);unsigned char *p=image(w,h,pitch);
  char n[64];snprintf(n,sizeof n,"img%d.raw",k);FILE *f=fopen(n,"wb");
  for(int y=0;y<h;++y)fwrite(p+size_t(y)*pitch,1,size_t(w)*4,f);fclose(f);
  char const *e=nullptr;
  snprintf(n,sizeof n,"screenshots/screenShot%04d",k*10+0);printf("write tga%d %d %s\n",k,Web::Capture::writeImage(Web::Capture::tga,100,n,p,w,h,pitch,&e),e?e:"-");
  snprintf(n,sizeof n,"native%d.tga",k);WriteTGA::write(n,w,h,p,true,pitch);
  snprintf(n,sizeof n,"screenshots/screenShot%04d",k*10+1);printf("write bmp%d %d %s\n",k,Web::Capture::writeImage(Web::Capture::bmp,100,n,p,w,h,pitch,&e),e?e:"-");
  const int q[3]={100,50,0};
  for(int i=0;i<3;++i){snprintf(n,sizeof n,"screenshots/q%d_%d",q[i],k);printf("write jpg%d q%d %d %s\n",k,q[i],Web::Capture::writeImage(Web::Capture::jpg,q[i],n,p,w,h,pitch,&e),e?e:"-");}
  if(!k){
   printf("unknown %d %s\n",Web::Capture::writeImage(3,100,"screenshots/x",p,w,h,pitch,&e),e?e:"-");
   printf("missingdir-bmp %d %s\n",Web::Capture::writeImage(Web::Capture::bmp,100,"nodir/x",p,w,h,pitch,&e),e?e:"-");
   printf("missingdir-jpg %d %s\n",Web::Capture::writeImage(Web::Capture::jpg,100,"nodir/x",p,w,h,pitch,&e),e?e:"-");
   printf("missingdir-tga %d %s\n",Web::Capture::writeImage(Web::Capture::tga,100,"nodir/x",p,w,h,pitch,&e),e?e:"-");
  }
  free(p);
 }
 printf("done\n");return 0;
}
