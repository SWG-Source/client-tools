// ======================================================================
//
// AsynchronousLoader.h
// Copyright 2002 Sony Online Entertainment
// All Rights Reserved.
//
// ======================================================================

#ifndef INCLUDED_AsynchronousLoader_H
#define INCLUDED_AsynchronousLoader_H

// ======================================================================

class AsynchronousLoader
{
public:

	typedef void        (*Callback)(void *data);
	typedef const void *(*FetchFunction)(const char *fileName);
	typedef void        (*ReleaseFunction)(const void *resource);
#ifdef __EMSCRIPTEN__
	typedef float       (*DistanceFunction)(const void *data, float reach);
#endif

public:

	static void install(const char *fileName);
	static bool isInstalled();

	static void disable();
	static void enable();
	static bool isEnabled();
	static bool isIdle();

	static void bindFetchReleaseFunctions(const char *extension, FetchFunction fetchFunction, ReleaseFunction releaseFunction);

	static void add(const char *fileName, Callback callback, void *data);
	static void remove(Callback callback, void *data);
	static void processCallbacks();
#ifdef __EMSCRIPTEN__
	// for requests with this callback: FrameBudget::urgency() of the nearest object that waits for the file. reach: how far
	// the mesh and its collision shape reach from the object's origin, or below 0 when that isn't known.
	static void setDistanceFunction(Callback callback, DistanceFunction function);

	// The file itself, also when what was made of it is loaded already, and although the list doesn't name it. The callback
	// opens it as usual and finds it unpacked.
	static void addFile(const char *fileName, Callback callback, void *data);

	// Loads that can wait for higher-priority requests. Those added in this block, on the
	// game thread: are read after all others; are finished last and within FrameBudget, one texture at a time; and are read by the
	// loader thread also when the list doesn't name their file, which otherwise loads at once on the game thread.
	class PatientScope
	{
	public:
		PatientScope();
		~PatientScope();
	private:
		PatientScope(PatientScope const &);
		PatientScope & operator=(PatientScope const &);
		bool const m_previous;
	};
	static bool isPatient();
	// for the loading screen's report. left: to be read, being unpacked, to be finished, patient. name: a file of the first of them
	static int getWaiting(int left[4], char *name, int nameSize);
	static bool hasPatientRequests();                            // not finished yet, whatever others wait for
	static void hurry(Callback callback, void *data);            // now something waits that isn't shown yet
	static double takeLongestPatientStep();                      // milliseconds, since the last call
	static void bindCreateFunction(const char *extension, FetchFunction createFunction); // fetches the resource, and creates it when it isn't there
#endif
};

// ======================================================================

#endif
