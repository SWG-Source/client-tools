#pragma once

#include <d3d9.h>
// The SDK uses a local E that shadows FloatMath.h's global constant.
#pragma warning(push)
#pragma warning(disable: 4459)
#include <DirectXMath.h>
#pragma warning(pop)
#include <string.h>

namespace RendererMatrix
{
	// D3DMATRIX is also used by SetTransform and is only float-aligned.
	// Copy the storage without aliasing it as a SIMD type.
	static_assert(sizeof(D3DMATRIX) == sizeof(DirectX::XMFLOAT4X4), "Matrix layout mismatch");

	inline DirectX::XMMATRIX load(D3DMATRIX const &source)
	{
		DirectX::XMFLOAT4X4 values;
		memcpy(&values, &source, sizeof(values));
		return DirectX::XMLoadFloat4x4(&values);
	}

	inline void store(D3DMATRIX &dest, DirectX::XMMATRIX const &matrix)
	{
		DirectX::XMFLOAT4X4 values;
		DirectX::XMStoreFloat4x4(&values, matrix);
		memcpy(&dest, &values, sizeof(dest));
	}

	// Match the Win32 D3DX9 rounding order. The outer rows sum in pairs,
	// the middle rows from left to right. Cancellation can expose even
	// small differences when the camera is far from the world origin.
	inline DirectX::XMMATRIX product(DirectX::XMMATRIX const &left, DirectX::XMMATRIX const &right)
	{
		using namespace DirectX;
		XMMATRIX result;
		for (int i = 0; i < 4; ++i)
		{
			XMVECTOR const row = left.r[i];
			XMVECTOR const x = XMVectorMultiply(XMVectorSplatX(row), right.r[0]);
			XMVECTOR const y = XMVectorMultiply(XMVectorSplatY(row), right.r[1]);
			XMVECTOR const z = XMVectorMultiply(XMVectorSplatZ(row), right.r[2]);
			XMVECTOR const w = XMVectorMultiply(XMVectorSplatW(row), right.r[3]);
			XMVECTOR const xy = XMVectorAdd(x, y);
			result.r[i] = (i == 0 || i == 3)
				? XMVectorAdd(xy, XMVectorAdd(z, w))
				: XMVectorAdd(XMVectorAdd(xy, z), w);
		}
		return result;
	}

	inline void multiply(D3DMATRIX &dest, D3DMATRIX const &left, D3DMATRIX const &right)
	{
		store(dest, product(load(left), load(right)));
	}

	// The combined FFP/VSPS renderer stores transposed transforms for SetTransform.
	// Both paths must upload the same two matrices in eight shader registers.
	inline void shaderConstants(D3DMATRIX (&dest)[2], D3DMATRIX const &objectToWorld,
		D3DMATRIX const &worldToProjection, bool fixedFunctionLayout)
	{
		if (fixedFunctionLayout)
		{
			DirectX::XMMATRIX const object = load(objectToWorld);
			store(dest[0], DirectX::XMMatrixTranspose(product(object, load(worldToProjection))));
			store(dest[1], DirectX::XMMatrixTranspose(object));
		}
		else
		{
			multiply(dest[0], worldToProjection, objectToWorld);
			dest[1] = objectToWorld;
		}
	}
}
