#ifndef SWG_WEBGL_TEXTURE_BUDGET_MB
#define SWG_WEBGL_TEXTURE_BUDGET_MB 256
#endif
namespace Web {
void uvMapping(int w,int h,float &a,float &b,float &c,float &d){
 if(w<=0||h<=0){a=b=c=d=0;fail("UV mapping","bad extent");return;}
 a=.5f/w;b=.5f/h;c=(w-.5f)/w;d=(h-.5f)/h;
}
void global(Tag t,Texture const&v){
 Knowing::globalTag(unsigned(t));

 Context::Binding*empty=nullptr;
 for(auto &e:g.globals){
  if(e.tex&&e.tag==t){e.tex=texture(v);return;}
  if(!e.tex&&!empty)empty=&e;
 }
 if(empty)*empty={t,texture(v)};else fail("global texture","too many tags");
}
void prepareApi(Gl_api&a){
 a.verify=[](){return sizeof(Gl_api)==119*sizeof(void*)&&sizeof(Gl_install)==(sizeof(void*)==8?56:44)&&sizeof(WORD)==2;};
 a.install=install;a.remove=remove;
 a.displayModeChanged=[](){int w=0,h=0;emscripten_webgl_get_drawing_buffer_size(g.handle,&w,&h);resize(w,h);};
 a.getShaderCapability=[](){return 0x200;};
 a.requiresVertexAndPixelShaders=[](){return false;};
 a.getOtherAdapterRects=[](stdvector<RECT>::fwd&rects){rects.clear();};
 a.getVideoMemoryInMegabytes=[](){return SWG_WEBGL_TEXTURE_BUDGET_MB;};
 a.flushResources=[](bool reset){if(reset)disposeShaders();glFlush();};
 a.isGdiVisible=[](){return false;};
 a.wasDeviceReset=[](){return g.reset;};
 a.addDeviceLostCallback=[](Gl_api::CallbackFunction f){registration(g.lostList,f,true);};
 a.removeDeviceLostCallback=[](Gl_api::CallbackFunction f){registration(g.lostList,f,false);};
 a.addDeviceRestoredCallback=[](Gl_api::CallbackFunction f){registration(g.restoreList,f,true);};
 a.removeDeviceRestoredCallback=[](Gl_api::CallbackFunction f){registration(g.restoreList,f,false);};
 a.supportsMipmappedCubeMaps=[](){return true;};
 a.supportsScissorRect=[](){return true;};
 a.supportsHardwareMouseCursor=[](){return false;};
 a.supportsTwoSidedStencil=[](){return true;};
 a.supportsStreamOffsets=[](){return true;};
 a.supportsDynamicTextures=[](){return true;};
 a.setBrightnessContrastGamma=[](float b,float c,float y){
  // GFX-004: the native gamma ramp is applied to the backbuffer at present (Gamma.inc).
  g.brightness=b;g.contrast=c;g.gamma=y;Gamma::set(b,c,y);
 };
 a.resize=resize;
 a.setWindowedMode=[](bool w){if(!w)fail("fullscreen","requires page gesture");};
 a.setFillMode=[](GlFillMode m){g.wire=m==GFM_wire;};
 a.setCullMode=setCull;
 a.setPointSize=[](real v){g.pointSize=v;};
 a.setPointSizeMax=[](real v){g.pointMax=v;};
 a.setPointSizeMin=[](real v){g.pointMin=v;};
 a.setPointScaleEnable=[](bool b){g.pointScale=b;}; // GFX-022: applied in the fixed-function vertex stage
 a.setPointScaleFactor=[](real x,real y,real z){g.pointA=x;g.pointB=y;g.pointC=z;};
 a.setPointSpriteEnable=[](bool b){g.pointSprite=b;};
 a.clearViewport=clear;
 a.update=[](float t){g.elapsed=t;g.time+=t;g.vs[48][0]=g.time;};
 a.beginScene=begin;a.endScene=end;
 a.lockBackBuffer=lockBack;a.unlockBackBuffer=unlockBack;
 a.present=[]{bool const shown=present();Ahead::step();Demand::step();Room::step();return shown;}; // R5-MATS-10: links for later, after this frame is handed over
 a.presentToWindow=[](HWND,int,int){return fail("presentToWindow","one canvas only");};
 a.setRenderTarget=[](Texture*t,CubeFace f,int m){bindTarget(t?texture(*t):nullptr,f,m);};
 a.copyRenderTargetToNonRenderTargetTexture=copyFromTarget;
 a.screenShot=Capture::screenShot; // GU-26: Capture.inc (native Direct3d9 screenShot formats and errors)
 a.createShaderImplementationGraphicsData=[](ShaderImplementation const&v)->ShaderImplementationGraphicsData*{return new Direct3d9_ShaderImplementationData(v);};
 a.createStaticShaderGraphicsData=[](StaticShader const&s)->StaticShaderGraphicsData*{return new Shader(s);};
 a.setBadVertexShaderStaticShader=[](StaticShader const*s){g.bad=s;};
 a.setStaticShader=[](StaticShader const&s,int pass){
  g.shader=static_cast<Shader*>(Direct3d9::shader(s));g.pass=pass;
  if(!g.shader||pass<0||!Direct3d9_ShaderImplementationData::get(s,pass)){
   g.shader=nullptr;fail("setStaticShader","invalid material pass");
  }
 };
 a.setMouseCursor=[](Texture const&,int,int){return fail("mouse cursor","no native browser cursor");};
 a.showMouseCursor=[](bool){return false;};
 a.setViewport=sceneViewport;a.setScissorRect=clip;
 a.setWorldToCameraTransform=[](Transform const&t,Vector const&v){
  setTransform(g.view,t);vec(g.vs[8],v.x,v.y,v.z,1);updateMatrices();
 };
 a.setProjectionMatrix=[](GlMatrix4x4 const&m){g.projection=m;updateMatrices();};
 a.setFog=[](bool on,real density,PackedArgb const&fog){
  g.fogEnabled=on;g.fogArgb=fog.getArgb();


  vec(g.vs[10],0,0,on?density:0,on?density*density:0);
 };
 a.setObjectToWorldTransformAndScale=[](Transform const&t,Vector const&v){
  setTransform(g.model,t,v.x,v.y,v.z);setTransform(g.rigidModel,t);updateMatrices();
 };
 a.setGlobalTexture=global;
 a.releaseAllGlobalTextures=[](){for(auto &b:g.globals)b={};Knowing::globalTags=0;};
 a.setTextureTransform=[](int i,bool on,int dim,bool proj,real const*t){
  if(i<0||i>7||(on&&(!t||dim<1||dim>4))){fail("texture transform","bad parameters");return;}
  g.uv[i].enabled=on;g.uv[i].projected=proj;g.uv[i].dimension=dim;
  if(on)memcpy(g.uv[i].transform,t,64);
 };
 a.setVertexShaderUserConstants=[](int i,float x,float y,float z,float w){
  if(unsigned(i)>=8){fail("VS constants","index outside c52..59");return;}
  vec(g.vs[52+i],x,y,z,w);
 };
 a.setPixelShaderUserConstants=[](VectorRgba const*x,int count){
  if(count<0||count>24||(!x&&count)){fail("PS constants","exceeds c8..31");return;}
  for(int j=0;j<count;j++)vec(g.ps[8+j],x[j].r,x[j].g,x[j].b,x[j].a);
 };
 a.setAlphaFadeOpacity=[](bool on,float v){g.alphaFade=on;g.opacity=v;};
 a.setLights=setLights;
 a.createStaticVertexBufferData=[](StaticVertexBuffer const&v)->StaticVertexBufferGraphicsData*{return new StaticVB(v);};
 a.createDynamicVertexBufferData=[](DynamicVertexBuffer const&v)->DynamicVertexBufferGraphicsData*{return new DynamicVB(v);};
 a.createVertexBufferVectorData=Direct3d9::makeVector;
 a.setVertexBuffer=[](HardwareVertexBuffer const&v){bindBuffer(g.streams[0],Direct3d9::vertex(v));bindBuffer(g.streams[1],nullptr);};
 a.setVertexBufferVector=Direct3d9::setVector;
 a.createStaticIndexBufferData=[](StaticIndexBuffer const&v)->StaticIndexBufferGraphicsData*{return new StaticIB(v);};
 a.createDynamicIndexBufferData=[]()->DynamicIndexBufferGraphicsData*{return new DynamicIB();};
 a.setIndexBuffer=Direct3d9::setIndexBuffer;
 a.setDynamicIndexBufferSize=[](int count){if(count>0&&count<=(1<<26))g.indexHint=count;else fail("index hint","invalid count");};
 a.getOneToOneUVMapping=uvMapping;
 a.createTextureData=Tex::create;
 a.createVertexShaderData=[](ShaderImplementationPassVertexShader const&v)->ShaderImplementationPassVertexShaderGraphicsData*{return new VS(v);};
 a.createPixelShaderProgramData=[](ShaderImplementationPassPixelShaderProgram const&f)->ShaderImplementationPassPixelShaderProgramGraphicsData*{return new PS(f);};
#define TOPOLOGY(name,mode) \
 a.draw##name=[](){draw(mode);}; \
 a.drawIndexed##name=[](){indexed(mode);}; \
 a.drawPartial##name=[](int start,int count){if(count<0)fail("draw","negative count");else draw(mode,start,count);}; \
 a.drawPartialIndexed##name=[](int base,int low,int span,int first,int count){if(count<0)fail("indexed draw","negative count");else indexed(mode,base,low,span,first,count);}
 TOPOLOGY(PointList,GL_POINTS);
 TOPOLOGY(LineList,GL_LINES);
 TOPOLOGY(LineStrip,GL_LINE_STRIP);
 TOPOLOGY(TriangleList,GL_TRIANGLES);
 TOPOLOGY(TriangleStrip,GL_TRIANGLE_STRIP);
 TOPOLOGY(TriangleFan,GL_TRIANGLE_FAN);
#undef TOPOLOGY
 a.drawQuadList=quad;
 // Ordering determines alpha and depth ties. Preserve the original index order.
 a.optimizeIndexBuffer=[](WORD*p,int n){if(!p||n<0)fail("index hint","invalid array");};
 a.getMaximumVertexBufferStreamCount=[](){return 2;};
 a.setBloomEnabled=[](bool b){g.bloom=b;};
 a.pixSetMarker=[](WCHAR const*name){if(name)++g.markers;};
 a.pixBeginEvent=[](WCHAR const*){++g.pixDepth;};
 a.pixEndEvent=[](WCHAR const*){if(g.pixDepth)--g.pixDepth;else fail("PIX","unbalanced event");};
 a.writeImage=[](char const*,int,int,int,int const*,bool,Gl_imageFormat,Rectangle2d const*){return fail("writeImage","host export required");};
 a.supportsAntialias=Primary::supported;
 a.setAntialiasEnabled=Primary::setEnabled;
 a.beginRenderPhase=[](Tag phase){g.phase=phase;};
 a.setDepthOnlyTarget=nullptr;
 a.restorePrimaryRenderTarget=detachTarget;
 a.setDepthBias=[](float bias,float slope){
  toggle(GL_POLYGON_OFFSET_FILL,bias!=0||slope!=0);glPolygonOffset(slope,bias*16777216.f);
 };
 a.setClipPlane=[](int i,float const*p){if(unsigned(i)<6&&p)memcpy(g.planes[i],p,16);else fail("clip plane","invalid plane");};
 a.setClipPlaneEnable=[](uint32 mask){g.planeMask=mask;if(mask)fail("clip plane","requires shader support");};
 // Graphics::supportsHardwareInstancing explicitly checks this pointer.
 a.drawIndexedInstanced=nullptr;
 a.setObjectContext=[](uint64 id,Transform const&t,Vector const&v,uint32 flags){
  g.objectId=id;g.objectFlags=flags;setTransform(g.prevModel,t,v.x,v.y,v.z);
 };
 a.setPreviousCameraTransform=[](Transform const&t,GlMatrix4x4 const&m){setTransform(g.prevView,t);g.prevProjection=m;};
 a.getPrimaryDepthTexture=nullptr;
}
}
extern "C" Gl_api const* GetApi(){
 static Gl_api table={};
 if(!table.verify)Web::prepareApi(table);
 return &table;
}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_texture_bytes(){return double(Web::cardBytes.now);}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_texture_peak_bytes(){return double(Web::cardBytes.peak);}
extern "C" EMSCRIPTEN_KEEPALIVE unsigned swg_gl_texture_count(){return Web::cardBytes.count;}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_gl_array_bytes(){return 0.;}
extern "C" unsigned swg_gl_errors(){return Web::g.errors;}
extern "C" char const*swg_gl_error(){return Web::g.error;}
extern "C" unsigned swg_gl_draws(){return Web::g.draws;}
extern "C" unsigned swg_gl_triangles(){return Web::g.triangles;}
extern "C" void swg_gl_reset_diagnostics(){Web::g.errors=0;Web::g.error[0]=0;Web::g.frameError=false;}
