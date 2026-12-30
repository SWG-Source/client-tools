// R5 CHARS-04 step 2, [ClientSkeletalAnimation] bendOnCard (default off): character parts bent by the vertex program.
// A part keeps its unbent vertices and its joints in buffers that never change; each picture only the poses are sent, once
// for each skeleton. Today's way stays the reference and the fallback, and it is chosen by itself:
//  - a part is first drawn the old way while the variants of all its programs are linked in the background, and changes
//    over between two pictures when every draw of the last one had its variant ready;
//  - a draw without one (new effect, fixed pipeline, no translation) bends on the processor at once and starts over.
// Included in Buffers.inc inside namespace Web.
struct Bend {
 DynamicVertexBufferBend ask={};
 Buffer*rest=nullptr;GLuint joints=0,pose=0;  // rest carries the vertex array of the part as well
 bool on=false,missing=false,chosen=false;int seen=0;
};
struct Pose {void const*key;unsigned revision;GLuint id;unsigned used;};
static std::vector<Pose> poses;static unsigned poseClock=0;static GLuint poseBound=0;
enum {BendJoints=128,BendPoses=512};
static bool ownLayouts();
static bool bendAllowed(){
 static bool const on=ConfigFile::getKeyBool("ClientSkeletalAnimation","bendOnCard",false)&&ownLayouts();
 return on;
}
static void bendReady(){ // before the first link, so that programs can be translated again
 static bool told=false;if(told)return;
 told=true;if(bendAllowed())swg_bend_enable(1,emscripten_webgl_enable_extension(g.handle,"KHR_parallel_shader_compile"));
}
static void dropBend(Bend*s){
 if(s->joints&&g.handle&&!g.lost)glDeleteBuffers(1,&s->joints);
 if(s->rest)s->rest->release();
 delete s;
}
static void dropPoses(bool gone){
 if(!gone)for(auto&p:poses)glDeleteBuffers(1,&p.id);
 poses.clear();poseBound=0;
}
// The three rows of every joint of one skeleton, sent when its pose is a new one.
static GLuint poseBuffer(DynamicVertexBufferBend const&a){
 ++poseClock;
 size_t i=0;while(i<poses.size()&&poses[i].key!=a.poseKey)++i;
 if(i==poses.size()){
  if(i>=BendPoses){i=0;for(size_t j=1;j<poses.size();j++)if(poses[j].used<poses[i].used)i=j;poses[i].key=a.poseKey;}
  else{GLuint id=0;glGenBuffers(1,&id);if(!id)return 0;poses.push_back(Pose{a.poseKey,0,id,0});}
  poses[i].revision=a.poseRevision+1;
 }
 Pose&p=poses[i];p.used=poseClock;
 if(p.revision!=a.poseRevision){
  static float rows[BendJoints*12]; // always the full size: the bound range may not be smaller than the block
  float const*m=a.joints;float*r=rows;
  for(int j=0;j<a.jointCount;j++,m+=16,r+=12)for(int k=0;k<3;k++){r[4*k]=m[k];r[4*k+1]=m[4+k];r[4*k+2]=m[8+k];r[4*k+3]=m[12+k];}
  glBindBuffer(GL_UNIFORM_BUFFER,p.id);glBufferData(GL_UNIFORM_BUFFER,sizeof rows,rows,GL_STREAM_DRAW);
  p.revision=a.poseRevision;
 }
 if(i){std::swap(poses[i],poses[i/2]);return poses[i/2].id;} // drawn ones gather at the front
 return p.id;
}
static bool bendRest(Buffer&b,Bend&s){
 int const n=s.ask.vertexCount;
 std::vector<unsigned char> vertices(size_t(n)*b.sz);std::vector<DynamicVertexBufferBend::Joints> joints(n);
 if(!s.ask.fill(s.ask.owner,&vertices[0],&joints[0]))return false;
 s.rest=new Buffer(b,n);glGenBuffers(1,&s.rest->id);glGenBuffers(1,&s.joints);
 if(!s.rest->id||!s.joints)return false;
 glBindBuffer(GL_ARRAY_BUFFER,s.rest->id);glBufferData(GL_ARRAY_BUFFER,GLsizeiptr(vertices.size()),&vertices[0],GL_STATIC_DRAW);
 glBindBuffer(GL_ARRAY_BUFFER,s.joints);glBufferData(GL_ARRAY_BUFFER,GLsizeiptr(joints.size()*sizeof joints[0]),&joints[0],GL_STATIC_DRAW);
 return true;
}
// The engine asks before each draw of a part. False: it bends and sends the vertices as always.
static bool bendAsk(Buffer&b,DynamicVertexBufferBend const&a){
 if(!bendAllowed()||b.locked||!g.handle||g.lost||a.jointCount<1||a.jointCount>BendJoints||a.vertexCount<1||
    b.d.offsetPosition<0||b.d.offsetNormal<0||b.d.offsetOoz>=0)return false;
 if(!b.bend)b.bend=new Bend;
 Bend&s=*b.bend;s.ask=a;
 bool const ready=s.seen&&!s.missing;
 s.seen=0;s.missing=false;s.on=false;
 if(!ready||(!s.joints&&!bendRest(b,s)))return false;
 s.pose=poseBuffer(a);if(!s.pose)return false;
 b.count=a.vertexCount;b.ready=true;s.on=true;return true;
}
// In setupShader: the program to use for a part, once its ordinary one is known.
static GLuint bendProgram(GLuint id,int const uvMap[8],int sets){
 Bend*const s=g.streams[0]?g.streams[0]->bend:nullptr;
 if(!s)return id;
 unsigned mask=0;for(int i=0;i<sets&&i<8;i++)if(s->ask.dot3Set>=0&&uvMap[i]==s->ask.dot3Set)mask|=1u<<i;
 GLuint const variant=swg_bend_program(id,mask);
 s->chosen=variant!=0;
 return s->on&&variant?variant:id;
}
static void bendUniforms(){
 Bend*const s=g.streams[0]?g.streams[0]->bend:nullptr;
 if(!s||!s->on||!s->chosen)return;
 swg_bend_rigid(s->ask.rigid?1:0);
 // slot 1: merged objects (OBJECTS 07) use slot 0
 if(poseBound!=s->pose){glBindBufferBase(GL_UNIFORM_BUFFER,1,s->pose);poseBound=s->pose;}
}
static void bendOnProcessor(Bend&s){s.missing=true;s.ask.processor(s.ask.owner);s.on=false;}
// Before setupShader. possible: an ordinary indexed draw from one stream.
static void bendBefore(Buffer&b,bool possible){
 Bend&s=*b.bend;s.chosen=false;
 if(!possible){s.missing=true;if(s.on)bendOnProcessor(s);}
}
// After it: the buffer to draw from.
static Buffer*bendAfter(Buffer&b){
 Bend&s=*b.bend;++s.seen;
 if(!s.chosen){s.missing=true;if(s.on)bendOnProcessor(s);}
 return s.on?s.rest:&b;
}
static void bendInputs(Buffer const&b){ // into the part's new vertex array
 using J=DynamicVertexBufferBend::Joints;
 glBindBuffer(GL_ARRAY_BUFFER,b.bend->joints);
 for(int i=13;i<16;i++)glEnableVertexAttribArray(i);
 glVertexAttribIPointer(13,4,GL_UNSIGNED_SHORT,sizeof(J),nullptr);
 glVertexAttribPointer(14,4,GL_FLOAT,GL_FALSE,sizeof(J),reinterpret_cast<void const*>(offsetof(J,weight)));
 glVertexAttribPointer(15,4,GL_FLOAT,GL_FALSE,sizeof(J),reinterpret_cast<void const*>(offsetof(J,weight)+16));
}
