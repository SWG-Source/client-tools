#pragma once
#include "sharedFile/Iff.h"
struct TreeFile { static bool exists (char const * f) { return g_saved.count (f)!=0; } };
