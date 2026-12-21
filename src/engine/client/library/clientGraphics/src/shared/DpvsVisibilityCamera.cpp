#include "clientGraphics/FirstClientGraphics.h"
#include "SceneVisibility.h"

#include "clientGraphics/ConfigClientGraphics.h"
#include "clientGraphics/RenderWorld.h"
#include "clientGraphics/RenderWorldCamera.h"
#include "clientGraphics/RenderWorldCommander.h"
#include "sharedObject/CellProperty.h"
#include "dpvsCamera.hpp"

namespace SceneVisibility
{
	namespace
	{
		class DpvsCamera final : public SceneVisibility::Camera
		{
		public:
			explicit DpvsCamera(RenderWorldCommander &commander)
			: m_commander(commander), m_camera(DPVS::Camera::create()), m_last(), m_configured(false), m_portalDepth(0)
			{
				m_camera->setPixelCenter(0.f, 0.f);
				applyCoverage(true);
			}

			~DpvsCamera() override
			{
				IGNORE_RETURN(m_camera->release());
			}

			void configure(RenderWorldCamera const &camera, CellProperty const &cell,
				Transform const &cameraToWorld, View const &view) override
			{
				RenderWorldCommander::setCamera(&camera, &cell, cameraToWorld);
				m_camera->setCell(cell.getDpvsCell());
				DPVS::Matrix4x4 transform;
				RenderWorld::convertToDpvsTransform(camera.getTransform_o2c(), Vector::xyz111, transform, camera);
				m_camera->setCameraToCellMatrix(transform);

				DPVS::Frustum frustum;
				frustum.type = DPVS::Frustum::PERSPECTIVE;
				frustum.left = view.left;
				frustum.bottom = view.bottom;
				frustum.right = view.right;
				frustum.top = view.top;
				frustum.zNear = view.nearZ;
				frustum.zFar = view.farZ;
				m_camera->setFrustum(frustum);
				m_portalDepth = view.portalDepth;

				Viewport const &v = view.viewport;
				if (!m_configured || !m_last.matches(v))
				{
					uint const flags = (v.occlusion ? DPVS::Camera::OCCLUSION_CULLING : 0) |
						(v.frustum ? DPVS::Camera::VIEWFRUSTUM_CULLING : 0);
					float const scale = ConfigClientGraphics::getDpvsImageScale();
					m_camera->setParameters(v.width, v.height, flags, scale, scale);
					m_last = v;
					m_configured = true;
				}
				applyCoverage(view.minimumCoverage);
			}

			void resolve() override
			{
				m_camera->resolveVisibility(&m_commander, m_portalDepth, 0.f);
			}

		private:
			void applyCoverage(bool enabled)
			{
				if (enabled)
					m_camera->setObjectMinimumCoverage(ConfigClientGraphics::getDpvsMinimumObjectWidth(),
						ConfigClientGraphics::getDpvsMinimumObjectHeight(), ConfigClientGraphics::getDpvsMinimumObjectOpacity());
				else
					m_camera->setObjectMinimumCoverage(0.f, 0.f, 1.f);
			}

			DpvsCamera(DpvsCamera const &) = delete;
			DpvsCamera &operator=(DpvsCamera const &) = delete;
			RenderWorldCommander &m_commander;
			DPVS::Camera *const m_camera;
			Viewport m_last;
			bool m_configured;
			int m_portalDepth;
		};
	}

	Camera *createDpvsCamera(RenderWorldCommander &commander)
	{
		return new DpvsCamera(commander);
	}
}
