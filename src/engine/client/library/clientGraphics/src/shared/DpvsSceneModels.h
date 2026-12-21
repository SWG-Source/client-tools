#pragma once

#define DO_OBJECT_TRACKING 0

namespace DPVS { class Object; }

namespace DpvsSceneModels
{
	void install();
	void remove();
#if DO_OBJECT_TRACKING
	void track(DPVS::Object *handle);
#endif
}
