#include "clientGraphics/FirstClientGraphics.h"
#include "DpvsSceneRegistration.h"

#include "clientGraphics/RenderWorld.h"
#include "sharedMath/IndexedTriangleList.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/Object.h"
#include "sharedObject/Portal.h"
#include "dpvs.hpp"

#if defined(SWG_VISIBILITY_COMPARE)
#include "VisibilityProbe.h"
#endif

bool DpvsSceneRegistration::attached(DPVS::Object *handle)
{
	return handle && handle->getCell() != NULL;
}

void DpvsSceneRegistration::attach(Object *object, DPVS::Object *dpvsObject)
{
	if (!object || !dpvsObject)
	{
		return;
	}

	const CellProperty *cell = object->getParentCell();
	NOT_NULL(cell);
	if (!cell)
	{
		return;
	}

	DPVS::Cell *dpvsCell = cell->getDpvsCell();
	NOT_NULL(dpvsCell);
	if (!dpvsCell)
	{
		return;
	}

	const Transform o2c = object->getTransform_o2c();
	DPVS::Matrix4x4 dpvsTransform;
	RenderWorld::convertToDpvsTransform(o2c, object->getScale(), dpvsTransform, *object);

	dpvsObject->setCell(dpvsCell);
	dpvsObject->setObjectToCellMatrix(dpvsTransform);
#if defined(SWG_VISIBILITY_COMPARE)
	VisibilityProbe::recordWrite(dpvsObject, object, dpvsTransform.m, VisibilityProbe::WritePath::Registration);
#endif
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
	dpvsCell->set(DPVS::Cell::REPORT_IMMEDIATELY, true);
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
