// ======================================================================
//
// Bloom.h
// Copyright 2004, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// Upgraded for SWG Next-Gen HDR (TF_ABGR_16F) Dual-Kawase bloom + optional
// horizontal anamorphic streak.
//
// ======================================================================

#ifndef INCLUDED_Bloom_H
#define INCLUDED_Bloom_H

// ======================================================================

class Bloom
{
public:

	static void install();

	static bool isSupported();

	static bool isEnabled();
	static void setEnabled(bool enabled);

	static bool isHdrActive();
	static float getIntensity();
	static void setIntensity(float intensity);
	static bool isAnamorphicEnabled();
	static void setAnamorphicEnabled(bool enabled);

	static void preSceneRender();
	static void postSceneRender();

private:

	static void remove();

	static void enable();
	static void disable();

	Bloom();
	Bloom(Bloom const &);
	~Bloom();
};

// ======================================================================

#endif
