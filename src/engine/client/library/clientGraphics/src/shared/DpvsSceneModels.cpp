#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/RenderWorld.h"
#include "DpvsSceneModels.h"
#include "SceneBounds.h"
#include "SceneModel.h"
#include "SceneInstance.h"
#include "SceneRegion.h"
#include "SceneChild.h"
#if defined(SWG_VISIBILITY_COMPARE)
#include "VisibilityProbe.h"
#include "sharedObject/CellProperty.h"
#include <cstring>
#endif

#include "sharedMath/AxialBox.h"
#include "sharedMath/Sphere.h"
#include "sharedMath/IndexedTriangleList.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/Object.h"
#ifdef SWG_NATIVE_SCENE
#include "NativeSceneHandles.h"
#include "sharedFoundation/ConfigFile.h"
#else
#include "dpvs.hpp"
#endif
#include <vector>

namespace
{
	DPVS::Model *ms_defaultModel;

	DPVS::SphereModel *createSphere(DPVS::Vector3 const &center, float radius)
	{
		DEBUG_WARNING(radius < 0.f, ("fetching dpvs sphere with radius < 0"));
		return NON_NULL(DPVS::SphereModel::create(center, SceneVisibility::sphereRadius(radius)));
	}
}

void DpvsSceneModels::install()
{
	ms_defaultModel = createSphere({0.f, 0.f, 0.f}, 1.f);
}

void DpvsSceneModels::remove()
{
	ms_defaultModel->release();
	ms_defaultModel = NULL;
}

void SceneVisibility::Model::reset()
{
	if (m_model)
	{
		m_model->release();
		m_model = 0;
	}
}

void SceneVisibility::Model::adopt(DPVS::Model *model)
{
	// A fetch owns a new reference even if it returned the same address.
	reset();
	m_model = model;
}

void SceneVisibility::Model::setBox(AxialBox const &box)
{
	adopt(RenderWorld::fetchBoxModel(box));
}

void SceneVisibility::Model::setSphere(Sphere const &sphere)
{
	adopt(RenderWorld::fetchSphereModel(sphere));
}

DPVS::Object *RenderWorld::createObjectWithDefaultModel(Appearance *owner)
{
	DPVS::Model *model = fetchDefaultModel();
	DPVS::Object *object = createObject(owner, model);
	model->release();
	return object;
}

void SceneVisibility::Model::setMesh(IndexedTriangleList const &mesh)
{
	adopt(RenderWorld::fetchMeshModel(mesh));
}

DPVS::Object *RenderWorld::createObject(Appearance *owner, SceneVisibility::Model const &model)
{
	return model.empty() ? createObjectWithDefaultModel(owner) : createObject(owner, model.m_model);
}

void RenderWorld::setWriteModel(DPVS::Object &object, SceneVisibility::Model const &model)
{
	if (!model.empty())
		object.setWriteModel(model.m_model);
}

void RenderWorld::clearWriteModel(DPVS::Object &object)
{
	object.setWriteModel(NULL);
}

bool RenderWorld::matchesModel(SceneVisibility::Model const &model, DPVS::Model const *handle)
{
	return model.m_model == handle;
}

void RenderWorld::setTestModel(DPVS::Object &object, SceneVisibility::Model const &model)
{
	object.setTestModel(model.m_model);
}

void SceneVisibility::Instance::create(Appearance &owner)
{
	IS_NULL(m_handle);
	m_handle = RenderWorld::createObjectWithDefaultModel(&owner);
}

void SceneVisibility::Instance::createUnbounded(Appearance &owner)
{
	IS_NULL(m_handle);
	m_handle = RenderWorld::createUnboundedObject(&owner);
}

void SceneVisibility::Instance::create(Appearance &owner, Model const &initial)
{
	IS_NULL(m_handle);
	m_handle = RenderWorld::createObject(&owner, initial);
}

void SceneVisibility::Instance::createSphere(Appearance &owner, Sphere const &sphere)
{
	Model model;
	model.setSphere(sphere);
	create(owner, model);
}

