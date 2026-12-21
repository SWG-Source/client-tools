#include "clientGraphics/FirstClientGraphics.h"
#include "DpvsSceneRegistration.h"
#include "ScenePlacement.h"
#include "SceneInstance.h"

#include "clientGraphics/RenderWorld.h"
#include "sharedMath/IndexedTriangleList.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/Object.h"
#include "sharedObject/Portal.h"
#ifdef SWG_NATIVE_SCENE
#include "NativeSceneHandles.h"
#else
#include "dpvs.hpp"
#endif

#if defined(SWG_VISIBILITY_COMPARE)
#include "VisibilityProbe.h"
#endif

void SceneVisibility::Instance::attach(Object *owner)
{
	DpvsSceneRegistration::attach(owner, m_handle);
}

void SceneVisibility::Instance::detach()
{
	DpvsSceneRegistration::detach(m_handle);
}

bool SceneVisibility::Instance::attached() const
{
	return DpvsSceneRegistration::attached(m_handle);
}

bool DpvsSceneRegistration::attached(DPVS::Object *handle)
{
	return handle && handle->getCell() != NULL;
}

namespace
{
	// Convert once per owner, then apply the same pose to every visibility handle.
	template<typename Iterator>
	void applyPlacement(Object &owner, SceneVisibility::PlacementChange change,
		Iterator first, Iterator last)
	{
		using SceneVisibility::PlacementChange;
		SceneVisibility::Placement const pose = SceneVisibility::placement(owner, change);
		DPVS::Cell *cell = 0;
		if (SceneVisibility::bindsCell(change))
		{
			NOT_NULL(pose.cell);
			if (!pose.cell)
				return;
			cell = pose.cell->getDpvsCell();
			NOT_NULL(cell);
			if (!cell)
				return;
		}

		DPVS::Matrix4x4 matrix;
		RenderWorld::convertToDpvsTransform(pose.objectToCell, pose.scale, matrix, owner);
		for (; first != last; ++first)
		{
			DPVS::Object *handle = *first;
			if (cell)
				handle->setCell(cell);
			handle->setObjectToCellMatrix(matrix);
#if defined(SWG_VISIBILITY_COMPARE)
			using VisibilityProbe::WritePath;
			WritePath const path = change == PlacementChange::Registration ? WritePath::Registration :
				change == PlacementChange::Cell ? WritePath::Cell : WritePath::Transform;
			VisibilityProbe::recordWrite(handle, &owner, matrix.m, path);
#endif
		}
	}
}

void DpvsSceneRegistration::attach(Object *owner, DPVS::Object *handle)
{
	if (owner && handle)
		applyPlacement(*owner, SceneVisibility::PlacementChange::Registration, &handle, &handle + 1);
}

void DpvsSceneRegistration::update(Object &owner, SceneVisibility::PlacementChange change)
{
	Object::DpvsObjects const *handles = owner.getDpvsObjects();
	if (handles && !handles->empty())
		applyPlacement(owner, change, handles->begin(), handles->end());
}

void DpvsSceneRegistration::detachAll(Object &owner)
{
	Object::DpvsObjects const *handles = owner.getDpvsObjects();
	if (handles)
		for (Object::DpvsObjects::const_iterator i = handles->begin(); i != handles->end(); ++i)
			detach(*i);
}

// ----------------------------------------------------------------------

void DpvsSceneRegistration::detach(DPVS::Object *dpvsObject)
{
	if (!dpvsObject)
	{
		return;
	}
#if defined(SWG_VISIBILITY_COMPARE)
	VisibilityProbe::forgetWrite(dpvsObject);
#endif
	dpvsObject->setCell(NULL);
}

// ----------------------------------------------------------------------

DPVS::Cell *DpvsSceneRegistration::createCell(CellProperty *owner)
{
	DPVS::Cell *dpvsCell = DPVS::Cell::create();
#ifndef SWG_NATIVE_SCENE
	dpvsCell->set(DPVS::Cell::REPORT_IMMEDIATELY, true);
#endif
	dpvsCell->setUserPointer(owner);
	return dpvsCell;
}

// ----------------------------------------------------------------------

void DpvsSceneRegistration::destroyCell(DPVS::Cell *dpvsCell)
{
	dpvsCell->release();
}

// ----------------------------------------------------------------------

