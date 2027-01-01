#pragma once
// The scene is authoritative. The page cannot infer a planet from the login,
// the last selected character, a saved position or the name of a texture.
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
#include <emscripten.h>
#include <string.h>

extern "C" EMSCRIPTEN_KEEPALIVE int swg_shared_gpu_abi() { return 1; }

extern "C" void swg_gpu_scene(char const *planet) {
 SwgSharedCommands::sync([&]{
  EM_ASM({
   var s = Module['SWG_SHARED_GPU'];
   if (s) s.setPlanet(UTF8ToString($0));
  },planet);
 });
}

namespace SwgSharedGpu {
// The owner is the named VFS appearance passed by MeshAppearanceTemplate.
// Do not retain the path or send it to the page. Nested reads restore their
// caller's decision on scope exit. Missing engine hooks default to private.
static thread_local bool readingMesh = false;
inline bool gameMesh(char const *name) {
 if (!name || strncmp(name,"appearance/",11)) return false;
 char const *p = name+11;
 if (!strncmp(p,"mesh/",5)) p += 5;
 size_t const n = strlen(p);
 return n > 4 && !strcmp(p+n-4,".msh") && !strchr(p,'/') &&
  !strchr(p,'\\') && !strchr(p,':') && !strstr(p,"..");
}
extern "C" int swg_gpu_mesh_scope(char const *owner, int restore) {
 int const prior = readingMesh;
 readingMesh = restore < 0 ? gameMesh(owner) : restore != 0;
 return prior;
}

// Only fixed data loaded from game files can enter the shared store. A
// render target, a baked character texture or a mutable map stays private.
inline bool gameTexture(char const *name) {
 if (!name || strncmp(name,"texture/",8)) return false;
 size_t const n = strlen(name);
 if (n <= 12 || strcmp(name+n-4, ".dds")) return false;
 char const *p = name+8;
 return !strchr(p,'/') && !strchr(p,'\\') && !strstr(p,"..") &&
  strncmp(p,"ui_",3) && strncmp(p,"hud_",4) && strncmp(p,"font_",5) &&
  strncmp(p,"icon_",5) && strncmp(p,"portrait_",9) && strncmp(p,"cursor_",7);
}
inline void pageMark(bool texture) {
 EM_ASM({ GLctx['swgMarkStatic']($0 ? 'texture' : 'buffer'); }, int(texture));
}
inline void mark(bool texture) {
 // The next upload must follow the mark in the same client's GL stream.
 // A scalar command preserves this order without an extra page round trip.
 SwgSharedCommands::Detail::Deferred<decltype(&pageMark)>::call<&pageMark>(texture);
}
}
#endif
