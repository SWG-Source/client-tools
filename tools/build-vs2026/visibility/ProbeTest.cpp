#include "../../../src/engine/client/library/clientGraphics/src/shared/SceneRegion.h"
#include "../../../src/engine/client/library/clientGraphics/src/shared/SceneInstance.h"
#include "../../../src/engine/client/library/clientGraphics/src/shared/SceneModel.h"
#include <type_traits>
#include "../../../src/engine/client/library/clientGraphics/src/shared/SceneBounds.h"
#include "../../../src/engine/client/library/clientGraphics/src/shared/SceneVisibility.h"
#include "DepthChecks.h"
#include "VisibilityProbe.h"
#include "FrustumChecks.h"
#include "WorldDepth.h"
#include "StaticTrial.h"

namespace
{
	static_assert(sizeof(SceneVisibility::Region) == sizeof(void *), "one pointer per region");
	static_assert(!std::is_copy_constructible<SceneVisibility::Region>::value &&
		!std::is_copy_assignable<SceneVisibility::Region>::value, "unique region ownership");
	static_assert(!std::is_trivially_destructible<SceneVisibility::Region>::value,
		"region cleanup must run on destruction");
	static_assert(sizeof(SceneVisibility::Instance) == sizeof(void *), "one pointer per instance");
	static_assert(!std::is_copy_constructible<SceneVisibility::Instance>::value &&
		!std::is_copy_assignable<SceneVisibility::Instance>::value, "unique instance ownership");
	static_assert(!std::is_trivially_destructible<SceneVisibility::Instance>::value,
		"instance cleanup must run on destruction");
	static_assert(sizeof(SceneVisibility::Model) == sizeof(void *), "one pointer per cached model");
	static_assert(!std::is_copy_constructible<SceneVisibility::Model>::value &&
		!std::is_copy_assignable<SceneVisibility::Model>::value, "a cache cannot duplicate ownership");
	static_assert(!std::is_trivially_destructible<SceneVisibility::Model>::value,
		"template destruction must release the cached reference");
	using namespace VisibilityProbe;
	static_assert(keepNearOpening(.05f, .1f) && keepNearOpening(-.1f, .1f), "near doorway");
	static_assert(!keepNearOpening(-.2f, .1f) && !keepNearOpening(.2f, .1f), "outside near band");
	static_assert(overlapsPaddedViewport({1.002f,0,1.2f,1}, 1000, 500), "one pixel beyond right");
	static_assert(overlapsPaddedViewport({0,-1.3f,1,-1.006f}, 1000, 500), "within bottom margin");
	static_assert(!overlapsPaddedViewport({-1.3f,0,-1.006f,1}, 1000, 500), "beyond margin");
	static constexpr int testRoomOwner = 1, testOtherOwner = 2;
	static_assert(roomPropAttachment(&testRoomOwner, &testRoomOwner, false), "direct room resident");
	static_assert(roomPropAttachment(nullptr, &testRoomOwner, false), "unattached prop");
	static_assert(!roomPropAttachment(&testOtherOwner, &testRoomOwner, false), "nested attachment");
	static_assert(!roomPropAttachment(&testRoomOwner, &testRoomOwner, true), "child of cell owner");
	static_assert(SceneVisibility::sphereRadius(-1.f) == 0.1f &&
		SceneVisibility::sphereRadius(0.f) == 0.1f &&
		SceneVisibility::sphereRadius(0.01f) == 0.01f, "only nonpositive radii use a fallback");
	constexpr auto flatBox = SceneVisibility::boxBounds({{0.f, -1.f, 4.f}, {0.f, 2.f, 4.f}});
	static_assert(flatBox.low.x == -0.05f && flatBox.high.x == 0.f &&
		flatBox.low.y == -1.f && flatBox.high.y == 2.f &&
		flatBox.low.z == 4.f - 0.05f && flatBox.high.z == 4.f, "expand only flat axes downward");
	constexpr auto reversedBox = SceneVisibility::boxBounds({{-5.f, 2.f, 4.f}, {1.f, 1.f, 6.f}});
	static_assert(reversedBox.low.x == -0.05f && reversedBox.low.y == -0.05f &&
		reversedBox.low.z == -0.05f && reversedBox.high.x == 0.05f &&
		reversedBox.high.y == 0.05f && reversedBox.high.z == 0.05f, "replace inverted bounds");
	using SceneVisibility::PlacementChange;
	static_assert(bindsCell(PlacementChange::Registration) && bindsCell(PlacementChange::Cell)
		&& !bindsCell(PlacementChange::Transform), "movement preserves the current cell");
	static_assert(!usesUnitScale(PlacementChange::Registration, true)
		&& usesUnitScale(PlacementChange::Cell, true)
		&& usesUnitScale(PlacementChange::Transform, true), "skeletal scale after registration");
	static_assert(!usesUnitScale(PlacementChange::Registration, false)
		&& !usesUnitScale(PlacementChange::Cell, false)
		&& !usesUnitScale(PlacementChange::Transform, false), "ordinary owners keep scale");
	constexpr auto portalClip = SceneVisibility::clipRect(40, 71, 3, 5, 35, 29);
	static_assert(portalClip.x == 43 && portalClip.y == 76 && portalClip.width == 32 && portalClip.height == 24, "portal scissor");
	static_assert(SceneVisibility::clipRect(8, 9, 4, 2, 4, 3).width == 0, "empty portal");
	static_assert(!extraGridPoint(0,4) && !extraGridPoint(2,2), "original samples");
	static_assert(extraGridPoint(1,1) && extraGridPoint(4,2), "interior and edge");
	static_assert(gridPosition(-1,1,1) == -.5 && gridPosition(-1,1,4) == 1, "grid spacing");
	constexpr float a0[] = {-2,-2,0,4}, a1[] = {2,-2,0,4}, a2[] = {-2,2,0,4};
	static_assert(blocksRay(a0,a1,a2,-.25,-.25,5), "foreground");
	static_assert(!blocksRay(a0,a1,a2,.25,.25,5), "gap");
	static_assert(!blocksRay(a0,a1,a2,-.25,-.25,4), "equal depth");
	static_assert(!blocksRay(a0,a0,a0,0,0,5), "degenerate");
	static_assert(parentKind(ParentReason::Missing) == MeshKind::DetailParent, "reject Missing");
	static_assert(parentKind(ParentReason::NoRoot) == MeshKind::DetailParent, "reject NoRoot");
	static_assert(parentKind(ParentReason::OtherRoot) == MeshKind::DetailParent, "reject OtherRoot");
	static_assert(parentKind(ParentReason::Cell) == MeshKind::DetailParent, "reject Cell");
	static_assert(parentKind(ParentReason::Nested) == MeshKind::DetailParent, "reject Nested");
	static_assert(parentKind(ParentReason::Writer) == MeshKind::DetailWrite, "reject Writer");
	static_assert(parentKind(ParentReason::Unbounded) == MeshKind::DetailWrite, "reject Unbounded");
	// Synthetic depth layers: item 1 is behind terrain, 2 behind a wall,
	// 3 behind both, 4 only behind their union, 5 remains visible.
	constexpr float a3[] = {2,2,0,4};
	struct Layers
	{
		int pass = 0;
		constexpr bool hidden(Visibility::Bounds const &b) const
		{
			for (unsigned i = 0; i < 25; ++i)
			{
				double const x = gridPosition(b.rect.left, b.rect.right, i % 5);
				double const y = gridPosition(b.rect.bottom, b.rect.top, i / 5);
				if (!(pass != 2 && blocksRay(a0,a1,a2,x,y,b.nearestW)) &&
					!(pass != 1 && blocksRay(a3,a1,a2,x,y,b.nearestW)))
					return false;
			}
			return true;
		}
		constexpr void rebuild(bool terrain) { pass = terrain ? 1 : 2; }
	};

