// ======================================================================
//
// RenderWorld_Commander.cpp
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/RenderWorldCommander.h"

#include "clientGraphics/ConfigClientGraphics.h"
#include "clientGraphics/DebugPrimitive.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/RenderWorld.h"
#include "clientGraphics/RenderWorldCamera.h"
#include "SceneVisibilityCallbacks.h"
#include "DpvsSceneModels.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/Profiler.h"
#include "sharedFoundation/Production.h"
#include "sharedMath/Transform.h"
#include "sharedMath/VectorArgb.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/CellProperty.h"

#include "dpvsCell.hpp"
#include "dpvsObject.hpp"

#if defined(SWG_VISIBILITY_COMPARE)
#include "VisibilityProbe.h"
#include "../../../clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.h"
#include "sharedObject/Object.h"
#include <typeinfo>
#include "sharedMath/IndexedTriangleList.h"
#include "dpvsModel.hpp"
#include "../../../clientObject/src/shared/appearance/DetailAppearanceTemplate.h"

#include "ScenePlacement.h"

namespace VisibilityProbe
{
	extern Frame *current;
	bool hasOcclusionUpdates(Object const &owner);
	void sampleTerrain(Frame *, void const *, Matrix const &, Appearance const &);
	static void visible(DPVS::Object const &object, Appearance const &appearance, DPVS::Matrix4x4 const &matrix, Transform const &camera)
	{
		DPVS::Cell const *cell = object.getCell();
		void const *key = cell ? cell->getUserPointer() : 0;
		Matrix transform;
		static_assert(sizeof(transform.m) == sizeof(matrix.m), "Unexpected camera matrix layout");
		memcpy(transform.m, matrix.m, sizeof(transform.m));
		DPVS::Vector3 center;
		float radius = 0;
		DPVS::Model const *model = object.getTestModel();
		if (!model)
			return;
		model->getSphere(center, radius);
		DPVS::Model const *write = object.getWriteModel();
		bool const unbounded = object.test(DPVS::Object::UNBOUNDED);
		// Derive a second affine transform from the engine's current world pose.
		Object const &owner = *appearance.getOwner();
		Transform const &world = owner.getTransform_o2w();
		auto cameraPose = [&](Vector const &scale) {
			Vector const columns[] = {
				camera.rotate_p2l(world.rotate_l2p(Vector(scale.x, 0, 0))),
				camera.rotate_p2l(world.rotate_l2p(Vector(0, scale.y, 0))),
				camera.rotate_p2l(world.rotate_l2p(Vector(0, 0, scale.z))),
				camera.rotateTranslate_p2l(world.getPosition_p())
			};
			Matrix engine = {};
			for (int col = 0; col < 4; ++col)
			{
				engine.m[0][col] = columns[col].x;
				engine.m[1][col] = columns[col].y;
				engine.m[2][col] = columns[col].z;
			}
			engine.m[3][3] = 1;
			return engine;
		};
		Matrix const engine = cameraPose(owner.getScale());
		// Movement and cell notifications deliberately use unit scale for skeletal owners.
		Vector const &notifiedScale = SceneVisibility::placementScale(owner, SceneVisibility::PlacementChange::Transform);
		Matrix const notified = notifiedScale == owner.getScale() ? engine : cameraPose(notifiedScale);
		bool const skeletal = appearance.asSkeletalAppearance2() != 0;
		CellPose pose = {};
		if (skeletal && !unbounded)
		{
			pose.sameCell = owner.getParentCell() == key;
			Object const *parent = owner.getAttachedTo();
			pose.attached = parent != 0;
			pose.receivesUpdates = hasOcclusionUpdates(owner);
			Appearance const *parentAppearance = parent ? parent->getAppearance() : 0;
			auto const *wearer = parentAppearance ? parentAppearance->asSkeletalAppearance2() : 0;
			// isWearing only reads the watcher list. getWearableCount prunes it.
			pose.worn = wearer && const_cast<SkeletalAppearance2 *>(wearer)->isWearing(&owner);
			pose.primary = owner.getAppearance() == &appearance;
			if (pose.sameCell)
			{
				DPVS::Matrix4x4 stored, expected;
				object.getObjectToCellMatrix(stored);
				RenderWorld::convertToDpvsTransform(owner.getTransform_o2c(), notifiedScale, expected, owner);
				memcpy(pose.stored.m, stored.m, sizeof(pose.stored.m));
				memcpy(pose.expected.m, expected.m, sizeof(pose.expected.m));
			}
		}
		reportObject(current, key, transform, Point{center.v[0],center.v[1],center.v[2]}, radius, unbounded, write != 0,
			typeid(appearance).name(), &object, skeletal, &engine, &notified, skeletal ? &pose : nullptr, &owner, object.getVisibilityParent() != 0);
		if (unbounded)
			return;
		if (!write)
		{
			sampleTerrain(current, key, transform, appearance);
			return;
		}
		auto const *detail = dynamic_cast<DetailAppearanceTemplate const *>(appearance.getAppearanceTemplate());
		if (!detail || !RenderWorld::matchesModel(detail->getWriteModel(), write))
		{
			sampleTerrain(current, key, transform, appearance);
			return;
		}
		IndexedTriangleList const *shape = detail->getWriteShape();
		if (!shape || shape->getVertices().empty() || shape->getIndices().empty())
			return;
		static_assert(sizeof(Vector) == sizeof(Point), "Unexpected mesh vertex layout");
		occluder(current, key, transform, &shape->getVertices().front(), static_cast<unsigned>(shape->getVertices().size()),
			&shape->getIndices().front(), static_cast<unsigned>(shape->getIndices().size()));
	}
}
#endif

