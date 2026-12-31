#pragma once

class StaticVertexBuffer;
class StaticIndexBuffer;

// The game and the linked WebGL renderer share these values for one world draw.
// No engine object or buffer pointer may be retained beyond that draw.
namespace WebLighting
{
	enum Feature : unsigned
	{
		SunShadows = 1, Occlusion = 2, Probes = 4, Atmosphere = 8, Water = 16,
		All = SunShadows | Occlusion | Probes | Atmosphere | Water
	};

	struct Caster
	{
		StaticVertexBuffer const *vertices;
		StaticIndexBuffer const *indices;
		float rows[3][4];
		unsigned mask;
	};

	struct Frame
	{
		unsigned features;
		float cascade[4][4][4];
		float splits[4];
		float sun[4];            // direction to sun, shadow strength
		int atlasSize;
		float eye[4];
		float camera[3][4];     // camera-to-world rotation
		float projection[4];    // perspective matrix P00, P11, P22, P23
		float water[7][4];
		float waves[5][4];
		float ao[2][4];
		float samples[8][4];
		float fog[3][4];
	};
}