	constexpr bool checkLayers()
	{
		DepthCandidate items[5] = {};
		items[0].bounds = {{-.4f,-.4f,-.2f,-.2f},8};
		items[1].bounds = {{.2f,.2f,.4f,.4f},8};
		items[2].bounds = {{0,0,0,0},8}; // shared diagonal
		items[3].bounds = {{-.25f,-.25f,.25f,.25f},8};
		items[4].bounds = {{-.25f,-.25f,.25f,.25f},3}; // in front
		Layers layers;
		classifyDepth(items, 5, true, true, layers);
		return items[0].coverage == Coverage::Terrain && items[1].coverage == Coverage::Geometry &&
			items[2].coverage == Coverage::Either && items[3].coverage == Coverage::Combined &&
			items[4].coverage == Coverage::Clear;
	}
	static_assert(checkLayers(), "separate depth layers");
	constexpr bool singleLayer(bool terrain, bool geometry, Coverage expected)
	{
		DepthCandidate item = {{{-.2f,-.2f,.2f,.2f},8}, Coverage::Clear};
		Layers layers;
		classifyDepth(&item, 1, terrain, geometry, layers);
		return item.coverage == expected && layers.pass == 0;
	}
	static_assert(singleLayer(true, false, Coverage::Terrain), "terrain only");
	static_assert(singleLayer(false, true, Coverage::Geometry), "geometry only");
	static_assert(singleLayer(false, false, Coverage::Clear), "empty buffer");

