 bool legacy(const unsigned char*p,size_t n,int version){
  const bool phase=version==0xffff0104u;
  const unsigned max=phase?6:4;
  struct Inst{U token,args[5];int len;};
  Inst inst[100]={};int count=0;
  bool end=false,seenPhase=false;
  legacyMode=true;
  for(size_t pos=4;pos<n;){
   U token=little(p+pos);pos+=4;
   if(token==65535){end=true;if(pos!=n)return out.reject("invalid tail");break;}
   if((token&65535)==65534){
    size_t len=4*(token>>16&32767);if(pos+len>n)return out.reject("bad comment");pos+=len;continue;
   }
   if(token==65533){if(!phase||seenPhase)return out.reject("phase");seenPhase=true;continue;}
   if(token&0xbfff0000u||count>=100)return out.reject("legacy budget or token");
   Inst& r=inst[count++];r.token=token;
   int op=token&65535;
   int need=op==81?5:(op==66||op==64)?(phase?2:1):op==65?1:(op==1||op==71||op==72||op==73||op==77)?2:(op==2||op==3||op==5||op==8)?3:(op==4||op==18||op==80||op==88)?4:-1;
   if(need<0||pos+4*need>n)return out.reject("legacy opcode %d",op);
   for(int j=0;j<need;j++,pos+=4)r.args[j]=little(p+pos);
   r.len=need;
   int dest=reg(r.args[0]);
   if(op==66||op==72||op==77){
    if(unsigned(dest)>=max)return out.reject("sampler index");
    if((out.volumes>>dest)&1){
     if(op!=66)return out.reject("volume address must use texld");
     out.samplers[dest]=4;
    }else out.samplers[dest]=op==77||((out.cubes>>dest)&1)?3:2;
   }
  }
  if(!end||!count)return out.reject("legacy no end");
  header();
  for(unsigned i=0;i<max;i++)if(out.samplers[i])out.emit("uniform highp sampler%s s%d;\n",out.samplers[i]==4?"3D":out.samplers[i]==3?"Cube":"2D",i);
  for(int i=0;i<count;i++)if((inst[i].token&65535)==81&&!step(81,inst[i].args,5))return false;
  init();out.emit("vec4 pairA=vec4(0.),pairB=vec4(0.),scratch=vec4(0.);\n");
  for(unsigned i=0;i<max;i++)out.emit("vec4 a%d=t%d;\n",i,i);
  char pending[40]={}; int pad=0;
  for(int i=0;i<count;i++){
   Inst& r=inst[i];U *a=r.args;U op=r.token&65535;
   if(op==81)continue;
   int dest=reg(a[0]);bool second=r.token&0x40000000,first=i+1<count&&(inst[i+1].token&0x40000000);
   if((first&&second)||second!=bool(*pending))return out.reject("co-issue sequence");
   if(op==64||op==66||op==71||op==72||op==73||op==77){
    if(phase&&type(a[0])==0&&!dest&&op==66)output=true;
    if(first||second||unsigned(dest)>=max||type(a[0])!=(phase?0:3))return out.reject("texture op");
    if(!phase)out.reads|=1u<<dest;
    char rhs[40]={};
    if(r.len==2){
     if(type(a[1])!=0&&type(a[1])!=3)return out.reject("texture source");
     if(!src(a[1],rhs))return false;
    }else snprintf(rhs,sizeof rhs,"t%d",dest);
    if(op==71||op==73){
     if(pad>=2)return out.reject("texture dot count");
     out.emit("scratch.%c=dot(t%d.xyz,%s.xyz);\n","xy"[pad++],dest,rhs);continue;
    }
    if(op==72||op==77){
     if(pad!=(op==72?1:2))return out.reject("unpaired dot");
     out.emit("scratch.%c=dot(t%d.xyz,%s.xyz);\n","xyz"[pad],dest,rhs);
     pad=0;strcpy(rhs,"scratch");
    }
    if(op==64){
     if(phase)out.emit("r%d.xyz=%s.xyz;\n",dest,rhs);
     else out.emit("a%d=clamp(t%d,0.,1.);\n",dest,dest);
    }else{
     out.emit("%c%d=texture(s%d,%s.%s);\n",phase?'r':'a',dest,dest,rhs,out.samplers[dest]!=2?"xyz":"xy");
    }
    continue;
   }
   if(!((type(a[0])==0&&dest<6)||(type(a[0])==3&&dest<4&&!phase)))return out.reject("bad legacy destination %u %08x",op,a[0]);
   if(type(a[0])==0&&dest==0&&op!=65)output=true;
   char prev[40];strcpy(prev,pending);
   issue=first?1:second?2:0;
   if(!step(op,r.args,r.len))return false;
   if(!first&&!second&&type(a[0])==3&&(a[0]>>16&15)==15)assigned|=1u<<dest;
   if(first)strcpy(pending,assign);
   if(second){
    out.emit("%s=pairA.%s;%s=pairB.%s;\n",prev,strchr(prev,'.')+1,assign,strchr(assign,'.')+1);
    *pending=0;
   }
  }
  if(pad||*pending||!output)return out.reject("legacy no output");
  out.emit("o=r0;\n");
  return finish();
 }
