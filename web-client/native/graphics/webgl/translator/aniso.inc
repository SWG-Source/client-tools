  if(!strcmp(vn,"vertex_program/a_specmap_aniso_vs20_nodot3.vsh")&&!strcmp(pn,"pixel_program/a_specmap_aniso_ps20_nodot3.psh")){
   // Only LKUP contributes. The D3DX9 legacy compiler's two v3.x reads
   // choose X and Y of a controlled 16x16 grid. An ordinary xyz dot differs.
   float V[68*4]={},P[32*4]={};
   for(int j=0;j<4;j++)V[j*5]=V[16+j*5]=1;
   V[40*4+2]=65536.f; V[41*4]=.8f; V[41*4+1]=.6f;
   P[11]=.75f;P[7]=1.f;
   GLuint maps[3],buf;
   glGenTextures(3,maps);glGenBuffers(1,&buf);
   unsigned char table[16*16*4];
   for(int p=0;p<256;++p){table[4*p]=p%16*16;table[4*p+1]=p/16*16;table[4*p+2]=p;table[4*p+3]=255;}
   unsigned char white[4]={255,255,255,255},black[4]={0,0,0,0};
   for(int k=0;k<3;++k){
    glActiveTexture(GL_TEXTURE0+k);glBindTexture(GL_TEXTURE_2D,maps[k]);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    int side=k==2?16:1;glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA8,side,side,0,GL_RGBA,GL_UNSIGNED_BYTE,k==2?table:k==1?black:white);
   }
   glBindBuffer(GL_ARRAY_BUFFER,buf);glVertexAttribPointer(0,3,GL_FLOAT,GL_FALSE,0,nullptr);glEnableVertexAttribArray(0);
   glDisable(GL_DITHER);glClearColor(0,0,0,1);
   float model[]={-1,-1,.5f,3,-1,.5f,-1,3,.5f};
   glBufferData(GL_ARRAY_BUFFER,sizeof model,model,GL_STATIC_DRAW);
   swg_program_tests(0,0,0,0);swg_program_target(0);swg_program_opacity(1);
   const float normalX[]={-.20f,0.f,.29f,.46f,.55f,.29f};
   for(int j=0;j<6;j++){
    const float x=normalX[j],y=sqrtf(1.f-x*x)*(j==5?-1.f:1.f);
    glVertexAttrib3f(1,x,y,0);
    MUST(swg_program_bind(id,V,68,P,32));
    glClear(GL_COLOR_BUFFER_BIT);glDrawArrays(GL_TRIANGLES,0,3);
    unsigned char rgba[4];glReadPixels(4,3,1,1,GL_RGBA,GL_UNSIGNED_BYTE,rgba);MUST(!glGetError());
    int ix=int(fmaxf(0.f,x)*1.4f*16.f);
    int iy=int(fmaxf(0.f,x)*2.4f/sqrtf(2.f)*16.f);
    for(int c=0;c<4;c++){
      int value=c==3?191:table[4*(iy*16+ix)+c];
      if(value!=rgba[c]){char err[170];snprintf(err,sizeof err,"FAIL anisotropic %d channel%d=%d expected %d",j,c,int(rgba[c]),value);result(err);return 1;}
    }
    sentinels++;
   }
   glDisableVertexAttribArray(0);glDeleteTextures(3,maps);glDeleteBuffers(1,&buf);
  }