	static_assert(decideProp(false, false, true, false) == PropDecision::Keep, "portal wins");
	static_assert(decideProp(false, true, false, false) == PropDecision::Fallback, "unknown bounds");
	static_assert(decideProp(true, false, false, false) == PropDecision::Fallback, "incomplete scan");
	static_assert(decideProp(false, false, false, true) == PropDecision::PortalOnly, "visible through another route");
	static_assert(decideProp(false, false, false, false) == PropDecision::Outside, "two independent rejections");

	constexpr Visibility::Rect rightBox = {1.1f,0,1.2f,.1f};
	static_assert(sameOutsideEdge(rightBox, rightBox, 1024, 512), "offscreen right");
	static_assert(!sameOutsideEdge(rightBox, {-2,0,-1.5f,.1f}, 1024, 512), "opposite edges");
	static_assert(!sameOutsideEdge(rightBox, {1.015625f,0,2,.1f}, 1024, 512), "eight pixel boundary");
	static_assert(!sameOutsideEdge(rightBox, rightBox, 0, 512), "invalid viewport");
	static_assert(roomTrialAllows(true, PropDecision::Outside, true, true, false, true), "eligible");
	static_assert(!roomTrialAllows(false, PropDecision::Outside, true, true, false, true), "marker required");
	static_assert(!roomTrialAllows(true, PropDecision::PortalOnly, true, true, false, true), "portal only");
	static_assert(!roomTrialAllows(true, PropDecision::Fallback, true, true, false, true), "fallback");
	static_assert(!roomTrialAllows(true, PropDecision::Outside, false, true, false, true), "unsafe context");
	static_assert(!roomTrialAllows(true, PropDecision::Outside, true, false, false, true), "edge mismatch");
	static_assert(!roomTrialAllows(true, PropDecision::Outside, true, true, true, true), "one per sample");
	static_assert(!roomTrialAllows(true, PropDecision::Outside, true, true, false, false), "cooldown");

	constexpr bool testContinuousRoom()
	{
		RoomVisit v;
		v.length = RoomVisit::longBurst;
		v.continuous = true;
		v.enter();
		for (unsigned i = 0; i < 27; ++i)
		{
			if (!v.due(i, 16, 500) || v.due(i, 0, 500))
				return false;
			unsigned const step = v.beginSample();
			if (step != 1 + i % 9 || !v.accept(step, 1, 2) || v.select(step, false) != (step > 1))
				return false;
		}
		if (!v.due(27, 16, 500) || v.select(v.beginSample(), false) ||
			!v.due(29, 32, 500) || v.select(v.beginSample(), false))
			return false;
		v.enter();
		return v.due(30, 16, 500) && !v.select(v.beginSample(), false) &&
			v.due(31, 500, 500) && !v.select(v.beginSample(), false);
	}
	static_assert(testContinuousRoom(), "continuous controls, duplicate views, gaps and cell changes");

