// ======================================================================
//
// RenderWorld_Services.cpp
// Copyright 2000-01, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/RenderWorldServices.h"
#include "DpvsRuntime.h"

#include "sharedFoundation/ExitChain.h"
#include "sharedSynchronization/Mutex.h"

// ======================================================================

RenderWorldServices::RenderWorldServices()
: DPVS::LibraryDefs::Services(),
	m_mutex(new Mutex())
{
}

// ----------------------------------------------------------------------

RenderWorldServices::~RenderWorldServices()
{
	delete m_mutex;
}

// ----------------------------------------------------------------------

void RenderWorldServices::error(const char * message)
{
	UNREF(message);
//	if (!ExitChain::isFataling())
//		FATAL(true, ("DPVS error: %s", message));
}

// ----------------------------------------------------------------------

static void * __cdecl localAllocate(size_t size, uint32 owner, bool array, bool leakTest)
{
	return MemoryManager::allocate(size, owner, array, leakTest);
}

static __declspec(naked) void * dpvsAllocate(size_t)
{
	_asm
	{
		// setup local call stack
		push    ebp
		mov     ebp, esp

		// MemoryManager::alloc(size, [return address], false, true)
		push    1
		push    0
		mov     eax, dword ptr [ebp+4]
		push    eax
		mov     eax, dword ptr [ebp+8]
		push    eax
		call    localAllocate
		add     esp, 12

		mov     esp, ebp
		pop     ebp
		ret
	}
}

// ----------------------------------------------------------------------

void *RenderWorldServices::allocateMemory(size_t bytes)
{
	return dpvsAllocate(bytes);
}

// ----------------------------------------------------------------------

void RenderWorldServices::releaseMemory(void * ptr)
{
	MemoryManager::free(ptr, false);
}

// ----------------------------------------------------------------------

void RenderWorldServices::enterMutex()
{
	m_mutex->enter();
}

// ----------------------------------------------------------------------

void RenderWorldServices::leaveMutex()
{
	m_mutex->leave();
}

// ======================================================================

// Services must outlive all dPVS resources, including the commander.
namespace
{
	RenderWorldServices *ms_services;
}

void DpvsRuntime::install()
{
	ms_services = new RenderWorldServices;
	DPVS::Library::init(DPVS::Library::ROW_MAJOR, ms_services);
}

void DpvsRuntime::reportVersion()
{
	const char *ulv = DPVS::Library::getInfoString(DPVS::Library::VERSION);
	const char *ulc = DPVS::Library::getInfoString(DPVS::Library::COPYRIGHT);
	const char *ulb = DPVS::Library::getInfoString(DPVS::Library::BUILD_TIME);
	const char *ulf = DPVS::Library::getInfoString(DPVS::Library::FUNCTIONALITY);
	const char *ulr = DPVS::Library::getInfoString(DPVS::Library::CUSTOMER);
	const char *ulo = DPVS::Library::getInfoString(DPVS::Library::CPU_OPTIMIZATIONS);
	REPORT_LOG (true, ("+=======================================================================\n"));
	REPORT_LOG(true, ("%s built %s\n%s\n%s for %s\n%s\n", ulv, ulb, ulc, ulf, ulr, ulo));
	REPORT_LOG (true, ("+=======================================================================\n"));
}

void DpvsRuntime::remove()
{
	DPVS::Library::exit();
	delete ms_services;
	ms_services = 0;
}

#ifdef _DEBUG

void DpvsRuntime::checkLiveObjects(DPVS::Commander *commander)
{
	const int liveObjects         = static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVEOBJECTS));
	const int liveCells           = static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVECELLS));
	const int livePhysicalPortals = static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVEPHYSICALPORTALS));
	const int liveModels          = static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVEMODELS));
	const int liveCameras         = static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVECAMERAS));
	const int liveRois            = static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVEREGIONSOFINFLUENCE));

	if (liveObjects || liveCells || livePhysicalPortals || liveModels)
	{
		DPVS::Library::suggestGarbageCollect(commander, 0.0f);
		DEBUG_WARNING(true, ("DPVS items still allocated: %d=objects %d=cells %d=portals %d=models %d=cameras %d=rois", liveObjects, liveCells, livePhysicalPortals, liveModels, liveCameras, liveRois));
	}
}

void DpvsRuntime::checkConsistency()
{
	DPVS::Library::checkConsistency();
}

void DpvsRuntime::setDebugLines(bool drawAxisAlignedBoundingBoxes, bool drawObjectAlignedBoundingBoxes,
		bool drawPortals, bool drawSilhouettes, bool drawTestSilhouettes, bool drawVoxels)
{
#define ENABLE_DPVS_LINE(myFlag, dpvsFlag) \
if (myFlag) \
	DPVS::Library::setFlags(DPVS::Library::LINEDRAW, DPVS::Library::dpvsFlag); \
else \
	DPVS::Library::clearFlags(DPVS::Library::LINEDRAW, DPVS::Library::dpvsFlag);
	ENABLE_DPVS_LINE(drawAxisAlignedBoundingBoxes,   LINE_RECTANGLES);
	ENABLE_DPVS_LINE(drawObjectAlignedBoundingBoxes, LINE_OBJECT_BOUNDS);
	ENABLE_DPVS_LINE(drawPortals,                    LINE_PORTAL_RECTANGLES);
	ENABLE_DPVS_LINE(drawSilhouettes,                LINE_SILHOUETTES);
	ENABLE_DPVS_LINE(drawTestSilhouettes,            LINE_TEST_SILHOUETTES);
	ENABLE_DPVS_LINE(drawVoxels,                     LINE_VOXELS);
#undef ENABLE_DPVS_LINE
}

void DpvsRuntime::reportMetrics(int visible, int crossed)
{
	DEBUG_REPORT_PRINT(true, ("%4d=o %4d=v %4d=p %4d=lc %4d=lp\n",
		static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVEOBJECTS)),
		visible,
		crossed,
		static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVECELLS)),
		static_cast<int>(DPVS::Library::getStatistic(DPVS::Library::STAT_LIVEPHYSICALPORTALS))));

	DEBUG_REPORT_PRINT(true, ("%4f=m\n",
		DPVS::Library::getStatistic(DPVS::Library::STAT_WRITEQUEUEWRITESPERFORMED)));

	DPVS::Library::resetStatistics();
}
#endif
