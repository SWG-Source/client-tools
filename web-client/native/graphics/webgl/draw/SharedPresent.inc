// The page thread owns the context in the shared build. The worker may
// suspend for a refresh, but must never suspend inside a proxy callback.
static bool attach(bool) {
 bool ready=false;
 SwgSharedCommands::sync([&]{
  ready=EM_ASM_INT({
   var s=Module['SWG_SHARED_GPU'];
   return s && s.context === GLctx ? 1 : 0;
  })!=0;
 });
 direct=swg_frame_can_wait()!=0;
 return ready;
}

static bool send(int w,int h) {
 bool ok=false;
 SwgSharedCommands::sync([&]{
  ok=EM_ASM_INT({
   var s=Module['SWG_SHARED_GPU'];
   if (!s) return 0;
   var input=document.getElementById('canvas');
   if (input) {
    if (input.width !== $0) input.width=$0;
    if (input.height !== $1) input.height=$1;
   }
   return s.present() === false ? 0 : 1;
  },w,h)!=0;
 });
 if (!ok) return false;
 if (direct) {
  if (quiet!=quietTold) { quietTold=quiet; swg_frame_quiet(quiet); }
  if (swg_frame_yield()) return true;
  direct=false;
 }
 return true;
}
static void detach() {
 SwgSharedCommands::flush();
 // boot disposes the host session when this client leaves. Graphics
 // shutdown still needs the context to release individual resources.
 direct=false;
}
