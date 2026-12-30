// ============================================================================
//
// ConfigClientAudio.cpp
// Copyright Sony Online Entertainment
//
// ============================================================================

#include "clientAudio/FirstClientAudio.h"
#include "clientAudio/ConfigClientAudio.h"

#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ExitChain.h"

// ============================================================================

namespace ConfigClientAudioNamespace
{
	int   s_maxCached2dSampleSize = 128 * 1024;
	float s_obstruction = 0.6f;
	float s_occlusion = 0.95f;
	bool s_countSoundsWithoutReading = true;
	int s_idleSoundsMegabytes = 32;
	int s_shortSoundsLateMs = 0;            // 0 = off; meant: 150
	bool s_backgroundMusicWaitsForFile = false;
	bool s_soundsWaitForFiles = true;       // false: the old ways (backgroundMusicWaitsForFile, game thread reads)
	int s_ownSoundsMegabytes = 6;           // 0 = off. Only with soundsWaitForFiles
	bool s_readLongSoundsAhead = true;
	bool s_soundPositionOncePerFrame = true;
	bool s_quickMixerCalls = true;
	bool s_startSoundsTogether = true;
}

using namespace ConfigClientAudioNamespace;

// ============================================================================
/**
 * Determine the Audio-specific default configuration.
 * 
 * This routine inspects the ConfigFile class to set some variables for rapid access
 * by the rest of the engine.
 */

//-----------------------------------------------------------------------------
void ConfigClientAudio::install()
{
	s_maxCached2dSampleSize = 1024 * clamp(0, ConfigFile::getKeyInt("ClientAudio", "maxCached2dSampleSize", 64), 512);
	s_obstruction = ConfigFile::getKeyFloat("ClientAudio", "obstruction", s_obstruction);
	s_occlusion = ConfigFile::getKeyFloat("ClientAudio", "occlusion", s_occlusion);

	s_startSoundsTogether = ConfigFile::getKeyBool("ClientAudio", "startSoundsTogether", s_startSoundsTogether);

	s_quickMixerCalls = ConfigFile::getKeyBool("ClientAudio", "quickMixerCalls", s_quickMixerCalls);

	s_soundPositionOncePerFrame = ConfigFile::getKeyBool("ClientAudio", "soundPositionOncePerFrame", s_soundPositionOncePerFrame);

	s_readLongSoundsAhead = ConfigFile::getKeyBool("ClientAudio", "readLongSoundsAhead", s_readLongSoundsAhead);

	s_backgroundMusicWaitsForFile = ConfigFile::getKeyBool("ClientAudio", "backgroundMusicWaitsForFile", s_backgroundMusicWaitsForFile);

	s_shortSoundsLateMs = clamp(0, ConfigFile::getKeyInt("ClientAudio", "shortSoundsLateMs", s_shortSoundsLateMs), 1000);
	s_soundsWaitForFiles = ConfigFile::getKeyBool("ClientAudio", "soundsWaitForFiles", s_soundsWaitForFiles);
	if (s_soundsWaitForFiles && (s_shortSoundsLateMs == 0))
	{
		s_shortSoundsLateMs = 150;
	}

	s_ownSoundsMegabytes = s_soundsWaitForFiles ? clamp(0, ConfigFile::getKeyInt("ClientAudio", "ownSoundsMB", s_ownSoundsMegabytes), 32) : 0;
	s_idleSoundsMegabytes = clamp(0, ConfigFile::getKeyInt("ClientAudio", "idleSoundsMegabytes", s_idleSoundsMegabytes), 256);

	s_countSoundsWithoutReading = ConfigFile::getKeyBool("ClientAudio", "countSoundsWithoutReading", s_countSoundsWithoutReading);

	ExitChain::add(ConfigClientAudio::remove, "ConfigClientAudio::remove", 0, false);
}

//-----------------------------------------------------------------------------
void ConfigClientAudio::remove()
{
}

//-----------------------------------------------------------------------------
int ConfigClientAudio::getMaxCached2dSampleSize()
{
	return s_maxCached2dSampleSize;
}

//-----------------------------------------------------------------------------
float ConfigClientAudio::getObstruction()
{
	return s_obstruction;
}

//-----------------------------------------------------------------------------
float ConfigClientAudio::getOcclusion()
{
	return s_occlusion;
}

//-----------------------------------------------------------------------------
bool ConfigClientAudio::getCountSoundsWithoutReading()
{
	return s_countSoundsWithoutReading;
}

//-----------------------------------------------------------------------------
int ConfigClientAudio::getIdleSoundsMegabytes()
{
	return s_idleSoundsMegabytes;
}

//-----------------------------------------------------------------------------
int ConfigClientAudio::getShortSoundsLateMilliseconds()
{
	return s_shortSoundsLateMs;
}

//-----------------------------------------------------------------------------
bool ConfigClientAudio::getBackgroundMusicWaitsForFile()
{
	return s_backgroundMusicWaitsForFile;
}

//-----------------------------------------------------------------------------
// No sound file is read by the game thread: the sound waits, the game does not. This covers backgroundMusicWaitsForFile,
// readLongSoundsAhead and shortSoundsLateMs, and the interface sounds.
bool ConfigClientAudio::getSoundsWaitForFiles()
{
	return s_soundsWaitForFiles;
}

//-----------------------------------------------------------------------------
int ConfigClientAudio::getOwnSoundsMegabytes()
{
	return s_ownSoundsMegabytes;
}

//-----------------------------------------------------------------------------
bool ConfigClientAudio::getReadLongSoundsAhead()
{
	return s_readLongSoundsAhead;
}

//-----------------------------------------------------------------------------
bool ConfigClientAudio::getSoundPositionOncePerFrame()
{
	return s_soundPositionOncePerFrame;
}

//-----------------------------------------------------------------------------
bool ConfigClientAudio::getQuickMixerCalls()
{
	return s_quickMixerCalls;
}

//-----------------------------------------------------------------------------
bool ConfigClientAudio::getStartSoundsTogether()
{
	return s_startSoundsTogether;
}

// ============================================================================
