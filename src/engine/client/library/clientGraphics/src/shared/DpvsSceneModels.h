#pragma once

#define DO_OBJECT_TRACKING 0

namespace DPVS { class Object; }

namespace DpvsSceneModels
{
	void install();
	void remove();
	bool disableForRender(DPVS::Object &object);
	void restoreAfterRender(DPVS::Object &object);
	void reportLeakedObject(DPVS::Object *object);
	void disableLeakedObject(DPVS::Object *object);
#if DO_OBJECT_TRACKING
	void track(DPVS::Object *handle);
#endif
}
