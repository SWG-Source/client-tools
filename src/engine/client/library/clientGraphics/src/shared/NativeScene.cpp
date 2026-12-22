#include "clientGraphics/FirstClientGraphics.h"
#include "NativeSceneHandles.h"
#include "NativeDepth.h"
#include "NativeCoverage.h"
#include "clientGraphics/ConfigClientGraphics.h"
#include "sharedFoundation/ConfigFile.h"
#include "SceneVisibility.h"
#include "SceneVisibilityCallbacks.h"
#include "clientGraphics/RenderWorldCamera.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/Object.h"
#include "sharedObject/Portal.h"
#include "sharedObject/PortalProperty.h"
#include "sharedMath/IndexedTriangleList.h"
#include "FrustumChecks.h"
#include <map>
#include <cfloat>
#include "SceneChild.h"
#include "NativeStats.h"

namespace SceneVisibility
{
	bool nativeOcclusionEnabled()
	{
		return ConfigFile::getKeyBool("ClientGraphics", "nativeOcclusion", true);
	}

	namespace
	{
		using Handle = DPVS::Object;
		using Token = DPVS::Link<Handle>;
		using CellToken = DPVS::Link<DPVS::Cell>;
		using Visibility::Rect;

		class NativeCamera final : public Camera
		{
			Callbacks &callbacks;
			bool const occlusionEnabled = nativeOcclusionEnabled();
			bool const coverageTrial = ConfigFile::getKeyBool("ClientGraphics", "nativeMinimumCoverage", false);
			NativeStats stats{ConfigFile::getKeyBool("ClientGraphics", "nativeVisibilityStats", false)};
			NativeDepth depth;

			DPVS::Vector3 cameraPoint(DPVS::Cell const &cell, DPVS::Vector3 const &local) const
			{
				auto const world = cell.pose.point(local);
				auto const p = camera.rotateTranslate_p2l(Vector(world.v[0],world.v[1],world.v[2]));
				return {p.x,p.y,p.z};
			}

			void buildDepth(DPVS::Cell const &cell, std::vector<Rect> const &windows)
			{
				depth.reset(view);
				for (auto *item : cell.members)
				{
					if (item->kind != Handle::Draw || !item->writer || item->test(Handle::UNBOUNDED) ||
						!candidate(*item,cell,windows)) continue;
					auto const *mesh = item->writer->mesh();
					if (mesh)
						depth.add(*mesh,[&](DPVS::Vector3 const &p) { return cameraPoint(cell,item->pose.point(p)); });
				}
			}

			bool filtered(Handle const &item, DPVS::Cell const &cell, bool testDepth, bool testSize)
			{
				if (item.kind != Handle::Draw || !item.model || item.writer ||
					item.test(Handle::REPORT_IMMEDIATELY) || item.test(Handle::UNBOUNDED) || item.hasWriterAncestor()) return false;
				DPVS::Vector3 local;
				float r;
				item.getSphere(local,r);
				auto const c = cameraPoint(cell,local);
				if (testDepth && depth.hidden(c,r))
				{
					if (stats.frequency) ++stats.counts.depthSkipped;
					return true;
				}
				if (!testSize) return false;
				if (stats.frequency) ++stats.counts.sizeTested;
				if (!belowCoverage(view,c.v[0],c.v[1],c.v[2],r,
					ConfigClientGraphics::getDpvsMinimumObjectWidth(),
					ConfigClientGraphics::getDpvsMinimumObjectHeight())) return false;
				auto const *parent = item.visibilityParent();
				bool const unsafe = parent && (parent->getCell() != &cell || parent->visibilityParent() ||
					parent->test(Handle::UNBOUNDED) || !parent->getUserPointer());
				auto const &appearance = *static_cast<Appearance const *>(item.getUserPointer());
				auto const kind = unsafe ? CoverageKind::Unstable : classifyCoverage(appearance,item,parent);
				if (stats.frequency) ++stats.counts.coverage[int(kind)];
				if (!skipCoverage(kind)) return false;
				if (stats.frequency) ++stats.counts.smallSkipped;
				return true;
			}
			CellToken origin;
			Transform camera;
			View view;
			int x = 0, y = 0;

