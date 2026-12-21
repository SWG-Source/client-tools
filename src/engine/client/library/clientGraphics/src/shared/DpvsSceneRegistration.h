#pragma once

#include "SceneVisibility.h"

class Appearance;
class CellProperty;
class Object;
class Portal;
namespace DPVS { class Object; class Cell; }

// Legacy hook signatures stay here until sharedObject stops storing dPVS handles.
namespace DpvsSceneRegistration
{
	void attach(Object *owner, DPVS::Object *handle);
	void detach(DPVS::Object *handle);
	void detachAll(Object &owner);
	void update(Object &owner, SceneVisibility::PlacementChange change);
	bool attached(DPVS::Object *handle);

	DPVS::Cell *createCell(CellProperty *owner);
	void destroyCell(DPVS::Cell *cell);
	void attachCellContents(Object &object);
	void detachCellContents(Object &object);
	void updateCellTransform(Object &object);

	DPVS::Object *createPortal(Portal *portal);
	void reportPortal(DPVS::Object &handle, Appearance &appearance);
	void destroyPortal(DPVS::Object *handle);
	void closedStateChanged(Portal &portal);
}
