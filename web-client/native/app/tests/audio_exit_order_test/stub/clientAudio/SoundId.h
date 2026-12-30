#pragma once
#include "../rec.h"
class SoundId { public: static void install() { rec("SoundId::install"); } static void remove() { rec("SoundId::remove"); } };
