// ======================================================================
//
// ConfigClientSkeletalAnimation.h
// Copyright 2002 Sony Online Entertainment, Inc.
// All Rights Reserved.
//
// ======================================================================

#ifndef INCLUDED_ConfigClientSkeletalAnimation_H
#define INCLUDED_ConfigClientSkeletalAnimation_H

// ======================================================================

class ConfigClientSkeletalAnimation
{
public:

	static void  install();

	static int   getFreeShaderPrimitiveFrameCount();

	static float getNoRenderScreenFraction();
	/// Characters are drawn down to this diameter in pixels (0: getNoRenderScreenFraction() alone decides).
	static float getSmallestCharacterPixels();
	static float getNoSkinningScreenFraction();
	static float getBatchRenderScreenFraction();
	static float getHardSkinningScreenFraction();

	static float getLod3ScreenFraction();
	static float getLod2ScreenFraction();
	static float getLod1ScreenFraction();

	static float getTargetPitchClampDegrees();
	static float getLookAtYawClampDegrees();
	static float getMaxHeadTurnSpeed();

	static int   getMissingLodWarningThreshold();

	static bool  getAllowSameTrackTrumping();
	static bool  getLogSameTrackTrumping();

	static bool  getLogStateTraversal();
	static bool  getLogActionSelection();
	static bool  getLogAnimationLoading();
	static bool  getLogAnimationLookup();
	static bool  getLogSktCreateDestroy();
	static bool  getLogStringSelectorAnimation();

	static bool  getRenderPlaybackScriptFeedback();

	/// Browser build: bend vertices with several joints four numbers at a time (same bits as one at a time).
	static bool  getFourWideSoftSkinning();

	static bool  getLodManagerEnable();
	static float getLodManagerFirstLodCount();
	static int   getLodManagerEveryOtherFrameSkinningCharacterCount();
	static int   getLodManagerHardSkinningCharacterCount();

	static int   getSkipActionGenerationFrameCount();

	static int   getAnimationMaxValidReferenceCount();
	static int   getControllerMaxChannelCount();

	/// Load every stored joint rotation instead of every second one (default: every second one, as the original).
	static bool  getKeepAllRotationKeys();

	static bool  getSkeletonSegmentSanityCheckerEnabled();

	static bool  getOptimizeSkinnedIndexBuffers();

	/// Hand bent vertices to the graphics layer without a copy in between, and not at all when they did not change.
	static bool  getSendSkinnedDirectly();

	/// Browser build: the graphics card bends characters where it can (default off).  See SoftwareBlendSkeletalShaderPrimitive.
	static bool  getBendOnCard();

	static bool getWarningTooManyLods();

	static float getBlendTime();

	/// People who move and go into combat or out of it, in the same posture, go from run to run, not through the bind pose.
	/// Off: as the original.
	static bool  getBlendMovingStateChange();

	/// A jump to another posture forgets a loop that still waits for its start.  Off: as the original, the old loop
	/// starts up to a quarter second later and replaces the new posture.
	static bool  getSkipDropsWaitingLoop();

private:

	// Disabled.
	ConfigClientSkeletalAnimation();
	ConfigClientSkeletalAnimation(const ConfigClientSkeletalAnimation &);
	ConfigClientSkeletalAnimation &operator =(const ConfigClientSkeletalAnimation &);

};

// ======================================================================

#endif
