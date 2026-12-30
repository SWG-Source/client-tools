#ifndef ROUNDS
#define ROUNDS 6000
#endif
#ifndef SEED
#define SEED 1
#endif
/* old and new decoder over random streams: same bytes, return code, totals, one-shot, chunked, truncated and damaged */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "zlib.h"
extern int o_inflateInit_(z_streamp,const char*,int),o_inflate(z_streamp,int),o_inflateEnd(z_streamp);
static unsigned r=SEED;static unsigned rnd(){r^=r<<13;r^=r>>17;r^=r<<5;return r;}
typedef struct{int rc;unsigned long in,out,ad;}R;
/* Every buffer handed to the decoder is its own exact-size block, so ASan sees one byte read or written outside it.
   One-shot: whole input, whole output. Chunked: each piece of input and of output space is a fresh block; output is
   appended afterwards (the decoder keeps its own window, as zlib's contract allows). */
static R go(int old,unsigned char*i,unsigned n,unsigned char*o,unsigned m,int chunk,unsigned seed){z_stream z;memset(&z,0,sizeof z);R q;unsigned s=seed,a=0,b=0;int k=0;
 (old?o_inflateInit_:inflateInit_)(&z,"1.2.3",sizeof z);
 if(!chunk){unsigned char*x=malloc(n?n:1),*y=malloc(m?m:1);memcpy(x,i,n);memset(y,0xCD,m);z.next_in=x;z.next_out=y;z.avail_in=n;z.avail_out=m;q.rc=(old?o_inflate:inflate)(&z,Z_FINISH);memcpy(o,y,z.total_out);free(x);free(y);}
 else do{s=s*1103515245+12345;unsigned x=1+(s>>16)%700;s=s*1103515245+12345;unsigned y=1+(s>>16)%900;if(x>n-a)x=n-a;if(y>m-b)y=m-b;
  unsigned char*xi=malloc(x?x:1),*yo=malloc(y?y:1);memcpy(xi,i+a,x);z.next_in=xi;z.next_out=yo;z.avail_in=x;z.avail_out=y;q.rc=(old?o_inflate:inflate)(&z,Z_NO_FLUSH);memcpy(o+b,yo,z.total_out-b);a=z.total_in;b=z.total_out;free(xi);free(yo);}while(q.rc==Z_OK&&++k<200000&&(a<n&&b<m));
 q.in=z.total_in;q.out=z.total_out;q.ad=z.adler;(old?o_inflateEnd:inflateEnd)(&z);return q;}
#ifdef SELFTEST /* red: a decoder that reads one byte past its input must be caught */
static volatile int sink;
#endif
int main(){
#ifdef SELFTEST
{unsigned char*x=malloc(16);sink=x[16];}
#endif
int bad=0,ok=0,errs=0;for(int t=0;t<ROUNDS;t++){unsigned m=1+rnd()%(t%50?20000:400000);unsigned char*src=malloc(m),*c=malloc(m+m/500+1000),*x=malloc(m+64),*y=malloc(m+64);
 int mode=rnd()%6;unsigned per=1+rnd()%(mode==5?40000:20);for(unsigned i=0;i<m;i++)src[i]=mode==0?rnd():mode==1?rnd()%4:mode==2&&i>=per?src[i-per]:mode==3?(i>=per&&rnd()%9?src[i-per]:rnd()):mode==5?(i>=per&&rnd()%99?src[i-per]:rnd()):(rnd()&rnd()&rnd());
 z_stream z;memset(&z,0,sizeof z);int lv=rnd()%10,st=rnd()%4;deflateInit2(&z,lv,Z_DEFLATED,9+rnd()%7,1+rnd()%9,st);z.next_in=src;z.avail_in=m;z.next_out=c;z.avail_out=m+m/500+1000;if(deflate(&z,Z_FINISH)!=Z_STREAM_END){deflateEnd(&z);free(src);free(c);free(x);free(y);continue;}unsigned n=z.total_out;deflateEnd(&z);
 int hurt=t%3;if(hurt==1&&n>12)for(int k=1+rnd()%3;k--;)c[2+rnd()%(n-2)]^=1<<rnd()%8;else if(hurt==2)n=1+rnd()%n;
 for(int ch=0;ch<2;ch++){unsigned sd=rnd();memset(x+m,0xA5,64);memset(y+m,0xA5,64);R a=go(1,c,n,x,m,ch,sd),b=go(0,c,n,y,m,ch,sd);int same=a.rc==b.rc&&a.in==b.in&&a.out==b.out&&a.ad==b.ad&&!memcmp(x,y,a.out)&&!memcmp(x+m,y+m,64);if(!hurt&&!ch&&(b.rc!=Z_STREAM_END||memcmp(y,src,m)))same=0;if(!same){bad++;if(bad<6)printf("DIFF t%d hurt%d ch%d rc %d/%d in %lu/%lu out %lu/%lu\n",t,hurt,ch,a.rc,b.rc,a.in,b.in,a.out,b.out);}else ok++;if(a.rc<0)errs++;}
 free(src);free(c);free(x);free(y);}printf("same %d different %d (error cases %d)\n",ok,bad,errs);return bad!=0;}