void SceneVisibility::Instance::createOriginSphere(Appearance &owner, float radius)
{
	IS_NULL(m_handle);
	m_handle = RenderWorld::createObject(&owner, radius);
}

void SceneVisibility::Instance::reset()
{
	if (m_handle)
	{
		DPVS::Object *handle = m_handle;
		m_handle = 0;
		IGNORE_RETURN(handle->release());
	}
}

void SceneVisibility::Instance::setEnabled(bool enabled) const
{
	m_handle->set(DPVS::Object::ENABLED, enabled);
}

void SceneVisibility::Instance::setUnbounded(bool unbounded) const
{
	m_handle->set(DPVS::Object::UNBOUNDED, unbounded);
}

void SceneVisibility::Instance::useDefaultTestModel() const
{
	DPVS::Model *model = RenderWorld::fetchDefaultModel();
	m_handle->setTestModel(model);
	IGNORE_RETURN(model->release());
}

void SceneVisibility::Instance::setTestSphere(Sphere const &sphere) const
{
	Model model;
	model.setSphere(sphere);
	setTestModel(model);
}

void SceneVisibility::Instance::setTestBox(AxialBox const &box) const
{
	Model model;
	model.setBox(box);
	setTestModel(model);
}

void SceneVisibility::Instance::createOrUpdateBox(Appearance &owner, AxialBox const &box)
{
	// Preserve parent links and cell membership when only the bounds change.
	if (empty())
		m_handle = RenderWorld::createObject(&owner, box);
	else
		setTestBox(box);
}

void SceneVisibility::Instance::setTestModel(Model const &model) const
{
	RenderWorld::setTestModel(*m_handle, model);
}

void SceneVisibility::Instance::setWriteModel(Model const &model) const
{
	RenderWorld::setWriteModel(*m_handle, model);
}

void SceneVisibility::Instance::clearWriteModel() const
{
	RenderWorld::clearWriteModel(*m_handle);
}

void SceneVisibility::Instance::requestPreRender() const
{
	m_handle->set(DPVS::Object::REPORT_IMMEDIATELY, true);
}

void SceneVisibility::Instance::suppressRender() const
{
	m_handle->set(DPVS::Object::INFORM_VISIBLE, false);
}

void SceneVisibility::Instance::linkChild(DPVS::Object &child) const
{
	// The first detail level can be built before its root in the control build.
	child.setVisibilityParent(m_handle);
}

// Keep the legacy API for callers that still own dPVS references.
// Each fetch returns one reference. Object creation borrows its model inputs.
DPVS::Model *RenderWorld::fetchDefaultModel()
{
	NOT_NULL(ms_defaultModel);
	ms_defaultModel->addReference();
	return ms_defaultModel;
}

// ----------------------------------------------------------------------

DPVS::SphereModel *RenderWorld::fetchSphereModel(float radius)
{
	return createSphere({0.f, 0.f, 0.f}, radius);
}

DPVS::SphereModel *RenderWorld::fetchSphereModel(const Sphere &sphere)
{
	Vector const &center = sphere.getCenter();
	return createSphere({center.x, center.y, center.z}, sphere.getRadius());
}

DPVS::OBBModel *RenderWorld::fetchBoxModel(const AxialBox &box)
{
	Vector const &low = box.getMin();
	Vector const &high = box.getMax();
	SceneVisibility::Bounds const input = {{low.x, low.y, low.z}, {high.x, high.y, high.z}};
	DEBUG_WARNING(SceneVisibility::inverted(input), ("fetching dpvs inverted box"));
	SceneVisibility::Bounds const bounds = SceneVisibility::boxBounds(input);
	DPVS::Vector3 const lower = {bounds.low.x, bounds.low.y, bounds.low.z};
	DPVS::Vector3 const upper = {bounds.high.x, bounds.high.y, bounds.high.z};
	return NON_NULL(DPVS::OBBModel::create(lower, upper));
}

