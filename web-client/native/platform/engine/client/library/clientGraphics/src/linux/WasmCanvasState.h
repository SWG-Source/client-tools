#pragma once
#include <stdint.h>

// DOM callbacks run on the browser main thread. The renderer lives on the
// game pthread. Never call GL or touch its mutable window state from the DOM.
class WasmCanvasState
{
public:
 enum : unsigned { Focus = 1u, Display = 2u };
 bool focused() const {return __atomic_load_n(&m_focus,__ATOMIC_ACQUIRE) != 0;}
 void focus(bool fg)
 {
  __atomic_store_n(&m_focus,fg ? 1u : 0u,__ATOMIC_RELEASE);
  __atomic_fetch_or(&m_events,Focus,__ATOMIC_RELEASE);
 }
 void displayChanged() {__atomic_fetch_or(&m_events,Display,__ATOMIC_RELEASE);}
 unsigned consume() {return __atomic_exchange_n(&m_events,0u,__ATOMIC_ACQ_REL);}
 void release()
 {
  __atomic_store_n(&m_bounds,invalid,__ATOMIC_RELEASE);
  consume();
 }
 // One snapshot for all four inclusive coordinates. A torn rectangle can
 // otherwise move the cursor to the opposite corner during a resize.
 void publish(bool allow,int x0,int y0,int x1,int y1,int width,int height)
 {
  uint64_t v=invalid;
  if(allow && width>0 && height>0 && width<=65536 && height<=65536)
  {
   if(x0<0)x0=0;
   if(y0<0)y0=0;
   if(x1>=width)x1=width-1;
   if(y1>=height)y1=height-1;
   if(x0<=x1 && y0<=y1)
    v=uint64_t(x0)|(uint64_t(y0)<<16)|(uint64_t(x1)<<32)|(uint64_t(y1)<<48);
  }
  __atomic_store_n(&m_bounds,v,__ATOMIC_RELEASE);
 }
 void clamp(int &x,int &y) const
 {
  uint64_t const v=__atomic_load_n(&m_bounds,__ATOMIC_ACQUIRE);
  if(v==invalid || !focused())return;
  int const x0=int(v & 65535u), y0=int((v>>16)&65535u);
  int const x1=int((v>>32)&65535u), y1=int(v>>48);
  x=x<x0 ? x0 : (x>x1 ? x1 : x);
  y=y<y0 ? y0 : (y>y1 ? y1 : y);
 }
private:
 static constexpr uint64_t invalid=1u; // reversed x range
 alignas(8) uint64_t m_bounds=invalid;
 unsigned m_focus=1u;
 unsigned m_events=0u;
};