			Visibility::Bounds opening(Portal const &door, Object const &owner) const
			{
				Visibility::Bounds bounds = {{FLT_MAX,FLT_MAX,-FLT_MAX,-FLT_MAX},FLT_MAX};
				float farthest = -FLT_MAX;
				auto const &vertices = door.getGeometry().getVertices();
				if (vertices.empty()) return {};
				for (auto const &vertex : vertices)
				{
					Vector const v = camera.rotateTranslate_p2l(owner.rotateTranslate_o2w(vertex));
					if (!Visibility::finiteValue(v.x) || !Visibility::finiteValue(v.y) || !Visibility::finiteValue(v.z)) return {};
					bounds.nearestW = (std::min)(bounds.nearestW, v.z);
					farthest = (std::max)(farthest, v.z);
					if (v.z <= view.nearZ) continue;
					float const u = (2*view.nearZ*v.x/v.z - view.right - view.left)/(view.right-view.left);
					float const t = (2*view.nearZ*v.y/v.z - view.top - view.bottom)/(view.top-view.bottom);
					bounds.rect.left = (std::min)(bounds.rect.left, u);
					bounds.rect.right = (std::max)(bounds.rect.right, u);
					bounds.rect.bottom = (std::min)(bounds.rect.bottom, t);
					bounds.rect.top = (std::max)(bounds.rect.top, t);
				}
				if (farthest < -view.nearZ) return {{2,2,3,3},view.nearZ+1};
				return bounds;
			}

			bool candidate(Handle const &item, DPVS::Cell const &cell, std::vector<Rect> const &windows) const
			{
				if (!item.getUserPointer() || !item.enabled() || item.getCell() != &cell) return false;
				if (!view.viewport.frustum || item.test(Handle::UNBOUNDED) || !item.model) return true;
				DPVS::Vector3 local;
				float radius;
				item.getSphere(local, radius);
				auto const world = cell.pose.point(local);
				Vector const center = camera.rotateTranslate_p2l(Vector(world.v[0],world.v[1],world.v[2]));
				if (!Visibility::finiteValue(radius) || !Visibility::finiteValue(center.x) || !Visibility::finiteValue(center.y) ||
					!Visibility::finiteValue(center.z) || radius <= 0) return true;
				for (Rect const &w : windows)
				{
					float const dx = .5f*(view.right-view.left), dy = .5f*(view.top-view.bottom);
					VisibilityProbe::Projection const frustum = {
						view.left+(1+w.left)*dx, view.bottom+(1+w.bottom)*dy,
						view.left+(1+w.right)*dx, view.bottom+(1+w.top)*dy,
						view.nearZ, view.viewport.width, view.viewport.height};
					if (VisibilityProbe::worldCandidate({center.x,center.y,center.z},radius,frustum,view.farZ)) return true;
				}
				return false;
			}

