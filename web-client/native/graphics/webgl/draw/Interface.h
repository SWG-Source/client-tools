#pragma once
#include "clientGraphics/FirstClientGraphics.h"
#include <vector>
#include <map>
#include <GLES3/gl3.h>
#include <emscripten/html5.h>
#include "sharedFoundation/WasmWin32Types.h"
#include "clientGraphics/Gl_dll.def"
#include "clientGraphics/DynamicVertexBuffer.h"
#include "clientGraphics/StaticVertexBuffer.h"
#include "clientGraphics/DynamicIndexBuffer.h"
#include "clientGraphics/StaticIndexBuffer.h"
#include "clientGraphics/VertexBufferVector.h"
#include "clientGraphics/VertexBufferDescriptor.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/StaticShader.h"
#include "clientGraphics/ShaderImplementation.h"
#include "sharedMath/Transform.h"
#include "sharedMath/VectorRgba.h"
#include "sharedMath/PackedArgb.h"
#include "clientGraphics/ShaderEffect.h"
#include "clientGraphics/Material.h"
#include "clientGraphics/Light.h"
#include "sharedMath/VectorArgb.h"
#include "SwgProgram.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
static_assert(sizeof(Gl_api)==119*sizeof(void*) && sizeof(Gl_install)==(sizeof(void*)==8?56:44) && sizeof(Index)==2,"master production GL ABI");
static_assert(sizeof(void*)==4 || sizeof(void*)==8,"WASM pointer width");
static_assert(sizeof(uint32)==4 && sizeof(DWORD)==4 && sizeof(WORD)==2 && sizeof(HWND)==sizeof(void*) && sizeof(bool)==1,"Win32 graphics scalar widths");
static_assert(__builtin_offsetof(Gl_install,width)==sizeof(void*) &&
              __builtin_offsetof(Gl_install,windowed)==sizeof(void*)+24 &&
              __builtin_offsetof(Gl_install,windowX)==sizeof(void*)+28 &&
              __builtin_offsetof(Gl_install,windowedModeChanged)==(sizeof(void*)==8?48:40),"Gl_install layout");
extern "C" Gl_api const *GetApi();
extern "C" unsigned swg_gl_errors();
extern "C" char const* swg_gl_error();
extern "C" unsigned swg_gl_draws();
extern "C" unsigned swg_gl_triangles();
extern "C" void swg_gl_reset_diagnostics();