	constexpr bool testLongRoomBurst()
	{
		RoomVisit v;
		v.length = RoomVisit::longBurst;
		v.enter();
		for (unsigned i = 1; i <= 9; ++i)
		{
			if (!v.due(i, 16, 500) || v.beginSample() != i ||
				!v.accept(i, 1, 2) || v.select(i, false) != (i > 1))
				return false;
		}
		return v.next == 1 && !v.due(10, 4499, 500) && v.due(300, 4500, 500) &&
			!v.select(v.beginSample(), false);
	}
	static_assert(testLongRoomBurst(), "one control, eight matched live frames, then cooldown");

	constexpr bool testRoomFrames()
	{
		RoomVisit v;
		v.enter();
		if (!v.due(10, 0, 500) || v.select(v.beginSample(), false) || v.due(10, 0, 500) ||
			!v.due(11, 16, 500) || !v.select(v.beginSample(), false) ||
			!v.due(12, 17, 500) || !v.select(v.beginSample(), false) || v.due(13, 1499, 500))
			return false;
		if (!v.due(100, 1500, 500) || v.select(v.beginSample(), false) || v.due(102, 32, 500) ||
			v.next != 1 || !v.due(200, 1500, 500) || v.select(v.beginSample(), false))
			return false;
		v.enter();
		if (v.due(201, 16, 500) || !v.due(0xffffffffu, 1500, 500) || v.select(v.beginSample(), false))
			return false;
		return v.due(0, 16, 500) && v.select(v.beginSample(), false) && !v.due(1, 500, 500) && v.next == 1;
	}
	static_assert(testRoomFrames(), "consecutive graphics frames, cooldown, cell changes and stalls");

	constexpr bool testMatchedRoomVisit()
	{
		RoomVisit v;
		v.enter();
		unsigned s = v.beginSample();
		if (!v.accept(s, 1, 10) || !v.accept(s, 2, 20) || !v.accept(s, 3, 30) ||
			v.accept(s, 4, 40) || v.select(s, false) || v.mask != 7)
			return false;
		s = v.beginSample();
		if (v.accept(s, 1, 20) || v.accept(s, 4, 10) || !v.accept(s, 3, 30) ||
			v.accept(s, 3, 30) || !v.accept(s, 1, 10) || v.mask != 5 || !v.select(s, false))
			return false;
		s = v.beginSample();
		return !v.accept(s, 2, 20) && v.accept(s, 3, 30) && v.mask == 4;
	}
	static_assert(testMatchedRoomVisit(), "live meshes must survive every preceding sample");

	constexpr bool testRoomVisit()
	{
		RoomVisit visit;
		visit.enter();
		if (visit.select(visit.beginSample(), false) || !visit.select(visit.beginSample(), false) ||
			!visit.select(visit.beginSample(), false) || visit.select(visit.beginSample(), false))
			return false;
		visit.enter();
		if (visit.id != 2 || visit.select(visit.beginSample(), false))
			return false;
		visit.beginSample();
		return !visit.select(visit.beginSample(), false) && !visit.select(visit.beginSample(), true);
	}
	static_assert(testRoomVisit(), "control after room change, empty sample or failure");

	constexpr bool testRoomBatch()
	{
		RoomSchedule schedule;
		return !schedule.selectMember(0, false, 0) && !schedule.selectMember(1, false, 0) &&
			schedule.selectMember(0, false, 1) && schedule.selectMember(1, true, 1) &&
			schedule.selectMember(2, true, 1) && !schedule.selectMember(0, false, 1001);
	}
	static_assert(testRoomBatch(), "one decision per indoor query");