DPVS::Object *DpvsSceneRegistration::createPortal(Portal *portal)
{
	IndexedTriangleList const & portalGeometry = portal->getGeometry();

	// @todo these need to be shared as well
	// create the target model
	DPVS::MeshModel *dpvsPortalModel = RenderWorld::fetchMeshModel(portalGeometry, portal->isGeometryWindingOrderClockwise());
#ifdef SWG_NATIVE_SCENE
	// The native walk reads the engine's doorway geometry and neighbor directly.
	auto *door = new DPVS::Object(dpvsPortalModel, DPVS::Object::Door);
	dpvsPortalModel->release();
	return door;
#else
	dpvsPortalModel->set(DPVS::Model::BACKFACE_CULLABLE, true);

	// get the target cell in dpvs
	DPVS::PhysicalPortal * dpvsPortal = 0;
	if (portal->isDisabled())
	{
		// create the portal
		dpvsPortal = DPVS::PhysicalPortal::create(dpvsPortalModel, NULL);
	}
	else
	{
		const CellProperty *targetCell = portal->getNeighbor()->getParentCell();
		NOT_NULL(targetCell);
		DPVS::Cell *dpvsTargetCell = targetCell->getDpvsCell();
		NOT_NULL(dpvsTargetCell);

		// create the portal
		dpvsPortal = DPVS::PhysicalPortal::create(dpvsPortalModel, dpvsTargetCell);
	}

	NOT_NULL(dpvsPortal);

	IGNORE_RETURN(dpvsPortalModel->autoRelease());

	// we want to be told when we enter and leave portals
	dpvsPortal->set(DPVS::Object::INFORM_PORTAL_ENTER, true);
	dpvsPortal->set(DPVS::Object::INFORM_PORTAL_EXIT, true);
	dpvsPortal->set(DPVS::Object::INFORM_PORTAL_PRE_EXIT, true);

	return dpvsPortal;
#endif
}

// ----------------------------------------------------------------------

void DpvsSceneRegistration::destroyPortal(DPVS::Object *dpvsPortal)
{
	dpvsPortal->release();
}

// ----------------------------------------------------------------------

void DpvsSceneRegistration::closedStateChanged(Portal &portal)
{
	DPVS::Object *dpvsObject = portal.getDpvsObject();

	if (dpvsObject != 0)
	{
		dpvsObject->set(DPVS::Object::ENABLED, !portal.isClosed());
	}
}

void DpvsSceneRegistration::reportPortal(DPVS::Object &handle, Appearance &appearance)
{
	handle.set(DPVS::Object::REPORT_IMMEDIATELY, true);
	handle.setUserPointer(&appearance);
}

// Cell contents already have local transforms. Binding them to their own
// cell must not overwrite those transforms with the parent cell's pose.
void DpvsSceneRegistration::attachCellContents(Object &object)
{
	const Object::DpvsObjects *dpvsObjects = object.getDpvsObjects();
	if (dpvsObjects)
	{
		const CellProperty *cell = object.getCellProperty();
		NOT_NULL(cell);
		DPVS::Cell *dpvsCell = cell->getDpvsCell();
		NOT_NULL(dpvsCell);

		const Object::DpvsObjects::const_iterator iEnd = dpvsObjects->end();
		for (Object::DpvsObjects::const_iterator i = dpvsObjects->begin(); i != iEnd; ++i)
		{
			DPVS::Object *dpvsObject = *i;
			dpvsObject->setCell(dpvsCell);
		}
	}
}

void DpvsSceneRegistration::detachCellContents(Object &object)
{
	const Object::DpvsObjects *dpvsObjects = object.getDpvsObjects();
	if (dpvsObjects)
	{
		const Object::DpvsObjects::const_iterator iEnd = dpvsObjects->end();
		for (Object::DpvsObjects::const_iterator i = dpvsObjects->begin(); i != iEnd; ++i)
			(*i)->setCell(NULL);
	}
}

void DpvsSceneRegistration::updateCellTransform(Object &object)
{
	const Transform &c2w = object.getTransform_o2w();
	DPVS::Matrix4x4 dpvsTransform;
	RenderWorld::convertToDpvsTransform(c2w, Vector::xyz111, dpvsTransform, object);
	object.getCellProperty()->getDpvsCell()->setCellToWorldMatrix(dpvsTransform);
}