			void collect(size_t source, std::vector<CellToken> &cells, std::vector<Visibility::Cell> &graph,
				std::map<DPVS::Cell *,size_t> &ids, std::vector<std::vector<Token>> &doors)
			{
				auto const &cell = *static_cast<CellProperty const *>((*cells[source])->getUserPointer());
				for (int i = 0; i < cell.getNumberOfPortalObjects(); ++i)
				{
					auto const &entry = cell.getPortalObject(i);
					if (!entry.portalList || !entry.portalProperty) continue;
					auto const &owner = entry.attached ? entry.portalProperty->getOwner() : cell.getOwner();
					for (Portal *door : *entry.portalList)
					{
						if (!door || door->isDisabled() || door->isClosed() || !door->getNeighbor()) continue;
						auto const *target = door->getNeighbor()->getParentCell();
						auto *next = target ? target->getDpvsCell() : nullptr;
						if (!next) continue;
						auto const b = opening(*door, owner);
						if (!Visibility::uncertain(b,view.nearZ) &&
							!VisibilityProbe::overlapsPaddedViewport(b.rect,view.viewport.width,view.viewport.height))
							continue;
						auto const added = ids.insert(std::make_pair(next,cells.size()));
						if (added.second)
						{
							cells.push_back(next->life);
							graph.push_back(Visibility::Cell());
							doors.push_back(std::vector<Token>());
						}
						graph[source].exits.push_back({added.first->second,b,true});
						auto *handle = door->getDpvsObject();
						doors[source].push_back(handle && handle->test(Handle::REPORT_IMMEDIATELY) ?
							handle->life : Token());
					}
				}
			}

			static CellProperty const *property(CellToken const &cell)
			{
				return *cell ? static_cast<CellProperty const *>((*cell)->getUserPointer()) : nullptr;
			}

			void prepare(CellToken const &cell, std::vector<Rect> const &windows)
			{
				auto const *room = property(cell);
				if (!room) return;
				callbacks.cellVisible(*room);
				if (!*cell) return;
				std::vector<Token> immediate;
				for (Handle *item : (*cell)->members)
					if (item->kind == Handle::Draw && item->test(Handle::REPORT_IMMEDIATELY) &&
						candidate(*item, **cell, windows))
						immediate.push_back(item->life);
				for (auto const &token : immediate)
					if (*token && *cell && (*token)->getCell() == *cell && (*token)->enabled())
						callbacks.immediate(*static_cast<Appearance const *>((*token)->getUserPointer()));
			}

			// Both sphere centers are in the current cell. Keep unbounded regions
			// active for every draw and scope local lights, reticles and shadows.
			static bool overlaps(Handle const &a, Handle const &b)
			{
				if (a.test(Handle::UNBOUNDED) || b.test(Handle::UNBOUNDED) || !a.model || !b.model)
					return true;
				DPVS::Vector3 ca, cb;
				float ra, rb;
				a.getSphere(ca, ra);
				b.getSphere(cb, rb);
				float const dx = ca.v[0]-cb.v[0], dy = ca.v[1]-cb.v[1], dz = ca.v[2]-cb.v[2];
				return dx*dx + dy*dy + dz*dz <= (ra+rb)*(ra+rb);
			}

