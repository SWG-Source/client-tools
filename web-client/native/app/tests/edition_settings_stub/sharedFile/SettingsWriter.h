#pragma once
#include "sharedFile/Iff.h"
struct SettingsWriter { static void flush () {} static bool write (char const * f, Saved const * s, int, bool) { g_saved[f]=*s; return true; } };
