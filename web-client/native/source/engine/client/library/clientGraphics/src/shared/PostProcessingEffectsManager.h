// ======================================================================
//
// PostProcessingEffectsManager.h
// Copyright 2004, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// Upgraded for SWG Next-Gen HDR (TF_ABGR_16F) & SM 3.0 post-processing stack.
// Runs strictly pre-UI between preSceneRender() and postSceneRender().
//
// ======================================================================

#ifndef INCLUDED_PostProcessingEffectsManager_H
#define INCLUDED_PostProcessingEffectsManager_H

// ======================================================================

#include "clientGraphics/Texture.def"

class Texture;
class StaticShader;

//----------------------------------------------------------------------

class PostProcessingEffectsManager
{
public:

	enum TonemapOperator
	{
		TO_none   = 0,
		TO_aces   = 1,
		TO_filmic = 2,
		TO_agx    = 3
	};

	enum AntiAliasMode
	{
		AAM_off  = 0,
		AAM_fxaa = 1,
		AAM_smaa = 2
	};

	static void install();
	static void reloadConfig();

	static bool isSupported();
	static bool isSm30Supported();
	static bool isEnabled();
	static void setEnabled(bool enabled);

	static void preSceneRender();
	static void postSceneRender();

	static Texture * getPrimaryBuffer();
	static Texture * getSecondaryBuffer();
	static Texture * getTertiaryBuffer();
	static Texture * getHalfResBuffer();
	static Texture * getAutoExposureBuffer();

	static StaticShader * getHeatCompositingShader();

	static void swapBuffers();

	static void setAntialiasEnabled(bool enabled);
	static bool getAntialiasEnabled();

	// HDR & [ClientGraphics/PostProcessing] configuration accessors
	static bool            isHdrEnabled();
	static void            setHdrEnabled(bool enabled);
	static bool            isHdrActive();
	static TextureFormat   getBufferFormat();

	static TonemapOperator getTonemapOperator();
	static void            setTonemapOperator(TonemapOperator op);

	static float           getExposureEV();
	static void            setExposureEV(float ev);

	static bool            isAutoExposureEnabled();
	static void            setAutoExposureEnabled(bool enabled);

	static char const *    getLutTextureName();

	static bool            isBloomEnabled();
	static void            setBloomEnabled(bool enabled);
	static float           getBloomIntensity();
	static void            setBloomIntensity(float intensity);
	static bool            isAnamorphicEnabled();
	static void            setAnamorphicEnabled(bool enabled);

	static AntiAliasMode   getAntiAliasMode();
	static void            setAntiAliasMode(AntiAliasMode mode);

	static bool            isDofEnabled();
	static void            setDofEnabled(bool enabled);
	static float           getDofFocusDist();
	static void            setDofFocusDist(float dist);
	static float           getDofFStop();
	static void            setDofFStop(float fStop);

	static bool            isCasEnabled();
	static void            setCasEnabled(bool enabled);
	static float           getCasStrength();
	static void            setCasStrength(float strength);

	static float           getVignetteStrength();
	static void            setVignetteStrength(float strength);

	static float           getWhiteBalanceKelvin();
	static void            setWhiteBalanceKelvin(float kelvin);

	static float           getFilmGrain();
	static void            setFilmGrain(float grain);

	static float           getChromaticAberration();
	static void            setChromaticAberration(float strength);

private:

	static void remove();

	static void enable();
	static void disable();

	PostProcessingEffectsManager();
	PostProcessingEffectsManager(PostProcessingEffectsManager const &);
	~PostProcessingEffectsManager();
};

// ======================================================================

#endif
