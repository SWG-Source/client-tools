#include <windows.h>
#include <emscripten.h>
#include <stdio.h>
extern "C" DWORD swg_win32_tick_at(double);
static int d(DWORD a, DWORD b) {return static_cast<int>(a-b);}
int main() {
  const DWORD b=GetTickCount();
  const double x=emscripten_get_now();
  const DWORD at=swg_win32_tick_at(x);
  const DWORD a=GetTickCount();
  unsigned disagreement=0;
  int low=99999, high=-99999;
  for (int i=0;i<32;i++) {
    const DWORD b0=GetTickCount();
    const double now=emscripten_get_now();
    const DWORD evt=swg_win32_tick_at(now);
    const DWORD a0=GetTickCount();
    const int skew=d(evt,b0);
    if (skew<low)low=skew;
    if (skew>high)high=skew;
    if (d(evt,b0)<-16 || d(evt,a0)>16) ++disagreement;
  }
  printf("STAMP %u %u %u FRESH %u %d %d\n",unsigned(b),unsigned(at),unsigned(a),disagreement,low,high);
  return disagreement?1:0;
}
