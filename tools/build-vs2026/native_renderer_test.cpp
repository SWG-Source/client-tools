// Standard build checks use only Windows SDK headers and no GPU.
#include "RendererMatrix.h"
#include "SurfaceCopy.h"
#include <stdio.h>
#include <stdlib.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "Native renderer check failed at %d\n", __LINE__); exit(1); } } while (0)

static D3DMATRIX reference(D3DMATRIX const &a, D3DMATRIX const &b)
{
	D3DMATRIX result;
	for (int i = 0; i < 4; ++i)
		for (int j = 0; j < 4; ++j)
		{
			float const xy = a.m[i][0]*b.m[0][j] + a.m[i][1]*b.m[1][j];
			float const z = a.m[i][2]*b.m[2][j], w = a.m[i][3]*b.m[3][j];
			result.m[i][j] = i == 0 || i == 3 ? xy + (z+w) : (xy+z)+w;
		}
	return result;
}

int main()
{
	for (int test = 0; test < 8192; ++test)
	{
		D3DMATRIX object, projection, view, world, actual[2];
		for (int i = 0; i < 4; ++i)
			for (int j = 0; j < 4; ++j)
			{
				object.m[i][j] = rand()/16384.f - 1;
				projection.m[i][j] = rand()/16384.f - 1;
				view.m[i][j] = rand()/16384.f - 1;
			}
		RendererMatrix::multiply(world, view, projection);
		D3DMATRIX const expected = reference(view, projection);
		CHECK(!memcmp(&world, &expected, sizeof(world)));
		for (int layout = 0; layout < 2; ++layout)
		{
			RendererMatrix::shaderConstants(actual, object, world, layout != 0);
			D3DMATRIX const combined = layout ? reference(object, world) : reference(world, object);
			for (int i = 0; i < 4; ++i)
				for (int j = 0; j < 4; ++j)
				{
					CHECK(actual[0].m[i][j] == (layout ? combined.m[j][i] : combined.m[i][j]));
					CHECK(actual[1].m[i][j] == (layout ? object.m[j][i] : object.m[i][j]));
				}
		}
	}
	D3DFORMAT const formats[] = {D3DFMT_DXT1, D3DFMT_DXT2, D3DFMT_DXT3, D3DFMT_DXT4, D3DFMT_DXT5};
	for (auto format : formats)
	{
		BYTE input[64], block[16], output[64];
		for (int i = 0; i < 16; ++i)
		{
			input[4*i] = input[4*i+1] = 0;
			input[4*i+2] = 255;
			input[4*i+3] = (i % 2) ? 255 : 0;
		}
		SurfaceCopy::encodeTile(input, block, format);
		SurfaceCopy::decodeBlock(block, format, output, 16);
		for (int i = 0; i < 16; ++i)
		{
			CHECK(output[4*i+3] == input[4*i+3]);
			if (i % 2)
				CHECK(output[4*i] == 0 && output[4*i+1] == 0 && output[4*i+2] == 255);
		}
	}
	puts("Native matrix and texture checks passed");
}
