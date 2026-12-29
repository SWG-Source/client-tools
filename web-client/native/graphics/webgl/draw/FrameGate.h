// FrameGate.h (R5 PRESENT, FILAMENT-07): at most one unfinished picture (or none).
//
// Copying each picture back made the game wait until the card was done. Without the copy nothing in our code
// limits how many pictures queue up, and each queued picture is one more picture of delay between hand and eye.
// So every picture leaves a marker, and the game starts the next one only when the picture before the last
// is finished ([Direct3d9] directUnfinishedFrames=1, the default) or when the last one is too (=0: least delay, but
// game and card then work one after the other). It asks the marker, not the card: the answer is kept by the browser and changes only in the event
// loop, so Ops::nap() (about 1 ms there) is called between two looks. Input is read after the wait, not before.
//
// Ops: Mark mark(); bool done(Mark); void drop(Mark); bool nap(); double now(). A Mark of 0 means "none".
#pragma once
namespace Web {
template<class Ops> struct FrameGate {
 typedef typename Ops::Mark Mark;
 enum {LimitMs=1000};   // a card that never answers must not stop the game
 Mark last=Mark(),older=Mark();
 int allowed=1;   // unfinished pictures when a new one begins: 0 or 1
 unsigned waited=0,givenUp=0;
 // All drawing of a picture is sent.
 void submitted(){Ops::drop(older);older=last;last=Ops::mark();}
 // Before the next picture is begun. True when no picture is unfinished.
 // A quiet shared client can finish its last marker without adding another.
 bool settle(bool drainLast=false){
  Mark const until=allowed>0&&!drainLast?older:last;   // pictures finish in order
  bool ready=!until||Ops::done(until);
  if(!ready){
   ++waited;
   double const end=Ops::now()+double(LimitMs);
   while(Ops::nap()){
    if(Ops::done(until)){ready=true;break;}
    if(Ops::now()>=end){++givenUp;break;}
   }
  }
  Ops::drop(older);older=Mark();
  // A signalled fence never needs polling again, even as next frame's older marker.
  bool const idle=!last||(until==last&&ready)||Ops::done(last);
  if(idle){Ops::drop(last);last=Mark();}
  return idle;
 }
 void clear(){Ops::drop(older);Ops::drop(last);older=last=Mark();}
 void forget(){older=last=Mark();}   // the context is gone, and its markers with it
};
}