DPVS::MeshModel *RenderWorld::fetchMeshModel(const IndexedTriangleList &indexedTriangleList, bool const clockwiseWindingOrder)
{
	DEBUG_FATAL(indexedTriangleList.getIndices().size() % 3 != 0, ("not an indexed triangle list"));
	static_assert(sizeof(Vector) == sizeof(DPVS::Vector3), "mesh vertex stride");
	static_assert(3 * sizeof(int) == sizeof(DPVS::Vector3i), "mesh index stride");
#ifdef SWG_NATIVE_SCENE
	bool const retain = ConfigFile::getKeyBool("ClientGraphics", "nativeOcclusion", false);
	if (indexedTriangleList.getVertices().empty() || indexedTriangleList.getIndices().empty())
		return new DPVS::MeshModel;
#endif
	DPVS::MeshModel *model = DPVS::MeshModel::create(
		reinterpret_cast<const DPVS::Vector3 *>(&indexedTriangleList.getVertices()[0]),
		reinterpret_cast<const DPVS::Vector3i *>(&indexedTriangleList.getIndices()[0]),
		static_cast<int>(indexedTriangleList.getVertices().size()),
		static_cast<int>(indexedTriangleList.getIndices().size()) / 3, clockwiseWindingOrder
#ifdef SWG_NATIVE_SCENE
		, retain
#endif
	);
	return NON_NULL(model);
}

// ----------------------------------------------------------------------

DPVS::Object *RenderWorld::createObject(Appearance *appearance, DPVS::Model *testModel)
{
	NOT_NULL(appearance);
	NOT_NULL(testModel);
	DPVS::Object *dpvsObject = DPVS::Object::create(testModel);
	NOT_NULL(dpvsObject);

#if DO_OBJECT_TRACKING
	DpvsSceneModels::track(dpvsObject);
#endif

	dpvsObject->setUserPointer(appearance);
	return dpvsObject;
}

// ----------------------------------------------------------------------

DPVS::Object *RenderWorld::createObject(Appearance *appearance, float testModelSphereRadius)
{
	DPVS::SphereModel *testModel = fetchSphereModel(testModelSphereRadius);
	DPVS::Object *result = createObject(appearance, testModel);
	testModel->release();
	return result;
}

// ----------------------------------------------------------------------

DPVS::Object *RenderWorld::createObject(Appearance *appearance, const AxialBox &box)
{
	DPVS::OBBModel *testModel = fetchBoxModel(box);
	DPVS::Object *result = createObject(appearance, testModel);
	testModel->release();
	return result;
}

// ----------------------------------------------------------------------

DPVS::Object *RenderWorld::createObject(Appearance *appearance, DPVS::Model *testModel, DPVS::Model *writeModel)
{
	NOT_NULL(appearance);
	NOT_NULL(testModel);
	DPVS::Object *dpvsObject = createObject(appearance, testModel);
	if (writeModel)
		dpvsObject->setWriteModel(writeModel);
	return dpvsObject;
}

// ----------------------------------------------------------------------

DPVS::Object *RenderWorld::createUnboundedObject(Appearance *appearance)
{
	NOT_NULL(appearance);
	DPVS::Model *testModel = fetchDefaultModel();
	DPVS::Object *dpvsObject = createObject(appearance, testModel);
	dpvsObject->set(DPVS::Object::UNBOUNDED, true);
	testModel->release();
	return dpvsObject;
}

// ----------------------------------------------------------------------

DPVS::RegionOfInfluence *RenderWorld::createRegionOfInfluence(Object *object, DPVS::Model *testModel)
{
	NOT_NULL(object);
	NOT_NULL(testModel);
	DPVS::RegionOfInfluence *dpvsRoi = DPVS::RegionOfInfluence::create(testModel);

#if DO_OBJECT_TRACKING
	DpvsSceneModels::track(dpvsRoi);
#endif

	NOT_NULL(dpvsRoi);
	dpvsRoi->setUserPointer(object);
	return dpvsRoi;
}

// ----------------------------------------------------------------------