#define V3_TO_VECTOR(a)  (reinterpret_cast<Vector *>(&a)[0])

#include <typeinfo>
#include <map>


// ======================================================================

#define COMMANDER_USE_DPVS_TRANSFORMS 0

namespace RenderWorldCommanderNamespace
{
#ifdef _DEBUG
	bool                      ms_displayTextMessages;
	bool                      ms_renderFrames;
	bool                      ms_renderSpheres;
#endif

#if COMMANDER_USE_DPVS_TRANSFORMS
	bool                      ms_useDpvsTransform;
#endif

#if PRODUCTION == 0
	ProfilerBlock             ms_queryProfilerBlock("dpvs query and immediate callbacks");
	ProfilerBlock             ms_reportingProfilerBlock("reporting");
	bool                      ms_profileInstanceImmediateReport;
	bool                      ms_profileInstanceVisible;
	bool                      ms_profileRegionOfInfluenceActive;
	bool                      ms_profileRegionOfInfluenceInactive;
#endif
}
using namespace RenderWorldCommanderNamespace;

// ======================================================================

#ifdef _DEBUG

int RenderWorldCommander::getNumberOfVisibleObjects() const
{
	return m_numberOfVisibleObjects;
}

#endif

// ----------------------------------------------------------------------

#ifdef _DEBUG

int RenderWorldCommander::getNumberOfPortalsCrossed() const
{
	return m_numberOfPortalsCrossed;
}

#endif

void RenderWorldCommander::beginQueryProfile()
{
	// Immediate callbacks run before QUERY_BEGIN switches to reporting.
	NP_PROFILER_BLOCK_ENTER(ms_queryProfilerBlock);
}

void RenderWorldCommander::setCamera(const RenderWorldCamera * camera, CellProperty const * cameraCell, Transform const & cameraToWorld)
{
	m_camera = camera;
	m_cameraCell = cameraCell;
	m_cameraToWorld = cameraToWorld;
}

// ======================================================================

