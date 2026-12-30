  if(!strcmp(vn,"vertex_program/vertex_lava_heat_render.vsh")||!strcmp(vn,"vertex_program/vertex_heat_render.vsh")){
   bool lava=strstr(vn,"_lava_")!=nullptr;
   MUST(!strcmp(pn,lava?"pixel_program/3d_lava_heat_render.psh":"pixel_program/3d_heat_render.psh"));
   float V[68*4]={},P[32*4]={};
   for(int j=0;j<4;j++){V[4*4+j*5]=1.f;V[55*4+j]=-100.f;V[56*4+j]=100.f;}
   // Matrix-left mul(objectWorldMatrix,position), different than the ordinary vector-left path.
   // Translation comes from c7 components and t0.xy selects texel (1,3).
   V[7*4]=.75f;V[7*4+2]=1.75f;
   V[0]=200;V[3]=-150;V[5]=60;V[7]=-120;V[11]=50;V[15]=200;
   V[8*4+2]=35;
   GLuint tex,buf;glGenTextures(1,&tex);glGenBuffers(1,&buf);glActiveTexture(GL_TEXTURE0);glBindTexture(GL_TEXTURE_3D,tex);
   glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
   unsigned char src[512];
   auto val=[](int x,int y,int z){return 5+2*x+4*y+9*z;};
   for(int k=0;k<512;++k)src[k]=val(k%8,(k/8)%8,k/64);
   glPixelStorei(GL_UNPACK_ALIGNMENT,1);
   glTexImage3D(GL_TEXTURE_3D,0,GL_R8,8,8,8,0,GL_RED,GL_UNSIGNED_BYTE,src);
   glPixelStorei(GL_UNPACK_ALIGNMENT,4);
   glBindBuffer(GL_ARRAY_BUFFER,buf);glVertexAttribPointer(0,3,GL_FLOAT,GL_FALSE,0,nullptr);glEnableVertexAttribArray(0);
   glDisable(GL_DITHER);glClearColor(0,0,0,1);
   float model[]={-1,-8,0,3,-8,0,-1,20,0};
   glBufferData(GL_ARRAY_BUFFER,sizeof model,model,GL_STATIC_DRAW);
   swg_program_tests(0,0,0,0);swg_program_target(0);swg_program_opacity(1);
   for(int j=0;j<4;++j){
    int z=j==0?5:j==1?7:2;
    V[52*4+1]=(1.f+(float(z)+.5f)/8.f)*(lava?2.f:10.f);
    if(j==3){if(lava)V[8*4+2]=140;else V[11]=160;}
    MUST(swg_program_bind(id,V,68,P,32));
    glClear(GL_COLOR_BUFFER_BIT);glDrawArrays(GL_TRIANGLES,0,3);
    unsigned char rgba[4];glReadPixels(4,3,1,1,GL_RGBA,GL_UNSIGNED_BYTE,rgba);MUST(!glGetError());
    int expect[4]={val(z,3,1)+128,val(1,3,z),val(3,1,z),0};
    for(int k=0;k<4;k++){
     int value=j==3?(k==3?255:0):expect[k];
     int delta=abs(int(rgba[k])-value);
     if(delta>(j==3||k?0:1)){char err[200];snprintf(err,sizeof err,"FAIL heat lava=%d step=%d k%d measured %d expected %d",lava,j,k,int(rgba[k]),value);result(err);return 1;}
     if(j!=3&&!k)delta=0; // .5 LSB, either rounding direction is exact.
     errsum+=delta;
    }
    sentinels++;
   }
   glDisableVertexAttribArray(0);glDeleteTextures(1,&tex);glDeleteBuffers(1,&buf);
  }
