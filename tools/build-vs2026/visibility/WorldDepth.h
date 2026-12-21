#pragma once

#include "PortalVisibility.h"

namespace VisibilityProbe
{
	// This pass runs after all draw decisions. The complete depth buffer
	// is already populated. Rebuild at most twice for the entire batch.
	enum class Coverage { Clear, Terrain, Geometry, Either, Combined };
	struct DepthCandidate
	{
		Visibility::Bounds bounds;
		Coverage coverage = Coverage::Clear;
	};

	template<class Buffer>
	constexpr void classifyDepth(DepthCandidate *items, size_t count, bool terrain, bool geometry, Buffer &buffer)
	{
		if (!terrain && !geometry)
			return;
		bool mixed = false;
		for (size_t i = 0; i < count; ++i)
		{
			if (!buffer.hidden(items[i].bounds))
				continue;
			items[i].coverage = terrain && geometry ? Coverage::Combined :
				terrain ? Coverage::Terrain : Coverage::Geometry;
			mixed = terrain && geometry;
		}
		if (!mixed)
			return;

		buffer.rebuild(true);
		for (size_t i = 0; i < count; ++i)
			if (items[i].coverage == Coverage::Combined && buffer.hidden(items[i].bounds))
				items[i].coverage = Coverage::Terrain;

		buffer.rebuild(false);
		for (size_t i = 0; i < count; ++i)
		{
			auto &item = items[i];
			if (item.coverage != Coverage::Clear && buffer.hidden(item.bounds))
				item.coverage = item.coverage == Coverage::Terrain ? Coverage::Either : Coverage::Geometry;
		}
	}
}