DPVS::RegionOfInfluence *RenderWorld::createRegionOfInfluence(Object *object, float testModelSphereRadius)
{
	DPVS::SphereModel *testModel = fetchSphereModel(testModelSphereRadius);
	DPVS::RegionOfInfluence *result = createRegionOfInfluence(object, testModel);
	testModel->release();
	return result;
}

// ----------------------------------------------------------------------

DPVS::RegionOfInfluence *RenderWorld::createUnboundedRegionOfInfluence(Object *object)
{
	NOT_NULL(object);
	DPVS::Model *testModel = fetchDefaultModel();
	DPVS::RegionOfInfluence *dpvsRoi = createRegionOfInfluence(object, testModel);
	dpvsRoi->set(DPVS::Object::UNBOUNDED, true);
	testModel->release();
	return dpvsRoi;
}

void SceneVisibility::Region::createUnbounded(Object &owner)
{
	reset();
	m_handle = RenderWorld::createUnboundedRegionOfInfluence(&owner);
}

void SceneVisibility::Region::createSphere(Object &owner, Sphere const &sphere)
{
	reset();
	DPVS::SphereModel *model = RenderWorld::fetchSphereModel(sphere);
	m_handle = RenderWorld::createRegionOfInfluence(&owner, model);
	model->release();
}

void SceneVisibility::Region::createOriginSphere(Object &owner, float radius)
{
	reset();
	m_handle = RenderWorld::createRegionOfInfluence(&owner, radius);
}

void SceneVisibility::Region::setRadius(float radius)
{
	DPVS::SphereModel *model = RenderWorld::fetchSphereModel(radius);
	m_handle->setTestModel(model);
	model->release();
}

void SceneVisibility::Region::addTo(Object &owner) const
{
	owner.addDpvsObject(m_handle);
}

void SceneVisibility::Region::removeFrom(Object &owner) const
{
	owner.removeDpvsObject(m_handle);
}

void SceneVisibility::Region::reset()
{
	if (m_handle)
	{
		m_handle->release();
		m_handle = 0;
	}
}

void SceneVisibility::setChildEnabled(DPVS::Object *child, bool enabled)
{
	if (child)
		child->set(DPVS::Object::ENABLED, enabled);
}

bool SceneVisibility::childEnabled(DPVS::Object const &child)
{
	return child.test(DPVS::Object::ENABLED);
}

#if defined(SWG_VISIBILITY_COMPARE)
bool SceneVisibility::linkedTo(DPVS::Object const &child, DPVS::Object const *root)
{
	return root && child.getVisibilityParent() == root;
}

void SceneVisibility::comparisonPose(Object const &owner, VisibilityProbe::Matrix &pose)
{
	DPVS::Matrix4x4 currentPose;
	RenderWorld::convertToDpvsTransform(owner.getTransform_o2c(), owner.getScale(), currentPose, owner);
	static_assert(sizeof(pose.m) == sizeof(currentPose.m), "Matrix layout mismatch");
	std::memcpy(pose.m, currentPose.m, sizeof(pose.m));
}

bool SceneVisibility::acceptsParent(DPVS::Object const &child, Appearance const &root, VisibilityProbe::ParentReason &reason)
{
	using VisibilityProbe::ParentReason;
	DPVS::Object const *parent = child.getVisibilityParent();
	if (!parent)
		reason = ParentReason::Missing;
	else if (parent->getUserPointer() != &root)
		reason = parent->getUserPointer() ? ParentReason::OtherRoot : ParentReason::NoRoot;
	else if (parent->getCell() != child.getCell())
		reason = ParentReason::Cell;
	else if (parent->getVisibilityParent())
		reason = ParentReason::Nested;
	else if (parent->getWriteModel())
		reason = ParentReason::Writer;
	else if (parent->test(DPVS::Object::UNBOUNDED))
		reason = ParentReason::Unbounded;
	else
		return true;
	return false;
}

