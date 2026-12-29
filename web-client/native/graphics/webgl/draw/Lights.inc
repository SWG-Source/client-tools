// Snapshot inputs on setLights. The caller owns Light objects. Resolve point
// priority at draw time so reusing a light list for several models is safe.
struct SourceLight {
 bool point=false;
 float position[4]={},attenuation[4]={},range=0;
 struct Channels {
  float diffuse[4],specular[4],back[4],tangent[4],diffuseStrength,specularStrength;
 } c[2]={};
};
static std::vector<SourceLight> emitters;
static float ambient[2][4]={};
void setLights(stdvector<const Light*>::fwd const&lights){
 emitters.clear();memset(ambient,0,sizeof(ambient));
 emitters.reserve(lights.size());
 for(auto *l:lights)if(l){
  const auto type=l->getType();
  if(type==Light::T_ambient){
   for(int j=0;j<2;j++){
    auto &c=j?l->getScaledDiffuseColor():l->getDiffuseColor();
    ambient[j][0]+=c.r;ambient[j][1]+=c.g;ambient[j][2]+=c.b;
   }
   continue;
  }
  SourceLight e;
  if(type==Light::T_parallel){

   const auto v=l->getObjectFrameK_w();
   vec(e.position,-v.x,-v.y,-v.z,0);
  }else if(type==Light::T_point||type==Light::T_point_multicell){
   const auto v=l->getPosition_w();
   e.point=true;
   vec(e.position,v.x,v.y,v.z,1);
   e.range=l->getRange();
   vec(e.attenuation,l->getConstantAttenuation(),l->getLinearAttenuation(),l->getQuadraticAttenuation(),0);
  }else {fail("lights","spot/legacy light not available");continue;}
  for(int j=0;j<2;j++){
   auto &c=e.c[j];
   color(c.diffuse,j?l->getScaledDiffuseColor():l->getDiffuseColor());
   color(c.specular,j?l->getScaledSpecularColor():l->getSpecularColor());
   c.specularStrength=j?l->getScaledSpecularIntensity():l->getSpecularIntensity();
   c.diffuseStrength=j?l->getScaledDiffuseIntensity():l->getDiffuseIntensity();
   if(!e.point){
    color(c.back,j?l->getScaledDiffuseBackColor():l->getDiffuseBackColor());
    color(c.tangent,j?l->getScaledDiffuseTangentColor():l->getDiffuseTangentColor());
   }
  }
  emitters.push_back(e);
 }
}
struct Ranked {
 SourceLight const *light=nullptr;float distance2=0,specular=0,diffuse=0;
};
void prioritize(Ranked *slots,Ranked c,int n,bool point){
 for(int i=0;i<n&&c.light;i++){
  Ranked &s=slots[i];
  float score=i?c.diffuse:c.specular;
  float existing=i?s.diffuse:s.specular;
  float eps=point?1.e-5f:0.f;
  if(!s.light||score>existing+eps||(point&&!(existing>score+eps)&&c.distance2<s.distance2)){
   Ranked displaced=s;s=c;c=displaced;
  }
 }
}
// The registers that hold the camera and the main light in the object's own space.
void objectLight(){
 inverseCoordinates(g.vs[40],g.rigidModel.matrix[0],g.vs[8],true);g.vs[40][3]=1;
 inverseCoordinates(g.vs[41],g.rigidModel.matrix[0],g.vs[17],false);g.vs[41][3]=g.vs[15][0];
}
void lightData(bool scale,bool baked){
 memset(g.vs+16,0,28*16);
 memset(g.vs+60,0,4*16);
 g.vs[26][0]=g.vs[30][0]=g.vs[33][0]=g.vs[36][0]=g.vs[39][0]=1.f;
 for(int j=0;j<3;j++)g.vs[16][j]=ambient[scale][j]+(baked?1.f:0.f);
 Ranked point[5],sun[3];
 for(auto const&e:emitters){
  auto &c=e.c[scale];
  float d2=0,atten=1;
  if(e.point){
   for(int k=0;k<3;k++){float delta=e.position[k]-g.model.matrix[k][3];d2+=delta*delta;}
   const float d=sqrtf(d2);
   if(e.range>0&&d>=e.range)atten=0;
   else {
    const float denom=e.attenuation[0]+e.attenuation[1]*d+e.attenuation[2]*d*d;
    if(denom>=1.e-4f)atten=1.f/denom;
    if(e.range>0){float r=d/e.range;atten*=1.f-r*r;}
   }
  }
  prioritize(e.point?point:sun,{&e,d2,c.specularStrength*atten,c.diffuseStrength*atten},e.point?5:3,e.point);
 }
 for(int i=0;i<3&&sun[i].light;i++){
  auto &l=*sun[i].light;auto &c=l.c[scale];int at=i?18+i*2:17;
  memcpy(g.vs[at],l.position,16);memcpy(g.vs[at+1],c.diffuse,16);
  if(!i){
   memcpy(g.vs[19],c.specular,16);memcpy(g.vs[60],c.back,16);memcpy(g.vs[61],c.tangent,16);
   for(int k=0;k<4;k++){
    g.vs[62][k]=c.tangent[k]-c.back[k];g.vs[63][k]=c.tangent[k]-c.diffuse[k];
   }
  }
 }
 for(int i=0;i<5&&point[i].light;i++){
  auto &l=*point[i].light;auto &c=l.c[scale];int at=i?25+i*3:24;
  memcpy(g.vs[at],l.position,16);memcpy(g.vs[at+1],c.diffuse,16);
  memcpy(g.vs[at+2],l.attenuation,16);if(!i)memcpy(g.vs[27],c.specular,16);
 }
 g.vs[63][3]=g.bloom?1:0;
 objectLight();
 memcpy(g.vs[42],g.vs[18],16);memcpy(g.vs[43],g.vs[19],16);
 g.vs[42][3]=g.alphaFade?1:0;
#ifdef SWG_GL07_OPACITY
 // GL07 stores the sorter's opacity independently of the enabled flag.
 g.vs[43][3]=g.opacity;
#else
 g.vs[43][3]=g.alphaFade?g.opacity:1;
#endif
 memcpy(g.ps,g.vs+41,3*16);memcpy(g.ps[3],g.vs[63],16);memcpy(g.ps[4],g.vs[62],16);
 g.ps[4][3]=g.time;
}
