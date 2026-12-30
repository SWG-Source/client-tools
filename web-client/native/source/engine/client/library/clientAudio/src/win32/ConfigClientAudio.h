// ============================================================================
//
// ConfigClientAudio.h
// Copyright Sony Online Entertainment
//
// ============================================================================

#ifndef INCLUDED_ConfigClientAudio_H
#define INCLUDED_ConfigClientAudio_H

//-----------------------------------------------------------------------------
class ConfigClientAudio
{
public:

	static void  install();
	static void  remove();

public:

	static int   getMaxCached2dSampleSize();
	static float getObstruction();
	static float getOcclusion();
	static bool getCountSoundsWithoutReading();
	static int getIdleSoundsMegabytes();
	static int getShortSoundsLateMilliseconds();
	static bool getBackgroundMusicWaitsForFile();
	static bool getSoundsWaitForFiles();
	static int  getOwnSoundsMegabytes();
	static bool getReadLongSoundsAhead();
	static bool getSoundPositionOncePerFrame();
	static bool getQuickMixerCalls();
	static bool getStartSoundsTogether();

private:

	// Disabled

	ConfigClientAudio();
	~ConfigClientAudio();
	ConfigClientAudio(const ConfigClientAudio &);
	ConfigClientAudio &operator =(const ConfigClientAudio &);
};

// ============================================================================

#endif // INCLUDED_ConfigClientAudio_H
