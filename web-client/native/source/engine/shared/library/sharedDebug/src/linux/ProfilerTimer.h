// ======================================================================
// Emscripten platform layer for the WASM port: nextgen win32/ProfilerTimer.h, verbatim
// except as noted here. SWG Source Linux used gettimeofday (wall clock,
// steps with clock changes); Win32 uses QueryPerformanceCounter (monotonic),
// which the wasm PlatformGlue provides.
// Changes: DLLEXPORT (a Win32 DLL macro) is empty; "shareddebug/" include
// spelling made case-correct.
// ======================================================================

// ======================================================================
//
// ProfilerTimer.h
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#ifndef INCLUDED_ProfilerTimer_H
#define INCLUDED_ProfilerTimer_H

// ======================================================================

class ProfilerTimer
{
public:

	typedef __int64 Type;

public:

	static void install();
	static void getTime(Type &time);
	static void getCalibratedTime(Type &time, Type &frequency);
	static void getFrequency(Type &frequency);
};

// ======================================================================

#endif
