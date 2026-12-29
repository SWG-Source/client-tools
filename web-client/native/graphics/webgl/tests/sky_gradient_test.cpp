// Synthetic input only. No game data, graphics card or GL context required.
#include "../program/SkyGradient.h"
#include <cassert>
#include <cstdio>
#include <string>

int main(){
 char const*vs="vertex_program/gradient_sky.vsh";
 char const*ps="pixel_program/gradient_sky.psh";
 uint64_t const known=0x488d2a2be2751a6dULL;
 assert(SkyGradient::matches(vs,ps,32,known));
 assert(!SkyGradient::matches(nullptr,ps,32,known));
 assert(!SkyGradient::matches(vs,nullptr,32,known));
 assert(!SkyGradient::matches("vertex_program/unrelated.vsh",ps,32,known));
 assert(!SkyGradient::matches(vs,"other/gradient_sky.psh",32,known));
 assert(!SkyGradient::matches(vs,ps,28,known));
 assert(!SkyGradient::matches(vs,ps,32,known+1));
 unsigned char const replacement[32]={};
 assert(!SkyGradient::identify(vs,ps,replacement,sizeof replacement));
 assert(!SkyGradient::identify(vs,ps,nullptr,sizeof replacement));

 // A synthetic shader model 2.0 constant-colour program. The input has
 // none of the sky shader's resources. Feed it directly to the pixel stage
 // to exercise the exact translator suffix independently of recognition.
 unsigned char const words[]={
  0,2,255,255, 1,0,0,2, 0,8,15,128, 0,0,228,160, 255,255,0,0
 };
 SwgGLSL stock,variant,unknown;
 assert(swg_convert_ps(stock,words,sizeof words));
 assert(swg_convert_ps(variant,words,sizeof words));
 std::string const original(stock.bytes,stock.used);
 assert(original.back()=='}'&&original.find("color.rgb+=")==std::string::npos);
 assert(original==std::string(variant.bytes,variant.used));
 assert(SkyGradient::apply(variant));
 std::string const changed(variant.bytes,variant.used);
 assert(changed.compare(0,original.size()-1,original,0,original.size()-1)==0);
 assert(changed.find("color.rgb+=")!=std::string::npos);
 assert(changed.find("floor(gl_FragCoord.xy)")!=std::string::npos);
 assert(changed.find("color.a",original.size()-1)==std::string::npos);
 assert(changed.find("discard",original.size()-1)==std::string::npos);
 assert(!SkyGradient::apply(variant));
 assert(changed==std::string(variant.bytes,variant.used));
 assert(unknown.emit("void main(){}"));
 assert(!SkyGradient::apply(unknown));
 assert(std::string(unknown.bytes,unknown.used)=="void main(){}");
 assert(std::string(stock.bytes,stock.used)==original);
 assert(std::fwrite(variant.bytes,1,variant.used,stdout)==variant.used);
}