	constexpr bool testRoomSchedule()
	{
		RoomSchedule schedule;
		if (schedule.select(0) || !schedule.select(500) || schedule.select(1000) ||
			schedule.select(1499) || !schedule.select(1500) || schedule.select(5000))
			return false;
		schedule.failed = true;
		return !schedule.select(6000) && !schedule.select(8000);
	}
	static_assert(testRoomSchedule(), "control first, cooldown and failed restoration");
	constexpr bool testRoomChecks()
	{
		for (unsigned flags = 0; flags < 64; ++flags)
		{
			for (unsigned source = 0; source <= static_cast<unsigned>(RoomBlock::Ready); ++source)
			{
				RoomBlock const result = roomCheck(flags & 1, flags & 2, flags & 4, flags & 8,
					flags & 16, flags & 32, static_cast<RoomBlock>(source));
				if ((result == RoomBlock::Ready) != (flags == 29 && source == static_cast<unsigned>(RoomBlock::Ready)))
					return false;
			}
		}
		return true;
	}
	static_assert(testRoomChecks(), "diagnostic reasons must preserve eligibility");
	static_assert(roomCheck(false, true, true, true, true, true, RoomBlock::Ready) == RoomBlock::Secondary, "first failure");
	static_assert(roomCheck(true, false, true, true, false, false, RoomBlock::Pose) == RoomBlock::Pose, "pose failure");

