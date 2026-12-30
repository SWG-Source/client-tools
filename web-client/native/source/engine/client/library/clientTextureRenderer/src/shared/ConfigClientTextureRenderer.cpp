// ======================================================================
//
// ConfigClientTextureRenderer.cpp
// Copyright 2002 Sony Online Entertainment, Inc.
// All Rights Reserved.
//
// ======================================================================

#include "clientTextureRenderer/FirstClientTextureRenderer.h"
#include "clientTextureRenderer/ConfigClientTextureRenderer.h"

#include "sharedFoundation/ConfigFile.h"

//===================================================================

namespace
{
	bool  s_disableTextureBaking;
	int   s_bakedTextureMaxDimension = 2048;
	bool  s_linearizePaletteDyes = false;
	bool  s_sizedComposites = false;
	int   s_largeCompositeLimit = 8;

	int sanitizeBakedTextureMaxDimension(int value)
	{
		if (value < 256)
			return 256;
		if (value > 4096)
			return 4096;

		int powerOfTwo = 256;
		while ((powerOfTwo << 1) <= value)
			powerOfTwo <<= 1;

		return powerOfTwo;
	}
}

//===================================================================

#define KEY_BOOL(a,b)     (s_ ## a = ConfigFile::getKeyBool("ClientTextureRenderer", #a, b))
// #define REGISTER_BOOL(a)   DebugFlags::registerFlag(s_ ## a, "ClientAnimation", #a)
#define KEY_INT(a,b)      (s_ ## a = ConfigFile::getKeyInt("ClientTextureRenderer", #a, b))
// #define KEY_FLOAT(a,b)  (s_ ## a = ConfigFile::getKeyFloat("ClientAnimation", #a, b))
// #define KEY_STRING(a,b) (s_ ## a = ConfigFile::getKeyString("ClientAnimation", #a, b))

//===================================================================

void ConfigClientTextureRenderer::install(void)
{
	KEY_BOOL(disableTextureBaking, false);
	KEY_INT(bakedTextureMaxDimension, 2048);
	s_bakedTextureMaxDimension = sanitizeBakedTextureMaxDimension(s_bakedTextureMaxDimension);
	KEY_BOOL(linearizePaletteDyes, false);
	refresh();
}

// ----------------------------------------------------------------------

void ConfigClientTextureRenderer::refresh()
{
	s_sizedComposites = ConfigFile::getKeyInt("ClientTextureRenderer", "compositeScale", 1) == 4;
	if (s_sizedComposites)
	{
		int const limit = ConfigFile::getKeyInt("ClientTextureRenderer", "largeCompositeLimit", 8);
		s_largeCompositeLimit = limit < 0 ? 0 : limit > 64 ? 64 : limit;
	}
}

// ----------------------------------------------------------------------

bool ConfigClientTextureRenderer::getSizedComposites()
{
	return s_sizedComposites;
}

// ----------------------------------------------------------------------

int ConfigClientTextureRenderer::getLargeCompositeLimit()
{
	return s_largeCompositeLimit;
}

// ----------------------------------------------------------------------

bool ConfigClientTextureRenderer::getDisableTextureBaking()
{
	return s_disableTextureBaking;
}

// ----------------------------------------------------------------------

int ConfigClientTextureRenderer::getBakedTextureMaxDimension()
{
	return s_bakedTextureMaxDimension;
}

// ----------------------------------------------------------------------

bool ConfigClientTextureRenderer::getLinearizePaletteDyes()
{
	return s_linearizePaletteDyes;
}

//===================================================================
