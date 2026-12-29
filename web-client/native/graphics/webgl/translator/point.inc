  bool stars=!strcmp(vn,"vertex_program/stars.vsh")&&!strcmp(pn,"pixel_program/stars.psh");
  if(stars||sprite){
   float V[68*4]={},P[32*4]={};
   for(int j=0;j<4;j++){V[j*5]=V[16+j*5]=1;V[64+j]=1;}
   for(int k=0;k<5;k++)V[(k==0?26:27+k*3)*4]=1;
   P[11]=1;P[20]=.5f;P[21]=.25f;P[22]=1.f;P[23]=.5f;
   GLuint buf,tex=0;
   glGenBuffers(1,&buf);glBindBuffer(GL_ARRAY_BUFFER,buf);
   glVertexAttribPointer(0,3,GL_FLOAT,GL_FALSE,0,nullptr);glEnableVertexAttribArray(0);
   glVertexAttrib3f(1,0,0,1);
   glVertexAttrib2f(4,.25f,.25f);
   swg_program_tests(0,0,0,0);swg_program_opacity(1);
   glDisable(GL_DITHER);glClearColor(0,0,0,0);
   const unsigned char rgba[16]={24,40,56,100,90,15,60,130,55,75,95,150,42,67,212,178};
   const unsigned char tint[4]={100,40,80,60};
   if(stars){
    MUST(glGetUniformLocation(id,"s0")==-1);
    glVertexAttrib4f(2,80.f/255,160.f/255,200.f/255,120.f/255);
   }else{
    MUST(glGetUniformLocation(id,"s0")>=0);
    glVertexAttrib4f(2,1,1,1,1);glActiveTexture(GL_TEXTURE0);glGenTextures(1,&tex);glBindTexture(GL_TEXTURE_2D,tex);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA8,2,2,0,GL_RGBA,GL_UNSIGNED_BYTE,rgba);
   }
   float pos[]={-.125f,.125f,.5f};
   glBufferData(GL_ARRAY_BUFFER,sizeof(pos),pos,GL_STATIC_DRAW);
   for(int test=0;test<4;++test){
    const bool off=test==1,replace=test!=2;
    const int side=test==3?4:2;
    swg_program_target(off);swg_program_point(replace,float(side));
    MUST(swg_program_bind(id,V,68,P,32));
    glClear(GL_COLOR_BUFFER_BIT);glDrawArrays(GL_POINTS,0,1);
    unsigned char fb[8*8*4];glReadPixels(0,0,8,8,GL_RGBA,GL_UNSIGNED_BYTE,fb);MUST(!glGetError());
    for(int y=0;y<8;y++)for(int x=0;x<8;x++){
     bool hit=x>=4-side/2&&x<4+side/2&&y>=4-side/2&&y<4+side/2;
     int region=replace?int((off?y>=4:y<4))*2+int(x>=4):0;
     for(int k=0;k<4;k++){
      unsigned char got=fb[(y*8+x)*4+k];
      unsigned char wanted=hit?(stars?tint[k]:rgba[region*4+k]):0;
      if(got!=wanted){char err[180];snprintf(err,sizeof err,"FAIL points stars=%d test%d xy%d,%d c%d=%d expected %d",stars,test,x,y,k,got,wanted);result(err);return 1;}
     }
    }
    sentinels++;
   }
   swg_program_point(0,1);swg_program_target(0);
   if(tex)glDeleteTextures(1,&tex);
   glDisableVertexAttribArray(0);glDeleteBuffers(1,&buf);
  }