VisibilityProbe::RoomDetail SceneVisibility::inspectRoomParent(DPVS::Object const &child, DPVS::Object const *expected,
	Appearance const &appearance, Appearance const &root, Object const &owner)
{
	using VisibilityProbe::RoomDetail;
	if (!expected || expected == &child || child.getVisibilityParent() != expected)
		return RoomDetail::Unlinked;
	if (root.getOwner() != &owner || child.getUserPointer() != &appearance || !child.getCell() ||
		!childEnabled(child) || !childEnabled(*expected))
		return RoomDetail::Unsafe;
	VisibilityProbe::ParentReason reason;
	if (!acceptsParent(child, root, reason))
		return reason == VisibilityProbe::ParentReason::Writer ? RoomDetail::Writer : RoomDetail::Unsafe;
	return RoomDetail::Current;
}

bool SceneVisibility::canExcludeRoomMesh(DPVS::Object const &child, DPVS::Object const *root,
	Appearance const &mesh, Appearance const &detail, Object const &owner)
{
	if (inspectRoomParent(child, root, mesh, detail, owner) != VisibilityProbe::RoomDetail::Current ||
		child.getCell() != owner.getParentCell()->getDpvsCell() || child.getWriteModel() ||
		child.test(DPVS::Object::UNBOUNDED) || child.test(DPVS::Object::REPORT_IMMEDIATELY))
		return false;
	DPVS::Matrix4x4 actual, expected;
	child.getObjectToCellMatrix(actual);
	RenderWorld::convertToDpvsTransform(owner.getTransform_o2c(), owner.getScale(), expected, owner);
	for (int i = 0; i < 3; ++i)
		for (int j = 0; j < 4; ++j)
			if (actual.m[i][j] != expected.m[i][j])
				return false;
	return true;
}

void SceneVisibility::excludeRoomMesh(DPVS::Object &child)
{
	// Keep the handle alive until this synchronous query has returned.
	child.addReference();
	child.set(DPVS::Object::ENABLED, false);
}

bool SceneVisibility::restoreRoomMesh(DPVS::Object &child)
{
	child.set(DPVS::Object::ENABLED, true);
	bool const restored = childEnabled(child);
	child.release();
	return restored;
}

void SceneVisibility::inspectMissingParent(VisibilityProbe::Frame *frame, DPVS::Object const *child, DPVS::Object const *expected,
	Appearance const *appearance, Appearance const *root, Object const *owner, bool levelZero, bool stable)
{
	bool const owned = expected && expected != child && expected->getUserPointer() == root &&
		root->getOwner() == owner && child->getUserPointer() == appearance;
	bool const sameCell = owned && expected->getCell() && expected->getCell() == child->getCell();
	bool const safeRoot = sameCell && !expected->getVisibilityParent() && !expected->getWriteModel() &&
		!expected->test(DPVS::Object::UNBOUNDED) && childEnabled(*expected);
	VisibilityProbe::inspectMissingParent(frame, child, levelZero, stable, owned, sameCell, safeRoot);
}
#endif

bool DpvsSceneModels::disableForRender(DPVS::Object &object)
{
	// Only restore objects that this render actually disabled.
	if (!object.test(DPVS::Object::ENABLED))
		return false;
	object.set(DPVS::Object::ENABLED, false);
	return true;
}

void DpvsSceneModels::restoreAfterRender(DPVS::Object &object)
{
	object.set(DPVS::Object::ENABLED, true);
}

void DpvsSceneModels::disableLeakedObject(DPVS::Object *object)
{
	object->set(DPVS::Object::ENABLED, false);
	DPVS::Vector3 center;
	float radius;
	object->getSphere(center, radius);
	DEBUG_REPORT_LOG_PRINT(true, ("leaked DPVS object %08x [%f %f %f] %f\n", reinterpret_cast<int>(object),
		center.v[0], center.v[1], center.v[2], radius));

#ifdef _DEBUG
	Appearance *const appearance = static_cast<Appearance*>(object->getUserPointer());
	DEBUG_REPORT_LOG((appearance != NULL) && dynamic_cast<Appearance*>(appearance), ("|^= looks like this came from appearance template [%s], object template [%s].\n", appearance->getAppearanceTemplateName(), appearance->getOwner() ? appearance->getOwner()->getObjectTemplateName() : "<null owner object>"));
#endif
}
