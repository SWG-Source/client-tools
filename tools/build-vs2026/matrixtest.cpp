// Compare the Win32 shader constants against the legacy D3DX9 implementation.
#include "RendererMatrix.h"
#include <d3dx9.h>
#include <stdio.h>

static unsigned seed = 12345;
static float sample()
{
	seed = seed * 1664525u + 1013904223u;
	return (static_cast<int>(seed >> 8) - 8388608) / 8388608.0f;
}

static bool check(D3DMATRIX const &actual, D3DMATRIX const &expected, int test, char const *stage)
{
	for (int i = 0; i < 4; ++i)
		for (int j = 0; j < 4; ++j)
		{
			float a = actual.m[i][j], b = expected.m[i][j];
			if (a != b)
			{
				printf("Case %d %s [%d,%d]: %.9g vs %.9g\n", test, stage, i, j, a, b);
				return false;
			}
		}
	return true;
}

int main()
{
	for (int test = 0; test < 8192; ++test)
	{
		D3DXMATRIX object, view, projection;
		D3DXMatrixIdentity(&object);
		D3DXMatrixIdentity(&view);
		D3DXMatrixIdentity(&projection);
		if (test >= 4096)
		{
			for (int i = 0; i < 4; ++i)
				for (int j = 0; j < 4; ++j)
				{
					view.m[i][j] = sample();
					projection.m[i][j] = sample();
					object.m[i][j] = sample();
				}
		}
		else if (test > 0)
		{
			D3DXMatrixRotationYawPitchRoll(&object, sample(), sample(), sample());
			D3DXMatrixRotationYawPitchRoll(&view, sample(), sample(), sample());
			object._41 = sample() * 8192;
			object._42 = sample() * 512;
			object._43 = sample() * 8192;
			view._41 = sample() * 8192;
			view._42 = sample() * 512;
			view._43 = sample() * 8192;
			D3DXMatrixPerspectiveFovLH(&projection, 1.1f, 16.f / 9.f, 0.1f, 8192.f);
		}
		for (int layout = 0; layout < 2; ++layout)
		{
			D3DXMATRIX world, expected[2];
			D3DMATRIX actualWorld, actual[2];
			if (layout)
			{
				D3DXMatrixMultiply(&world, &view, &projection);
				RendererMatrix::multiply(actualWorld, view, projection);
				D3DXMatrixMultiplyTranspose(&expected[0], &object, &world);
				D3DXMatrixTranspose(&expected[1], &object);
			}
			else
			{
				D3DXMatrixMultiply(&world, &projection, &view);
				RendererMatrix::multiply(actualWorld, projection, view);
				D3DXMatrixMultiply(&expected[0], &world, &object);
				expected[1] = object;
			}
			RendererMatrix::shaderConstants(actual, object, actualWorld, layout != 0);
			if (!check(actualWorld, world, test, "projection") ||
				!check(actual[0], expected[0], test, "combined") ||
				!check(actual[1], expected[1], test, "object"))
				return 1;
		}
	}
	puts("16384 matrix cases matched D3DX9 exactly");
	return 0;
}
