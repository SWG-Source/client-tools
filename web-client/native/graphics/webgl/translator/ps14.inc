  if(strstr(pn,"/a_lava_")){
   bool masked=strstr(pn,"_alpha_");
   const int slot=!legacyVolume?-1:(masked?1:0);
   GLint t=-1;
   for(GLuint i=0;i<16;i++){
    char name[16]={};GLsizei len=0;GLint count=0;GLenum type=0;
    GLint nUniform;glGetProgramiv(id,GL_ACTIVE_UNIFORMS,&nUniform);
    if(i>=GLuint(nUniform))break;
    glGetActiveUniform(id,i,sizeof name,&len,&count,&type,name);
    if(type==GL_SAMPLER_3D){MUST(t<0);glGetUniformiv(id,glGetUniformLocation(id,name),&t);}
   }
   if(t!=slot){char err[200];snprintf(err,sizeof err,"FAIL %s %s sampler %d expected %d",vn,pn,t,slot);result(err);return 1;}
  }
  if(legacyVolume&&(!strcmp(vn,"vertex_program/a_lava_vs11.vsh")||!strcmp(vn,"vertex_program/a_lava_alpha_vs11.vsh"))){
   bool masked=strstr(pn,"_alpha_");
   int slot=masked?1:0;
   float V[68*4]={},P[32*4]={};
   for(int j=0;j<4;j++){V[j*5]=1.f;V[4*4+j*5]=1.f;}
   V[48*4]=1;P[7*4]=1;P[2*4+3]=.75f;
   auto noise=reinterpret_cast<const unsigned char*>(buffer);
   auto lookup=noise+128*128*128;
   GLuint tex[3],buf;glGenTextures(3,tex);glGenBuffers(1,&buf);
   unsigned char main[4]={1,23,55,152};
   for(int k=0;k<2+slot;k++){
    GLuint type=k==slot?GL_TEXTURE_3D:GL_TEXTURE_2D;
    glActiveTexture(GL_TEXTURE0+k);glBindTexture(type,tex[k]);
    glTexParameteri(type,GL_TEXTURE_MIN_FILTER,GL_NEAREST);glTexParameteri(type,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
    glTexParameteri(type,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);glTexParameteri(type,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    if(k==slot)glTexImage3D(type,0,GL_R8,128,128,128,0,GL_RED,GL_UNSIGNED_BYTE,noise);
    else if(k<slot)glTexImage2D(type,0,GL_RGBA8,1,1,0,GL_RGBA,GL_UNSIGNED_BYTE,main);
    else glTexImage2D(type,0,GL_RGBA8,1024,4,0,GL_RGBA,GL_UNSIGNED_BYTE,lookup);
   }
   glBindBuffer(GL_ARRAY_BUFFER,buf);glVertexAttribPointer(0,3,GL_FLOAT,GL_FALSE,0,nullptr);glEnableVertexAttribArray(0);
   glDisable(GL_DITHER);glClearColor(0,0,0,1);
   float model[]={-1,-1,.5f,3,-1,.5f,-1,3,.5f};
   glBufferData(GL_ARRAY_BUFFER,sizeof model,model,GL_STATIC_DRAW);
   swg_program_tests(0,0,0,0);swg_program_target(0);swg_program_opacity(1);
   int changed=0,last=-1;
   for(int j=0;j<6;++j){
    int x=53,y=71,z=4+j*21;
    P[7]=j==0?0.f:j==1?-.5f:1.f;P[20]=j==0?0.f:1.f;
    V[56]=(x+.5f)/128.f;V[57]=(y+.5f)/128.f;V[58]=(z+.5f)/128.f;
    MUST(swg_program_bind(id,V,68,P,32));
    glClear(GL_COLOR_BUFFER_BIT);glDrawArrays(GL_TRIANGLES,0,3);
    unsigned char rgba[4];glReadPixels(4,3,1,1,GL_RGBA,GL_UNSIGNED_BYTE,rgba);MUST(!glGetError());
    int index=noise[(z*128+y)*128+x];
    auto expected=lookup+4*((index*4/255<4?index*4/255:3)*1024+(index*1024/255<1024?index*1024/255:1023));
    int now=rgba[0]*65536+rgba[1]*256+rgba[2];changed+=j&&last!=now;last=now;
    for(int k=0;k<4;k++){
     int value=k==3?(masked?114:j==0?0:j==1?int(expected[3]):191):expected[k];
     if(value!=rgba[k]){char err[200];snprintf(err,sizeof err,"FAIL phase masked=%d slice=%d k%d measured %d expected %d",masked,z,k,int(rgba[k]),value);result(err);return 1;}
    }
    sentinels++;
   }
   MUST(changed>=2);
   glDisableVertexAttribArray(0);glDeleteTextures(3,tex);glDeleteBuffers(1,&buf);
   swg_program_sampler_cubes(1u<<slot);MUST(!swg_program_link(vn,v,l[2],pn,f,l[3]));neg++;
   swg_program_sampler_cubes(0);swg_program_sampler_volumes(0x10000);MUST(!swg_program_link(vn,v,l[2],pn,f,l[3]));neg++;
   swg_program_sampler_volumes(0);
  }