RenderWorldCommander::RenderWorldCommander(SceneVisibility::Callbacks &callbacks)
: DPVS::Commander(), m_callbacks(callbacks), m_camera(0), m_cameraCell(0), m_cameraToWorld()
#ifdef _DEBUG
, m_numberOfVisibleObjects(0), m_numberOfPortalsCrossed(0)
#endif
{
#ifdef _DEBUG
	DebugFlags::registerFlag(ms_displayTextMessages,              "ClientGraphics/Dpvs", "displayTextMessages");
	DebugFlags::registerFlag(ms_renderFrames,                     "ClientGraphics/Dpvs", "renderFrames");
	DebugFlags::registerFlag(ms_renderSpheres,                    "ClientGraphics/Dpvs", "renderSpheres");
#endif

#if COMMANDER_USE_DPVS_TRANSFORMS
	DebugFlags::registerFlag(ms_useDpvsTransform,                 "ClientGraphics/Dpvs", "useDpvsTransform");
#endif

#if PRODUCTION == 0
	DebugFlags::registerFlag(ms_profileInstanceVisible,           "ClientGraphics/Dpvs", "profileInstanceVisible");
	DebugFlags::registerFlag(ms_profileInstanceImmediateReport,   "ClientGraphics/Dpvs", "profileInstanceImmediateReport");
	DebugFlags::registerFlag(ms_profileRegionOfInfluenceActive,   "ClientGraphics/Dpvs", "profileRegionOfInfluenceActive");
	DebugFlags::registerFlag(ms_profileRegionOfInfluenceInactive, "ClientGraphics/Dpvs", "profileRegionOfInfluenceInactive");
#endif
}

// ----------------------------------------------------------------------

