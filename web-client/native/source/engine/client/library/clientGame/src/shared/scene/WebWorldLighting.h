#pragma once

#include "WebShadowCasters.h"
#include "clientGame/Game.h"
#include "clientGraphics/Light.h"
#include "clientObject/ShadowManager.h"
#include "clientObject/ShadowVolume.h"
#include "clientTerrain/GroundEnvironment.h"
#include "sharedFoundation/Clock.h"
#include "../../../../clientGraphics/src/shared/NextGen/AmbientOcclusionManager.h"
#include "../../../../clientGraphics/src/shared/NextGen/AtmosphereWaterManager.h"

// The link-only test renderer can omit this interface. Backend feature checks
// are independent of the shader version used to choose stock materials.
extern "C" {
	unsigned swgWebLightingOptions() __attribute__((weak));
	bool swgWebLightingBegin(WebLighting::Frame const *, WebLighting::Caster const *, size_t) __attribute__((weak));
	void swgWebLightingEnd() __attribute__((weak));
}

namespace WebLighting
{
	typedef AtmosphereWaterManager Weather;

	inline Weather::PlanetPreset planet(std::string const &scene)
	{
		if (scene == "tatooine") return Weather::PP_tatooine;
		if (scene == "naboo") return Weather::PP_naboo;
		if (scene == "corellia") return Weather::PP_corellia;
		if (scene == "endor") return Weather::PP_endor;
		if (scene == "dathomir") return Weather::PP_dathomir;
		if (scene == "hoth") return Weather::PP_hoth;
		if (scene == "mustafar") return Weather::PP_mustafar;
		return Weather::PP_custom;
	}

	inline void environment(Frame &frame, Camera const &camera, Light const &light)
	{
		// Presets override only some fields. Start each new planet from the
		// manager defaults so a trip from Naboo to Corellia cannot tint its water.
		Weather::PlanetPreset const preset = planet(Game::getSceneId());
		static bool initialized = false;
		if (!initialized || Weather::getPlanetPreset() != preset)
		{
			Weather::setAtmosphereConfig(Weather::AtmosphereConfig());
			Weather::setWaterConfig(Weather::WaterConfig());
			Weather::applyPlanetPreset(preset);
			initialized = true;
		}
		Weather::updateFrame(&camera, Clock::frameTime(), false);
		Weather::AtmosphereConfig const &air = Weather::getAtmosphereConfig();
		if (frame.features & Atmosphere)
		{
			// Use the actual light curve at dusk, including the night minimum.
			VectorArgb const &color = light.getDiffuseColor();
			frame.fog[0][0] = air.fogColor.x;
			frame.fog[0][1] = air.fogColor.y;
			frame.fog[0][2] = air.fogColor.z;
			frame.fog[0][3] = air.heightFogEnabled ? air.fogDensity : 0.f;
			frame.fog[1][0] = air.fogHeightFalloff;
			frame.fog[1][1] = air.fogBaseHeight;
			frame.fog[1][2] = air.fogStartDistance;
			frame.fog[1][3] = air.mieAnisotropyG;
			frame.fog[2][0] = color.r;
			frame.fog[2][1] = color.g;
			frame.fog[2][2] = color.b;
		}
		if (frame.features & Water)
		{
			VectorRgba pixels[7], waves[5];
			if (!Weather::getWaterConfig().waterEnabled || Weather::fillWaterPixelConstants(&camera, pixels, 7) != 7 ||
				Weather::fillWaterVertexConstants(waves, 5) != 5)
			{
				frame.features &= ~Water;
				return;
			}
			static_assert(sizeof(VectorRgba) == sizeof(frame.water[0]), "water constants must be float4");
			std::memcpy(frame.water, pixels, sizeof(pixels));
			std::memcpy(frame.waves, waves, sizeof(waves));
			std::memcpy(frame.water[4], frame.sun, 3 * sizeof(float));
		}
	}

	inline void occlusion(Frame &frame)
	{
		typedef AmbientOcclusionManager AO;
		AO::Config const &config = AO::getConfig();
		if (config.quality == AO::Q_off || config.algorithm == AO::A_off || config.radiusWorld <= 0.f)
		{
			frame.features &= ~Occlusion;
			return;
		}
		frame.ao[0][0] = config.radiusWorld;
		frame.ao[0][1] = config.intensity;
		frame.ao[0][2] = config.power;
		frame.ao[0][3] = config.bias;
		frame.ao[1][0] = config.fadeStart;
		frame.ao[1][1] = config.fadeEnd;
		// Pair near and far hemisphere samples into eight vec4 uniforms.
		static_assert(AO::kSsaoKernelSize == 16, "SSAO kernel size");
		Vector const *kernel = AO::getSsaoHemisphereKernel();
		for (int i = 0; i < 8; ++i)
		{
			frame.samples[i][0] = kernel[i].x;
			frame.samples[i][1] = kernel[i].y;
			frame.samples[i][2] = kernel[i+8].x;
			frame.samples[i][3] = kernel[i+8].y;
		}
	}

	inline bool beginWorld(Camera const &camera, bool underwater)
	{
		if (!swgWebLightingOptions || !swgWebLightingBegin || !swgWebLightingEnd)
			return false;
		unsigned flags = swgWebLightingOptions();
		if (!flags || camera.getProjectionMode() != Camera::PM_Perspective)
			return false;
		GroundEnvironment &world = GroundEnvironment::getInstance();
		if (!camera.isInWorldCell() || underwater || !world.hasMainLight())
			flags &= Probes | Occlusion;
		// The in-game mesh volume option takes priority over a second static
		// shadow. Skeletal volumes and simple character shadows are independent.
		if ((flags & SunShadows) && ShadowManager::getEnabled() && ShadowManager::getAllowed() &&
			ShadowManager::getMeshShadowsVolumetric() && ShadowVolume::getEnabled())
			flags &= ~SunShadows;
		if (!flags)
			return false;

		Frame frame = {};
		frame.features = flags;
		Transform::matrix_t const &m = camera.getTransform_o2w().getMatrix();
		for (int i = 0; i < 3; ++i)
		{
			frame.eye[i] = m[i][3];
			std::memcpy(frame.camera[i], m[i], 3 * sizeof(float));
		}
		GlMatrix4x4 const &p = camera.getProjectionMatrix();
		frame.projection[0] = p.matrix[0][0];
		frame.projection[1] = p.matrix[1][1];
		frame.projection[2] = p.matrix[2][2];
		frame.projection[3] = p.matrix[2][3];

		if (flags & Occlusion)
			occlusion(frame);

		// Capacity is reusable. Game-owned buffers are borrowed only during
		// the synchronous atlas draw, never across a frame or a scene change.
		static std::vector<Caster> casters;
		if (flags & (SunShadows | Atmosphere | Water))
		{
			Light const &key = world.getMainLight();
			Vector const direction = -key.getObjectFrameK_w();
			frame.sun[0] = direction.x;
			frame.sun[1] = direction.y;
			frame.sun[2] = direction.z;
			frame.sun[3] = world.getShadowWeight();
			if (flags & (Atmosphere | Water))
				environment(frame, camera, key);
			if ((flags & SunShadows) && (frame.sun[3] <= 0.f || direction.y <= 0.f || !gatherShadows(frame, camera, direction, casters)))
				frame.features &= ~SunShadows;
		}
		bool const active = frame.features && swgWebLightingBegin(&frame, casters.empty() ? nullptr : &casters[0], casters.size());
		casters.clear();
		return active;
	}
}
