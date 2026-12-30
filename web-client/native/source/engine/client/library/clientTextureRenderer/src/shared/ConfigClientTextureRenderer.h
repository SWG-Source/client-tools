// ======================================================================
//
// ConfigClientTextureRenderer.h
// Copyright 2002 Sony Online Entertainment, Inc.
// All Rights Reserved.
//
// ======================================================================

#ifndef INCLUDED_ConfigClientTextureRenderer_H
#define INCLUDED_ConfigClientTextureRenderer_H

//===================================================================

class ConfigClientTextureRenderer
{
public:

	static void         install();

	static bool         getDisableTextureBaking();
	static int          getBakedTextureMaxDimension();
	static bool         getLinearizePaletteDyes();

	/// Reads the keys that may change while the game runs. Called once per frame.
	static void         refresh();
	/// compositeScale=4: composed faces of up to 1024 with levels, sized by how large they are seen.
	static bool         getSizedComposites();
	static int          getLargeCompositeLimit();
};

//===================================================================

#endif
