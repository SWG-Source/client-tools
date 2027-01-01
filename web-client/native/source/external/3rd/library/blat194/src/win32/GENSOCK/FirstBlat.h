// Emscripten platform layer (client-libraries worker). Natively gensock.cpp is compiled with /Yu"FirstBlat.h": its
// #include "FirstBlat.h" is satisfied by the precompiled header (blat.vcxproj has no include directories), so
// the file is never looked up. This forwarder supplies the same header to clang.
#include "../FirstBlat.h"
