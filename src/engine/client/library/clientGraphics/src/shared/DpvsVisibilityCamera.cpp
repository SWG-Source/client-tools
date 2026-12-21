#include "clientGraphics/FirstClientGraphics.h"
#include "SceneVisibility.h"
#include "DpvsRuntime.h"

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
			explicit DpvsCamera(Callbacks &callbacks)
			: m_commander(callbacks), m_camera(createCamera()), m_last(), m_configured(false), m_portalDepth(0)
			{
				m_camera->setPixelCenter(0.f, 0.f);
				applyCoverage(true);
			}

			~DpvsCamera() override
			{
				IGNORE_RETURN(m_camera->release());
#ifdef _DEBUG
				DpvsRuntime::checkLiveObjects(&m_commander);
#endif
			}

			void configure(RenderWorldCamera const &camera, CellProperty const &cell,
				Transform const &cameraToWorld, View const &view) override
			{
				m_commander.setCamera(&camera, &cell, cameraToWorld);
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
				m_commander.beginQueryProfile();
				m_camera->resolveVisibility(&m_commander, m_portalDepth, 0.f);
			}

#ifdef _DEBUG
			void reportMetrics() const override
			{
				DpvsRuntime::reportMetrics(m_commander.getNumberOfVisibleObjects(), m_commander.getNumberOfPortalsCrossed());
			}
#endif

		private:
			static DPVS::Camera *createCamera()
			{
				DpvsRuntime::reportVersion();
				return DPVS::Camera::create();
			}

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
			// The commander must exist before camera creation and through release.
			RenderWorldCommander m_commander;
			DPVS::Camera *const m_camera;
			Viewport m_last;
			bool m_configured;
			int m_portalDepth;
		};
	}

	Camera *createDpvsCamera(Callbacks &callbacks)
	{
		return new DpvsCamera(callbacks);
	}
}