			void submit(CellToken const &cell, std::vector<Rect> const &windows, bool nested)
			{
				auto const *room = property(cell);
				if (!room) return;
				bool const testDepth = occlusionEnabled && !nested && view.viewport.occlusion && view.viewport.frustum;
				bool const testSize = !nested && (coverageTrial || view.minimumCoverage) && view.viewport.frustum;
				long long const before = stats.frequency ? NativeStats::now() : 0;
				if (testDepth) buildDepth(**cell,windows);
				long long const selection = stats.frequency && testDepth ? NativeStats::now() : before;
				if (stats.frequency) stats.counts.build += selection-before;
				std::vector<Token> regions, draws;
				for (Handle *item : (*cell)->members)
				{
					if (item->kind == Handle::Door || !item->test(Handle::INFORM_VISIBLE) ||
						!candidate(*item,**cell,windows)) continue;
					if (stats.frequency && item->kind == Handle::Draw) ++stats.counts.candidates;
					if ((testDepth || testSize) && filtered(*item,**cell,testDepth,testSize)) continue;
					(item->kind == Handle::Region ? regions : draws).push_back(item->life);
				}
				if (stats.frequency) stats.counts.select += NativeStats::now()-selection;
				if (nested)
				{
					// Pushing may flush the previous cell. Only clip after the push.
					callbacks.enterPortal(*room);
					if (callbacks.usesScissor())
					{
						auto const rect = Visibility::cellScissor(windows,view.viewport.width,view.viewport.height);
						callbacks.setScissor(rect.left,rect.top,rect.right,rect.bottom);
					}
				}
				std::vector<bool> active(regions.size(), false);
				for (auto const &token : draws)
				{
					Handle const *item = *token;
					if (!item || !*cell || item->getCell() != *cell || !item->enabled() || !item->getUserPointer())
						continue;
					for (size_t i = 0; i < regions.size(); ++i)
					{
						auto *region = *regions[i];
						if (!region || !region->getUserPointer()) continue;
						bool const needed = region->getCell() == *cell && region->enabled() && overlaps(*region,*item);
						if (needed != active[i])
						{
							callbacks.region(*static_cast<Object const *>(region->getUserPointer()),needed);
							active[i] = needed;
						}
					}
					if (*token && *cell && (*token)->getCell() == *cell)
					{
						if (stats.frequency) ++stats.counts.submitted;
						callbacks.visible(*static_cast<Appearance const *>((*token)->getUserPointer()));
					}
				}
				for (size_t i = 0; i < regions.size(); ++i)
					if (active[i] && *regions[i] && (*regions[i])->getUserPointer())
						callbacks.region(*static_cast<Object const *>((*regions[i])->getUserPointer()),false);
				if (nested)
				{
					// The sorter draws queued primitives while popping this cell.
					callbacks.leavePortal();
					callbacks.setScissor(0,0,view.viewport.width,view.viewport.height);
				}
			}

		public:
			explicit NativeCamera(Callbacks &c) : callbacks(c), view() {}
			void configure(RenderWorldCamera const &source, CellProperty const &cell,
				Transform const &pose, View const &settings) override
			{
				origin = cell.getDpvsCell()->life;
				x = source.getViewportX0();
				y = source.getViewportY0();
				camera = pose;
				view = settings;
			}

			void resolve() override
			{
				if (!*origin || view.viewport.width <= 0 || view.viewport.height <= 0) return;
				std::vector<CellToken> cells(1,origin);
				std::vector<Visibility::Cell> graph(1);
				std::map<DPVS::Cell *,size_t> ids;
				ids[*origin] = 0;
				std::vector<std::vector<Token>> doors(1);
				Visibility::PortalWalk walk;
				auto pad = [&](Rect r) { return VisibilityProbe::widenPortal(r,2,view.viewport.width,view.viewport.height); };
				size_t source = 0;
				using Result = Visibility::PortalWalk::Result;
				Result status;
				while ((status = walk.next(graph,view.nearZ,pad,source)) == Result::NeedExits)
					if (view.portalDepth) collect(source,cells,graph,ids,doors);
				if (status == Result::Invalid)
					walk.paths.assign(cells.size(),std::vector<Rect>(1,Rect{-1,-1,1,1}));
				else
				{
					for (auto const &entry : walk.entrances)
					{
						auto const &token = doors[entry.source][entry.exitIndex];
						if (*token && (*token)->getUserPointer())
							callbacks.immediate(*static_cast<Appearance const *>((*token)->getUserPointer()));
					}
				}
				for (size_t i = 0; i < cells.size(); ++i)
					if (!walk.paths[i].empty()) prepare(cells[i],walk.paths[i]);
				if (!property(origin)) return;
				callbacks.begin(*property(origin),x,y);
				callbacks.setScissor(0,0,view.viewport.width,view.viewport.height);
				for (size_t i = 0; i < cells.size(); ++i)
					if (!walk.paths[i].empty()) submit(cells[i],walk.paths[i],i != 0);
				callbacks.end();
				stats.finish(occlusionEnabled && view.viewport.occlusion && view.viewport.frustum,
					(coverageTrial || view.minimumCoverage) && view.viewport.frustum);
			}
		};
	}

	Camera *createNativeCamera(Callbacks &callbacks)
	{
		return new NativeCamera(callbacks);
	}
}
