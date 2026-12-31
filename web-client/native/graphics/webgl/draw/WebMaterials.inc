// Included in namespace Web, after the normal pass has bound the textures.
// A pass may be drawn in different portal cells, in a preview or underwater.
// Keep the original program live and select the optional one per draw.
extern "C" GLuint swg_material_link(char const*,void const*,size_t,char const*,void const*,size_t,unsigned);
extern "C" bool swg_material_bind(GLuint,float const*,float const*,float const*,int);

static bool bindWebMaterial(Pair&pair,StaticShader const&shader,ShaderImplementationPassVertexShader const&vertex,
                            ShaderImplementationPassPixelShaderProgram const&pixel,PS const&ps,unsigned waterMaps){
 WebLighting::Frame const*frame=Lighting::activeFrame();
 if(!frame||!(frame->features&(WebLighting::Probes|WebLighting::Water)))return false;
 if(!pair.materialKnown){
  pair.materialKnown=true;
  pair.materialKey=WebMaterials::identify(vertex.m_fileName.getString(),vertex.m_text,vertex.m_textLength,
                pixel.m_fileName.getString(),ps.data,ps.length,pair.cubes);
 }
 if(!pair.materialKey)return false;
 float params[8][4];
 float const*values=nullptr;
 int rows=0;
 if(WebMaterials::kindOf(pair.materialKey)==WebMaterials::Water){
  if(!(frame->features&WebLighting::Water)||!Lighting::waterDraw()||waterMaps!=7||
     !WebMaterials::stockWater(shader.getShaderTemplate().getName().getString()))return false;
  // Do not overwrite c52..56. The stock vertex stage still needs the
  // authored UV scale, camera-relative water origin and clip rectangle.
  memcpy(params,frame->water,2*sizeof(params[0]));
  memcpy(params[2],frame->water[4],sizeof(params[0]));
  memcpy(params+3,frame->waves,5*sizeof(params[0]));
  values=params[0];rows=8;
 }else{
  if(!(frame->features&WebLighting::Probes))return false;
  values=Lighting::probe();rows=3;
  if(!WebMaterials::validProbe(values))return false;
 }
 if(!pair.materialAttempted){
  pair.materialAttempted=true;
  swg_program_sampler_cubes(pair.cubes);swg_program_sampler_volumes(0);
  Untested const untested(pair.p->m_alphaTestEnable);
  pair.materialId=swg_material_link(vertex.m_fileName.getString(),vertex.m_text,vertex.m_textLength,
                                   pixel.m_fileName.getString(),ps.data,ps.length,pair.materialKey);
 }
 if(!pair.materialId)return false;
 GLuint const id=Instances::issue?swg_program_instanced(pair.materialId):pair.materialId;
 if(!id||!swg_material_bind(id,g.vs[0],g.ps[0],values,rows))return false;
 Lighting::mark(rows==8?WebLighting::Water:WebLighting::Probes);
 if(Instances::issue)Instances::ready=true;
 return true;
}
