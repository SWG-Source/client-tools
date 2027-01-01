  bool ui=!strcmp(vn,"vertex_program/ui.vsh")&&!strcmp(pn,"pixel_program/ui.psh");
  bool sprite=!strcmp(vn,"vertex_program/a_colorvertex.vsh")&&!strcmp(pn,"pixel_program/a_modulate.psh");
  bool surface=!strcmp(vn,"vertex_program/c_simple.vsh")&&!strcmp(pn,"pixel_program/a_simple.psh");
  if(ui||sprite||surface){
   float V[68*4]={},P[32*4]={};
   for(int j=0;j<4;j++)V[j*4+j]=V[16+j*4+j]=1.f;
   for(int i=0;i<5;i++)V[(i==0?26:27+i*3)*4]=1.f;
   V[36]=.25f;V[37]=-.25f;V[38]=-1;V[39]=1;P[11]=.5f;
   for(int j=0;j<4;j++)V[64+j]=1;
   swg_program_tests(0,0,0,0);swg_program_target(0);swg_program_opacity(1);
   GLuint texture,buffer;glGenTextures(1,&texture);glGenBuffers(1,&buffer);
   glActiveTexture(GL_TEXTURE0);glBindTexture(GL_TEXTURE_2D,texture);
   glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
   glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
   unsigned char packed[8]={24,36,64,255,200,140,80,160};
   glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA8,2,1,0,GL_RGBA,GL_UNSIGNED_BYTE,packed);
   glBindBuffer(GL_ARRAY_BUFFER,buffer);
   glVertexAttribPointer(0,3,GL_FLOAT,GL_FALSE,0,nullptr);glEnableVertexAttribArray(0);
   glVertexAttrib3f(1,0,1,0);glVertexAttrib4f(2,.25,.5,1,.75);glVertexAttrib2f(4,.75,.5);
   glDisable(GL_DITHER);glClearColor(0,0,0,1);
   // D3D pixel center (0,0) is half a pixel from the screen edge.
   const float screen[]={-.5f,-.5f,0,15.5f,-.5f,0,-.5f,15.5f,0};
   const float model[]={-1,-1,.5,3,-1,.5,-1,3,.5};
   glBufferData(GL_ARRAY_BUFFER,sizeof model,ui?screen:model,GL_STATIC_DRAW);
   MUST(swg_program_bind(id,V,68,P,32));
   glClear(GL_COLOR_BUFFER_BIT);glDrawArrays(GL_TRIANGLES,0,3);
   unsigned char rgba[4];glReadPixels(4,3,1,1,GL_RGBA,GL_UNSIGNED_BYTE,rgba);MUST(!glGetError());
   int expected[4]={200,70,20,sprite?60:ui?120:128};
   for(int k=0;k<4;k++){
    int delta=abs(int(rgba[k])-expected[k]);if(delta>1){char err[200];snprintf(err,sizeof err,"FAIL %s k%d measured %d expected %d",pn,k,int(rgba[k]),expected[k]);result(err);return 1;}
    errsum+=delta;
   }
   glDisableVertexAttribArray(0);glDeleteTextures(1,&texture);glDeleteBuffers(1,&buffer);sentinels++;
  }