	constexpr bool testRoomReports()
	{
		RoomCounts counts;
		unsigned mismatch = 0;
		bool seen = false, outsideSeen = false;
		counts.report(false, true, seen, mismatch);
		if (seen || mismatch != 1)
			return false;
		counts.report(true, true, seen, mismatch);
		counts.report(true, true, seen, mismatch);
		counts.report(true, false, outsideSeen, mismatch);
		return seen && outsideSeen && counts.matched == 1 && counts.rejectedSeen == 1;
	}
	static_assert(testRoomReports(), "cell mismatch, duplicate child and rejected owner");
	constexpr bool testDoorway()
	{
		Visibility::Rect first = widenPortal({-.9f,-.5f,-.1f,.5f},2,1024,512);
		Visibility::Rect second{}, clipped{};
		return Visibility::intersect(first, {-.5f,-.25f,.5f,.25f}, second) &&
			Visibility::intersect(second, {-.4f,-.1f,-.2f,.1f}, clipped) &&
			!Visibility::intersect(second, {.2f,-.1f,.4f,.1f}, clipped) &&
			!Visibility::intersect(second, {-.8f,-.1f,-.6f,.1f}, clipped) &&
			Visibility::intersect(second, {-.098f,0,.2f,.1f}, clipped);
	}
	static_assert(testDoorway(), "two successive room openings with margin");
	// The adapter and independent scan must see exactly the same off-axis view.
	constexpr SceneVisibility::Viewport viewport = {1280,720,true,true};
	constexpr Point upperLeft = {-3,2,1}, lowerRight = {4,-5,1};
	constexpr auto scene = SceneVisibility::perspective(viewport, upperLeft, lowerRight, 2048, false, true);
	static_assert(scene.left == -3 && scene.right == 4 && scene.top == 2 && scene.bottom == -5, "asymmetric frustum");
	static_assert(scene.nearZ == 1 && scene.farZ == 2048 && scene.portalDepth == 8, "camera planes and recursion");
	static_assert(!scene.minimumCoverage && scene.viewport.matches(viewport), "default view");
	static_assert(!viewport.matches({1280,721,true,true}) && !viewport.matches({1281,720,true,true}), "resize");
	static_assert(!viewport.matches({1280,720,false,true}) && !viewport.matches({1280,720,true,false}), "culling flags");
	constexpr auto locked = SceneVisibility::perspective(viewport, upperLeft, lowerRight, 2048, true, false);
	static_assert(locked.portalDepth == 0 && locked.minimumCoverage, "disabled traversal and coverage filter");
	constexpr Projection view = {-1,-1,1,1,1,1024,512};
	static_assert(worldCandidate({0,0,5}, 1, view, 20), "inside");
	static_assert(worldCandidate({0,0,21}, 1, view, 20), "far tangent");
	static_assert(!worldCandidate({0,0,22}, 1, view, 20), "past far plane");
	static_assert(!worldCandidate({0,0,-1}, 1, view, 20), "behind");
	static_assert(worldCandidate({6,0,5}, 1, view, 20), "partial sphere");
	static_assert(!worldCandidate({0,-9,5}, 1, view, 20), "below view");
	static_assert(!worldCandidate({-4,0,5}, 1, {0,-1,2,1,1,1024,512}, 20), "off-axis");
	static_assert(classifyEdge({2,2,3,3},true,2,1.5f,1) == EdgeCase::NearPlane, "near sentinel");
	static_assert(classifyEdge({0,0,1,1},false,1.5f,1,1) == EdgeCase::NearPlane, "biased depth");
	static_assert(classifyEdge({1,0,2,1},false,80,78,1) == EdgeCase::Outside, "touch only");
	static_assert(classifyEdge({-2,-2,-.9f,-.9f},false,63,61,1) == EdgeCase::Close, "close corner");
	static_assert(classifyEdge({-2,-2,-.9f,-.9f},false,64,62,1) == EdgeCase::Partial, "far corner");
	static_assert(classifyEdge({0,0,1,1},false,64,62,1) == EdgeCase::Padding, "padding only");
	static_assert(gridResult(true, true, true) == GridResult::Earlier, "all rays early");
	static_assert(gridResult(true, false, true) == GridResult::Later, "extra rays late");
	static_assert(gridResult(false, true, true) == GridResult::Later, "original rays late");
	static_assert(gridResult(true, false, false) == GridResult::Gap, "clear extra ray");
	static_assert(!availableAtReport(0, 0), "empty history");
	static_assert(availableAtReport(2, 3), "last earlier mesh");
	static_assert(!availableAtReport(3, 3), "first later mesh");
	// 1024 x 512 gives exact binary boundaries at 1 + 2 pixels.
	constexpr auto padded = widenPortal({0,0,.5f,.5f}, 2, 1024, 512);
	static_assert(padded.left == -1.f/256 && padded.bottom == -1.f/128, "two pixels per side");
	static_assert(padded.right == .5f+1.f/256 && padded.top == .5f+1.f/128, "asymmetric viewport");
	static_assert(widenPortal({0,0,1,1},8,1024,512).left == -1.f/64, "eight pixels");
	static_assert(widenPortal({0,0,1,1},8,0,512).top == 1, "invalid viewport");
	static_assert(classifyNeighbor(false,{0,0,1,1},false,1024,512) == NeighborMiss::Unreachable, "Unreachable");
	static_assert(classifyNeighbor(true,{2,2,3,3},true,1024,512) == NeighborMiss::Near, "Near");
	static_assert(classifyNeighbor(true,{1,0,2,1},false,1024,512) == NeighborMiss::Edge, "Edge");
	static_assert(classifyNeighbor(true,{2,2,3,3},false,1024,512) == NeighborMiss::Outside, "Outside");
	static_assert(classifyNeighbor(true,{-.5f,0,2,1},false,1024,512) == NeighborMiss::Window, "Window");
	static_assert(retryScreen({1,0,2,1},false,1024,512) == ScreenResult::Margin, "touch");
	static_assert(retryScreen({-2,0,-1.00390625f,1},false,1024,512) == ScreenResult::Margin, "left");
	static_assert(retryScreen({0,1.0078125f,1,2},false,1024,512) == ScreenResult::Margin, "top");
	static_assert(retryScreen({0,-2,1,-1.0078125f},false,1024,512) == ScreenResult::Margin, "bottom");
	static_assert(retryScreen({1.00390625f,1.0078125f,2,2},false,1024,512) == ScreenResult::Margin, "corner");
	static_assert(retryScreen({1.004f,1.007f,2,2},false,1024,512) == ScreenResult::Outside, "past right");
	static_assert(retryScreen({1.003f,1.008f,2,2},false,1024,512) == ScreenResult::Outside, "past top");
	static_assert(retryScreen({1.003f,0,2,1},false,2048,512) == ScreenResult::Outside, "resolution");
	static_assert(retryScreen({1,0,2,1},true,1024,512) == ScreenResult::BehindNear, "near plane");
	static_assert(retryScreen({1,0,2,1},false,0,512) == ScreenResult::Outside, "invalid width");
}

