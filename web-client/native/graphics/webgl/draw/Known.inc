// rememberedPictures, off: what unitState() and material() work out for a material and pass, kept until the material changes.
// [ClientGraphics] rememberedPictures: 0 off, 1 on, 2 check (both ways for every draw, differences are counted and named, the
// picture is made the old way).
//
// Kept is only what follows from the material's own lists, from names that never change (Texture, ShaderTemplate) and from
// settings. Every StaticShader::set... and updateAll end in Shader::update, which drops it. Everything else is asked again for
// every draw: the picture's card data (Texture::loadAgain exchanges it without telling the material), whether it is drawn to,
// its kind and number of sizes, global pictures, the program's declaration. So a freed picture cannot be bound: only the
// Texture is kept, and the material holds a reference to it.
namespace Web {
struct Known {
 enum{Units=8};
 struct Unit {
  void const*stage=nullptr;Texture const*file=nullptr;
  unsigned key=0,look=0,tag=0;unsigned char bit=0;bool regular=false;
 } unit[Units];
 float colour[28],scroll[4];bool coloured=false,moves=false;
};
namespace Knowing {
 static unsigned look=1;               // another number: other settings or another card
 static bool has=false;static float cap=0;
 static unsigned long long globalTags=0; // a bit for every tag that ever was global; one too many only costs time
 static unsigned char bitOf(unsigned tag){return static_cast<unsigned char>(tag*0x9E3779B1u>>26);}
 static void globalTag(unsigned tag){globalTags|=1ull<<bitOf(tag);}
 static struct{double asked,known,compared,differ,colours,coloursDiffer,global;}count={};
 static int how(){
  static int const &v=SwgLive::keep("rememberedPictures",ConfigFile::getKeyInt("ClientGraphics","rememberedPictures",0));
  static bool const said=std::fprintf(stderr,"SWG rememberedPictures %d\n",v)>0;(void)said;
  return v;
 }
 // For a tester, with 1 as well as 2: a line at 1000, 8000, 64000 ... asked units. Never reached with 0.
 static double units=0,remembered=0,nextLine=1000;
 static void saw(bool again){
  units++;if(again)remembered++;
  if(units>=nextLine){nextLine*=8;std::fprintf(stderr,"SWG rememberedPictures: %.0f of %.0f units remembered\n",remembered,units);}
 }
 static bool regular(Texture const&t){return !t.isRenderTarget()&&!t.isCubeMap()&&!t.isVolumeMap()&&t.getMipmapLevelCount()>=2;}
 static void tell(){
  std::fprintf(stderr,"SWG remembered pictures: asked %.0f (global %.0f) known %.0f compared %.0f DIFFER %.0f, colours %.0f DIFFER %.0f\n",
   count.asked,count.global,count.known,count.compared,count.differ,count.colours,count.coloursDiffer);
 }
 static void differs(double&n,char const*what,char const*shader,char const*picture){
  if(++n<=40)std::fprintf(stderr,"SWG remembered pictures: %s of %s is not what was remembered (%s)\n",what,shader,picture?picture:"-");
 }
}
}
extern "C" EMSCRIPTEN_KEEPALIVE double swg_remembered_pictures(int what){return what?Web::Knowing::units:Web::Knowing::remembered;}
