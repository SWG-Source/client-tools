#ifndef INCLUDED_WebShadowCasters_H
#define INCLUDED_WebShadowCasters_H

#include "clientGame/ClientWorld.h"
#include "clientGraphics/Camera.h"
#include "clientGraphics/ShaderPrimitiveSetTemplate.h"
#include "clientGraphics/ShaderTemplate.h"
#include "clientGraphics/StaticIndexBuffer.h"
#include "clientGraphics/StaticVertexBuffer.h"
#include "clientGraphics/WebLighting.h"
#include "clientObject/ComponentAppearance.h"
#include "clientObject/DetailAppearance.h"
#include "clientObject/MeshAppearance.h"
#include "clientObject/MeshAppearanceTemplate.h"
#include "sharedMath/Sphere.h"
#include "sharedMath/Transform.h"
#include "sharedObject/Object.h"
#include "sharedObject/ObjectList.h"
#include "../../../../clientGraphics/src/shared/NextGen/CascadedShadowMapManager.h"

#include <algorithm>
#include <cfloat>
#include <cmath>
#include <cstring>
#include <vector>

namespace WebLighting
{
	namespace Shadows
	{
		typedef CascadedShadowMapManager Maps;

		// Each light projection is orthographic. Its diagonal scales the world
		// radius into the same clip units as the center, including the [0,1] Z range.
		inline unsigned cascadeMask(Maps::CascadeData const *maps, Vector const &center, float radius)
		{
			unsigned mask = 0;
			for (int i = 0; i < Maps::kMaxCascades; ++i)
			{
				Vector const p = Maps::transformPoint4x4(maps[i].lightViewProj, center);
				GlMatrix4x4 const &projection = maps[i].lightProj;
				float const dz = radius * projection.matrix[2][2];
				if (std::fabs(p.x) <= 1.f + radius * projection.matrix[0][0] &&
					std::fabs(p.y) <= 1.f + radius * projection.matrix[1][1] &&
					p.z >= -dz && p.z <= 1.f + dz)
					mask |= 1u << i;
			}
			return mask;
		}

		inline void collect(Object const *object, Maps::CascadeData const *maps, std::vector<Caster> &casters)
		{
			if (!object || !object->isInWorld() || !object->isActive() || !object->isInWorldCell())
				return;

			// Only the active level has already been selected by the engine.
			// Asking for a different one can start a load during the shadow pass.
			Appearance const *appearance = object->getAppearance();
			while (appearance)
			{
				DetailAppearance const *detail = appearance->asDetailAppearance();
				if (!detail)
					break;
				int const level = detail->getCurrentDetailLevel();
				if (level < 0 || level >= detail->getDetailLevelCount())
					return;
				appearance = detail->getAppearance(level);
			}
			if (!appearance)
				return;
			if (ComponentAppearance const *component = appearance->asComponentAppearance())
			{
				ObjectList const &parts = component->getObjectList();
				for (int i = 0; i < parts.getNumberOfObjects(); ++i)
					collect(parts.getObject(i), maps, casters);
				return;
			}

			MeshAppearance const *mesh = dynamic_cast<MeshAppearance const *>(appearance);
			// Match MeshAppearance::render while a mesh or its LOD is fading.
			if (!mesh || !mesh->canCastWebShadow())
				return;

			// Offscreen buildings can cast onto visible ground. Their appearance's
			// last draw transform can be stale, so use the current object transform.
			Transform const &world = object->getTransform_o2w();
			Vector const &scale = mesh->getScale();
			Sphere const &sphere = mesh->getSphere();
			Vector const &p = sphere.getCenter();
			Vector const center = world.rotateTranslate_l2p(Vector(p.x * scale.x, p.y * scale.y, p.z * scale.z));
			float const radius = sphere.getRadius() * (std::max)(std::fabs(scale.x), (std::max)(std::fabs(scale.y), std::fabs(scale.z)));
			if (!(radius >= 0.f && radius <= FLT_MAX))
				return;
			Caster caster = {};
			caster.mask = cascadeMask(maps, center, radius);
			if (!caster.mask)
				return;

			MeshAppearanceTemplate const *model = dynamic_cast<MeshAppearanceTemplate const *>(mesh->getAppearanceTemplate());
			ShaderPrimitiveSetTemplate const *set = model ? model->getShaderPrimitiveSetTemplate() : nullptr;
			if (!set)
				return;
			Transform::matrix_t const &m = world.getMatrix();
			for (int r = 0; r < 3; ++r)
			{
				caster.rows[r][0] = m[r][0] * scale.x;
				caster.rows[r][1] = m[r][1] * scale.y;
				caster.rows[r][2] = m[r][2] * scale.z;
				caster.rows[r][3] = m[r][3];
			}
			for (int i = 0; i < set->getNumberOfShaderPrimitiveTemplates(); ++i)
			{
				auto const &part = set->getShaderPrimitiveTemplate(i);
				ShaderTemplate const *shader = part.getShaderTemplate();
				if (!part.drawsStaticTriangles() || !shader || !shader->castsShadows() ||
					!shader->isOpaqueSolid() || shader->containsPrecalculatedVertexLighting())
					continue;
				caster.vertices = part.getVertexBuffer();
				caster.indices = part.getIndexBuffer();
				if (!caster.vertices->hasPosition() || caster.vertices->isTransformed() || caster.vertices->getNumberOfVertices() < 3)
					continue;
				int const count = caster.indices->getNumberOfIndices();
				if (count >= 3 && count % 3 == 0)
					casters.push_back(caster);
			}
		}
	}

	// Borrowed mesh buffers are consumed synchronously, before the next world draw.
	inline bool gatherShadows(Frame &frame, Camera const &camera, Vector const &directionToSun, std::vector<Caster> &casters)
	{
		casters.clear();
		frame.atlasSize = 0;
		Shadows::Maps::Config config;
		config.atlasSize = 2048;
		config.maxShadowDistance = 120.f;
		Shadows::Maps::CascadeData maps[Shadows::Maps::kMaxCascades];
		if (!Shadows::Maps::computeCascades(camera, directionToSun, config, maps))
			return false;

		int const lists[] = { WOL_Tangible, WOL_TangibleNotTargetable, WOL_TangibleFlora };
		for (int list : lists)
		{
			int const count = ClientWorld::getNumberOfObjects(list);
			for (int i = 0; i < count; ++i)
				Shadows::collect(ClientWorld::getConstObject(list, i), maps, casters);
		}
		if (casters.empty())
			return false;

		for (int i = 0; i < Shadows::Maps::kMaxCascades; ++i)
		{
			std::memcpy(frame.cascade[i], maps[i].lightViewProj.matrix, sizeof(frame.cascade[i]));
			frame.splits[i] = maps[i].splitFar;
		}
		frame.atlasSize = config.atlasSize;
		return true;
	}
}

#endif