void RenderWorldCommander::command(DPVS::Commander::Command c)
{
	switch (c)
	{
#ifdef _DEBUG
			////////////////////////////////////////////////////////////////////////////////////////////////////
		case DRAW_LINE_3D:
			{
				DPVS::Vector3 start, end;
				DPVS::Vector4 color;
				IGNORE_RETURN(getLine3D(start, end, color));
				const VectorArgb argb(color.v[0], color.v[1], color.v[2], color.v[3]);
				m_camera->addDebugPrimitive(new Line3dDebugPrimitive(UtilityDebugPrimitive::S_none, Transform::identity, V3_TO_VECTOR(start), V3_TO_VECTOR(end), argb));
			}
			break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case DRAW_LINE_2D:
			{
				DPVS::Vector2 start, end;
				DPVS::Vector4 color;
				IGNORE_RETURN(getLine2D(start, end, color));

				const VectorArgb argb(color.v[0], color.v[1], color.v[2], color.v[3]);
				m_camera->addDebugPrimitive(new Line2dDebugPrimitive(UtilityDebugPrimitive::S_none, start.v[0], start.v[1], end.v[0], end.v[1], argb));
			};
			break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case TEXT_MESSAGE:
			DEBUG_REPORT_LOG_PRINT(ms_displayTextMessages, ("DPVSTM: %s\n", getTextMessage()));
			break;

#endif

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case CELL_IMMEDIATE_REPORT:
		{
				NP_PROFILER_AUTO_BLOCK_DEFINE("RenderWorldCommander::cellImmediateReport");

				const CellProperty *cell = static_cast<const CellProperty *>(getCell()->getUserPointer());
#if defined(SWG_VISIBILITY_COMPARE)
				if (VisibilityProbe::current)
					VisibilityProbe::reportCell(VisibilityProbe::current, cell);
#endif
				m_callbacks.cellVisible(*cell);
		} break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case QUERY_BEGIN:
		{

			NP_PROFILER_BLOCK_LEAVE(ms_queryProfilerBlock);

			// the end for this profiler block is in QUERY_END
			NP_PROFILER_BLOCK_ENTER(ms_reportingProfilerBlock);

#ifdef _DEBUG
			m_numberOfVisibleObjects = 0;
			m_numberOfPortalsCrossed = 0;
#endif

			m_callbacks.begin(*m_cameraCell, m_camera->getViewportX0(), m_camera->getViewportY0());
		} break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case QUERY_END:
		{
			m_callbacks.end();

			// the begining of this profiler block is in QUERY_BEGIN
			NP_PROFILER_BLOCK_LEAVE(ms_reportingProfilerBlock);
		} break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case PORTAL_ENTER:
		{
#ifdef _DEBUG
				++m_numberOfPortalsCrossed;
#endif

				DPVS::Object *o = getInstance()->getObject();
				DPVS::PhysicalPortal *p = static_cast<DPVS::PhysicalPortal *>(o);
				void *destinationUserPointer = p->getTargetCell()->getUserPointer();
				const CellProperty *destinationCellProperty = static_cast<const CellProperty *>(destinationUserPointer);
				m_callbacks.enterPortal(*destinationCellProperty);
		} break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case PORTAL_PRE_EXIT: 
		{
			m_callbacks.leavePortal();
		} break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case VIEW_PARAMETERS_CHANGED:
		{
			if (m_callbacks.usesScissor())
			{
				// request scissor rectangle from dPVS
				int left = 0;
				int right = 0;
				int top = 0;
				int bottom = 0;
				getViewer()->getScissor(left, top, right, bottom);

				m_callbacks.setScissor(left, top, right, bottom);
			}
		}	break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case REGION_OF_INFLUENCE_ACTIVE:
			{
#if PRODUCTION == 0
				NP_PROFILER_BLOCK_DEFINE(profilerBlockRegionOfInfluenceActive, "region of influence active");
				if (ms_profileRegionOfInfluenceActive)
					NP_PROFILER_BLOCK_ENTER(profilerBlockRegionOfInfluenceActive);
#endif

				const Object *ourObject = static_cast<const Object *>(getInstance()->getObject()->getUserPointer());
				m_callbacks.region(*ourObject, true);

#if PRODUCTION == 0
				if (ms_profileRegionOfInfluenceActive)
					NP_PROFILER_BLOCK_LEAVE(profilerBlockRegionOfInfluenceActive);
#endif
			}
			break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case REGION_OF_INFLUENCE_INACTIVE:
			{
#if PRODUCTION == 0
				NP_PROFILER_BLOCK_DEFINE(profilerBlockRegionOfInfluenceInactive, "region of influence inactive");
				if (ms_profileRegionOfInfluenceInactive)
					NP_PROFILER_BLOCK_ENTER(profilerBlockRegionOfInfluenceInactive);
#endif

				const Object * ourObject = static_cast<const Object *>(getInstance()->getObject()->getUserPointer());
				m_callbacks.region(*ourObject, false);

#if PRODUCTION == 0
				if (ms_profileRegionOfInfluenceInactive)
					NP_PROFILER_BLOCK_LEAVE(profilerBlockRegionOfInfluenceInactive);
#endif
			}
			break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case INSTANCE_IMMEDIATE_REPORT:
			{
#if PRODUCTION == 0
				NP_PROFILER_BLOCK_DEFINE(profilerBlockInstanceImmediateReport, "immediate report");
				if (ms_profileInstanceImmediateReport)
					NP_PROFILER_BLOCK_ENTER(profilerBlockInstanceImmediateReport);
#endif

#ifdef _DEBUG
				++m_numberOfVisibleObjects;
#endif

				DPVS::Object * dpvsObject = getInstance()->getObject();
				const Appearance * ourAppearance = static_cast<const Appearance *>(dpvsObject->getUserPointer());
				Transform const *pose = 0;
#if COMMANDER_USE_DPVS_TRANSFORMS
				Transform world(Transform::IF_none);
				if (ms_useDpvsTransform && ourAppearance->getOwner())
				{
					DPVS::Matrix4x4 matrix;
					getInstance()->getObjectToCameraMatrix(matrix);
					Transform local(Transform::IF_none);
					RenderWorld::convertToTransform(matrix, local);
					world.multiply(m_cameraToWorld, local);
					pose = &world;
				}
#endif
				m_callbacks.immediate(*ourAppearance, pose);

#if PRODUCTION == 0
				if (ms_profileInstanceImmediateReport)
					NP_PROFILER_BLOCK_LEAVE(profilerBlockInstanceImmediateReport);
#endif
			}
			break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case INSTANCE_VISIBLE:
			{
#if PRODUCTION == 0
				NP_PROFILER_BLOCK_DEFINE(profilerBlockInstanceVisible, "instance visible");
				if (ms_profileInstanceVisible)
					NP_PROFILER_BLOCK_ENTER(profilerBlockInstanceVisible);
#endif

				DPVS::Object * dpvsObject = getInstance()->getObject();
				const Appearance * ourAppearance = static_cast<const Appearance *>(dpvsObject->getUserPointer());
				NOT_NULL(ourAppearance);
#if defined(_DEBUG) || defined(SWG_VISIBILITY_COMPARE)
				Object const *const ourObject = ourAppearance->getOwner();
#endif
#if defined(SWG_VISIBILITY_COMPARE)
				if (VisibilityProbe::current && ourObject && ourObject->isActive())
				{
					DPVS::Matrix4x4 matrix;
					getInstance()->getObjectToCameraMatrix(matrix);
					VisibilityProbe::visible(*dpvsObject, *ourAppearance, matrix, m_cameraToWorld);
				}
#endif
				Transform const *pose = 0;
#if COMMANDER_USE_DPVS_TRANSFORMS
				Transform world(Transform::IF_none);
				if (ms_useDpvsTransform)
				{
					DPVS::Matrix4x4 matrix;
					getInstance()->getObjectToCameraMatrix(matrix);
					Transform local(Transform::IF_none);
					RenderWorld::convertToTransform(matrix, local);
					world.multiply(m_cameraToWorld, local);
					pose = &world;
				}
#endif
				if (!m_callbacks.visible(*ourAppearance, pose))
				{
#if PRODUCTION == 0
					if (ms_profileInstanceVisible)
						NP_PROFILER_BLOCK_LEAVE(profilerBlockInstanceVisible);
#endif
					break;
				}

#ifdef _DEBUG
				++m_numberOfVisibleObjects;
				if (ms_renderFrames)
					m_camera->addDebugPrimitive(new FrameDebugPrimitive(UtilityDebugPrimitive::S_none, ourAppearance->getTransform_w(), 1.0f));

				if (ms_renderSpheres)
				{
					// get the sphere.  DPVS returns it in cell coordinate space.
					DPVS::Vector3 center;
					float radius;
					dpvsObject->getSphere(center, radius);

					if (ourObject->getAppearance()->debugRenderingEnabled())
					{
						// get the cell-to-world transform
						DPVS::Cell *dpvsCell = dpvsObject->getCell();
						DPVS::Matrix4x4 dpvsCellTransform;
						dpvsCell->getWorldToCellMatrix(dpvsCellTransform);
						Transform cellTransform(Transform::IF_none);
						RenderWorld::convertToTransform(dpvsCellTransform, cellTransform);

						m_camera->addDebugPrimitive(new SphereDebugPrimitive(UtilityDebugPrimitive::S_none, cellTransform, V3_TO_VECTOR(center), radius, 10, 50));
					}
				}
#endif

#if PRODUCTION == 0
				if (ms_profileInstanceVisible)
					NP_PROFILER_BLOCK_LEAVE(profilerBlockInstanceVisible);
#endif
			}
	 		break;

			////////////////////////////////////////////////////////////////////////////////////////////////////
		case REMOVAL_SUGGESTED:
			DpvsSceneModels::reportLeakedObject(Commander::getInstance()->getObject());
			break;
			
			////////////////////////////////////////////////////////////////////////////////////////////////////
		default:
			break;
	}; //lint !e788  //-- Command::* not used within switch
}

// ======================================================================
