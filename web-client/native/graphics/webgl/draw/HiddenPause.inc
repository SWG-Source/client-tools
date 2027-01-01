// HiddenPause.inc (HIDDEN-02): skip scene draws in hidden and unfocused pages ([Direct3d9] hiddenPause, default on).
//
// The game asks before each picture. True: leave this one out; the wait that present() would have done is done here,
// so the loop goes on at up to 60 rounds a second with network, game time, sound and chat, and does not spin.
// Textures and buffers still arrive while nothing is drawn. Rounds with uploads still leave a marker,
// just as a picture does, and the limit of FrameGate.h holds for them too.
// must: the picture is needed (loading: the world is entered by drawing it round the player), limited as before.
// The copy way (HIDDEN-04; browsers that cannot suspend the game, such as Firefox): markers never change there, because
// the game never returns to the event loop. A read of one pixel waits for the card as the copy of
// a picture does, and then the game thread sleeps until its next round is due or the page is shown.
static bool hiddenPause=true;
static double hiddenRound=0;
static void hiddenSync();   // State.inc
static void contextEvents(); // begin() and present() normally deliver these events
static bool hiddenCopyRest(){
 double const rest=hiddenRound+1000/60.-emscripten_get_now();
 if(rest>0)swg_frame_hold(rest);
 hiddenRound=emscripten_get_now();
 return true;
}
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
static GLsync idlePending=nullptr;
static void resetHiddenCheckpoint(){idleConfirmed=false;idlePending=nullptr;}
// A signalled fence alone does not prove a successful allocation. Report
// errors even after a failed probe, but only confirm storage covered by
// this checkpoint. The error handler can itself queue more work.
static bool hiddenVerified(bool complete){
 GLenum error;
 {
  SwgSharedCommands::Maintenance probe(!idleDirect);
  if(!idleDirect)hiddenSync();
  error=glGetError(); // also dispatches the copy path's framebuffer restore
  if(!idleDirect&&!error&&(gate.last||gate.older)){
   gate.clear();
   error=glGetError();
  }
 }
 bool const current=complete&&!SwgSharedCommands::hasSubmissions();
 if(error||current){
  g.sinceCheck=0;
  glReportFrame("hidden",error);
 }
 return current&&!error&&!SwgSharedCommands::hasSubmissions();
}
#endif
// work: what goes to the card between pictures (Demand.inc: pictures asked for, and the care for those that wait).
static bool hiddenRest(bool must,void(*work)()){
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 bool const confirmed=idleConfirmed;
 GLsync const pending=idlePending;
 resetHiddenCheckpoint(); // A required draw, foreground or failed wait breaks the run.
#endif
 if(!hiddenPause||must||!swg_frame_hidden())return false;
 // A suspended transfer can receive a loss/restore event. Service it even without a periodic draw.
 contextEvents();
 if(!g.handle||g.lost||g.scene||g.target||g.lock)return false;
 work();
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 if(sharedIdleGpu){
  // Account for work *after* texture and event service. A new proxy while we
  // sleep is remembered independently and forces the next real checkpoint.
  bool const unchanged=!SwgSharedCommands::takeSubmissions()&&idleDirect==SwgScreen::direct;
  idleDirect=SwgScreen::direct;
  if(unchanged&&confirmed&&!gate.last&&!gate.older){
   if(idleDirect&&!swg_frame_yield())return false;
   if(!idleDirect)hiddenCopyRest();
   idleConfirmed=!SwgSharedCommands::hasSubmissions();
   return true;
  }
  if(!idleDirect){
   idleConfirmed=hiddenVerified(true);
   return hiddenCopyRest();
  }
  // With one unfinished frame allowed, a new fence every round can keep
  // replacing the only marker just about to signal. Finish that marker
  // instead, but only if it covers all work and came from a hidden round.
  bool const drain=unchanged&&pending&&pending==gate.last&&!gate.older;
  if(!drain){
   SwgSharedCommands::Maintenance check(true);
   gate.submitted();
   glFlush();
  }
  if(!swg_frame_yield())return false;
  bool const marked=gate.last!=nullptr;
  unsigned const abandoned=gate.givenUp;
  validProbe=true;
  bool const idle=gate.settle(drain);
  bool const valid=marked&&validProbe&&abandoned==gate.givenUp;
  if(idle||!valid)idleConfirmed=hiddenVerified(idle&&valid);
  else if(!SwgSharedCommands::hasSubmissions())idlePending=gate.last;
  return true;
 }
#endif
 if(!SwgScreen::direct){
  hiddenSync();
  return hiddenCopyRest();
 }
 gate.submitted();
 glFlush();
 if(!swg_frame_yield())return false;
 gate.settle();
 return true;
}
