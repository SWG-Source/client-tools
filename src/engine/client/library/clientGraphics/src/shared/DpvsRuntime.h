#pragma once

namespace DPVS { class Commander; }

namespace DpvsRuntime
{
	void install();
	void reportVersion();
	void remove();

#ifdef _DEBUG
	void checkLiveObjects(DPVS::Commander *commander);
	void checkConsistency();
	void setDebugLines(bool drawAxisAlignedBoundingBoxes, bool drawObjectAlignedBoundingBoxes,
		bool drawPortals, bool drawSilhouettes, bool drawTestSilhouettes, bool drawVoxels);
	void reportMetrics(int visible, int crossed);
#endif
}
