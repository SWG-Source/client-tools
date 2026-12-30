// SnapshotPrefetchNames.h
// The names of further files inside a game file. No engine includes, so that a test can use it alone.

#ifndef INCLUDED_SnapshotPrefetchNames_H
#define INCLUDED_SnapshotPrefetchNames_H

#include <math.h>
#include <string.h>
#include <strings.h>
#include <string>
#include <vector>

namespace SnapshotPrefetchNames
{
	// Appends the names of the files the game reads, while it waits, to make an object from this file: templates,
	// appearances, detail levels, components, buildings and meshes. Shaders and textures are left out; the asynchronous
	// loader brings those. A text that is no file costs one failed lookup.
	// With rooms also the floors of a building and the list of what stands in its rooms, which leads to those objects.
	inline void find(unsigned char const * const data, int const length, std::vector<std::string> &names, bool const rooms = false)
	{
		static char const * const extensions[] = { "iff", "apt", "lod", "cmp", "pob", "msh", "sat", "cdf", "flr", "ilf" };
		static char const * const roots[] = { "object/", "appearance/", "clientdata/", "abstract/", "mesh/", "lod/", "component/", "interiorlayout/", "collision/" };
		size_t const kinds = sizeof(extensions) / sizeof(extensions[0]) - (rooms ? 0 : 2);
		size_t const count = sizeof(roots) / sizeof(roots[0]) - (rooms ? 0 : 2);
		int const longest = 255;

		for (int end = 8; end < length; ++end)
		{
			if (data[end] != '\0' || data[end - 4] != '.')
				continue;

			bool known = false;
			for (size_t i = 0; !known && i < kinds; ++i)
				known = strcasecmp(reinterpret_cast<char const *>(data + end - 3), extensions[i]) == 0;
			if (!known)
				continue;

			int first = end;
			while (first > 0 && data[first - 1] > ' ' && data[first - 1] < 127 && end - first < longest)
				--first;

			std::string name(reinterpret_cast<char const *>(data + first), static_cast<size_t>(end - first));
			for (size_t i = 0; i < name.size(); ++i)
				if (name[i] == '\\')
					name[i] = '/';

			// The byte before a name can be a printable part of the block's length, so the root may start one later.
			for (size_t skip = 0; skip < 2 && skip < name.size(); ++skip)
			{
				size_t root = 0;
				while (root < count && strncasecmp(name.c_str() + skip, roots[root], strlen(roots[root])) != 0)
					++root;
				if (root == count)
					continue;
				// these are written without their folder, as DetailAppearanceTemplate reads them
				names.push_back(((root >= 4 && root != 7) ? std::string("appearance/") : std::string()) + (name.c_str() + skip));
				break;
			}
		}
	}

	// The order of reading: metres, longer behind the direction of travel (x and z of a vector of any length) and shorter
	// before it. 40 m straight ahead comes before 20 m straight behind.
	inline float rank(float const distance, float const toX, float const toZ, float const travelX, float const travelZ)
	{
		float const lengths = sqrtf((toX * toX + toZ * toZ) * (travelX * travelX + travelZ * travelZ));
		if (distance <= 0.0f || lengths <= 0.0f)
			return distance;
		return distance * (1.25f - 0.8f * (toX * travelX + toZ * travelZ) / lengths);
	}
}

#endif