int main(int argc, char **)
{
	using namespace VisibilityProbe;
	int cells[3] = {};
	Projection const projection = {-1,-1,1,1,1,1024,512};
	if (argc == 7)
	{
		Frame *room = begin(cells, true, projection);
		if (!room || nextCell(room) != cells || nextCell(room) || !beginRooms(room))
			return 13;
		beginWorldScan(room, 0, 0);
		int props[4] = {};
		for (int &prop : props)
			roomOwner(room, cells, &prop, {20,0,8}, .2f, 100, false);
		finishRooms(room, false);
		reportCell(room, cells);
		Matrix const pose = {{{1,0,0,0},{0,1,0,0},{0,0,1,0},{0,0,0,1}}};
		for (int i = 0; i != 4; ++i)
		{
			auto const id = props+i;
			reportObject(room, cells, pose, {i == 0 ? 0.f : 20.f,0,8}, .2f, false, false,
				"Prop", id, false, &pose, &pose, nullptr, id, i == 1);
			if (skipRoomDraw(room, id, id, cells+1, true, false) ||
				skipRoomDraw(room, id, id, cells, i != 1, false, RoomDetail::Current) != (i == 2) ||
				skipRoomDraw(room, id, id, cells, true, false))
				return 14;
		}
		finish(room);
		return 0;
	}
	Frame *f = begin(cells, false, projection);
	if (argc == 1)
		return f || useAuxiliaryWearables() ? 1 : 0;
	if (parentFirstEnabled() != (argc >= 5) || staticTrialEnabled() != (argc == 4 || argc == 6))
		return 11;
	if (parentFirstEnabled())
	{
		recordInitialLink(true);
		recordInitialLink(false);
	}
	if (useAuxiliaryWearables() != (argc >= 3))
		return 5;
	if (useAuxiliaryWearables())
		recordAuxiliaryWearable(true, false);
	if (!f || nextCell(f) != cells || begin(cells, false, projection))
		return 2;
	beginWorldScan(f, 6, 6);
	int extraOwners[3] = {};
	worldOwner(f, extraOwners, {0,0,8}, .2f, 100);
	worldOwner(f, extraOwners+1, {0,0,2}, .2f, 100);
	worldOwner(f, extraOwners+2, {0,0,1}, .2f, 100);
	worldOwner(f, cells, {0,0,8}, 1, 100);
	worldOwner(f, cells+1, {20,0,2}, 1, 100);
	worldOwner(f, cells+2, {0,0,0}, 0, 100);
	Point const door[] = {{-1.8f,-1,2},{-.2f,-1,2},{-.2f,1,2},{-1.8f,1,2}};
	portal(f, cells+1, door, 4, false);
	portal(f, cells+2, door, 4, true);
	if (nextCell(f) != cells+1 || nextCell(f))
		return 3;
	if (!beginRooms(f) || roomKey(f, 1) != cells+1 || roomKey(f, 2) || hasRoom(f, cells+2))
		return 12;
	int roomOwners[5] = {};
	roomOwner(f, cells, cells, {0,0,8}, .2f, 100, false);
	roomOwner(f, cells, cells, {0,0,8}, .2f, 100, false);
	roomOwner(f, cells+1, roomOwners, {}, 0, 100, true);
	roomOwner(f, cells+1, roomOwners+1, {-4,0,8}, .2f, 100, false);
	roomOwner(f, cells+1, roomOwners+2, {4,0,8}, .2f, 100, false);
	roomOwner(f, cells, roomOwners+3, {20,0,8}, .2f, 100, false);
	roomOwner(f, cells, roomOwners+4, {}, 0, 100, false);
	finishRooms(f, false);
	for (int &cell : cells)
		reportCell(f, &cell);
	Matrix const m = {{{1,0,0,0},{0,1,0,0},{0,0,1,0},{0,0,0,1}}};
	Point const wall[] = {{-2,-2,4},{2,-2,4},{2,2,4},{-2,2,4}};
	int const indices[] = {0,1,2,0,2,3};
	if (requestTerrain(f, cells+1) || !requestTerrain(f, cells))
		return 4;
	// Deliberately inconsistent bounds to exercise the own-mesh replay.
	reportObject(f, cells, m, {0,0,8}, .2f, false, false, "class TestChunk", cells, false, &m);
	occluder(f, cells, m, wall, 4, indices, 6, true);
	reportObject(f, cells, m, {20,0,2}, .2f, true);
	reportObject(f, cells, m, {0,0,8}, .2f, true, true);
	if (skipStaticDraw(f, cells+2, rejectParent(f, ParentReason::Nested, true)) ||
		skipStaticDraw(f, cells+2, rejectParent(f, ParentReason::Writer, false)))
		return 9;
	// Straddles the right edge beyond the wall. Always retained.
	reportObject(f, cells, m, {80,0,80}, .2f, false, false, "Border", cells+2, false, &m, &m);
	if (skipStaticDraw(f, cells+2))
		return 8;
	// This near target is hidden without the depth margin. It must draw.
	reportObject(f, cells, m, {0,0,4.5f}, .2f, false, false, "Edge", cells+2, false, &m, &m);
	if (skipStaticDraw(f, cells+2))
		return 7;
	reportObject(f, cells, m, {0,0,80}, .2f, false, false, "Unknown", cells+2, false, &m, &m);
	// A covered, independently verified child still draws without a parent.
	inspectMissingParent(f, cells+2, true, true, true, true, true);
	if (skipStaticDraw(f, cells+2, rejectParent(f, ParentReason::Missing, true)))
		return 10;
	if (skipStaticDraw(f, cells+1) || skipStaticDraw(f, cells+2) != (argc == 4 || argc == 6) || skipStaticDraw(f, cells+2))
		return 6;
	Matrix owner = m;
	owner.m[0][0] = 1.2f;
	reportObject(f, cells, m, {0,0,8}, .2f, false, false, "Actor", nullptr, true, &owner, &m);
	// One alternate pose moves a model in front of the wall, the other behind.
	Matrix closer = m, farther = m;
	closer.m[2][3] = -6;
	farther.m[2][3] = 6;
	CellPose const localError = {m, closer, true, true, true, true, false};
	CellPose const localMatch = {m, m, true, false, true, false, true};
	recordWrite(cells+1, cells, closer.m, WritePath::Registration);
	recordWrite(cells+1, cells, m.m, WritePath::Transform);
	reportObject(f, cells, m, {0,0,8}, .2f, false, false, "Moving", cells+1, true, &closer, &closer, &localError, cells);
	reportObject(f, cells, m, {0,0,2}, .2f, false, false, "Moving", nullptr, true, &farther, &farther, &localMatch);
	reportObject(f, cells, m, {0,0,2}, .2f);
	reportObject(f, cells, m, {0,0,.9f}, .2f);
	reportObject(f, cells+1, m, {-4,0,8}, .2f, false, false, "Unknown", nullptr, false, nullptr, nullptr, nullptr, roomOwners+1);
	// Left edge falls just over one pixel to the right of the opening.
	static_assert(-.76f / 7.8f > -.1f && -.76f / 7.8f < -.1f + 4.f / 1024, "portal margin fixture");
	reportObject(f, cells+1, m, {-.56f,0,8}, .2f);
	reportObject(f, cells+1, m, {4,0,8}, .2f, false, false, "Unknown", nullptr, false, nullptr, nullptr, nullptr, roomOwners+2);
	reportObject(f, cells+2, m, {0,0,8}, .2f);
	reportObject(f, cells, m, {8.21f,0,8}, .1f);
	reportObject(f, cells, m, {12,0,8}, .1f);
	reportObject(f, cells, m, {0,0,.5f}, .1f);
	finish(f);
	return 0;
}
