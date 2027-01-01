// Emscripten platform layer (client-libraries worker): native TU src/win32/libEverQuestTCG.cpp compiled unchanged
// (libEverQuestTCG.vcxproj defines WIN32;_MBCS;ENABLE_TCG). It loads the TCG DLL with LoadLibraryEx at run time;
// in the browser that load fails, as on a machine without the TCG client installed.
#include "../win32/libEverQuestTCG.cpp"
