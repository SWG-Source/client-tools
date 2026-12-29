// Scalar vs SSE skinning parity on real archive data.
// Compiles the overlay's SoftwareBlendSkeletalShaderPrimitive.cpp unchanged into this TU and drives its two "Hard"
// skinning implementations, fill_vb_work::fillVertexBufferHard / fillDot3VertexBufferHard (scalar, what wasm ran
// before) and _fillVertexBufferHard_sse / _fillDot3VertexBufferHard_sse (the native x64 intrinsic path), over the same
// input. Pass: every output float agrees within float rounding (see tolerance below).
#include "appearance/SoftwareBlendSkeletalShaderPrimitive.cpp" // from the overlay tree, unchanged
#include <stdio.h>
#include <math.h>
#include <float.h>

namespace
{
	struct RawVertex { int index; float weight; float p[3]; float n[3]; float d[4]; };
}

int main(int argc, char **argv)
{
	char const *path = argc > 1 ? argv[1] : "skin.bin";
	FILE *f = fopen(path, "rb");
	if (!f) { printf("FAIL cannot open %s\n", path); return 2; }
	int jointCount = 0, vertexCount = 0;
	fread(&jointCount, 4, 1, f); fread(&vertexCount, 4, 1, f);
	PoseModelTransform *const transforms = static_cast<PoseModelTransform *>(aligned_alloc(16, sizeof(PoseModelTransform) * jointCount));
	fread(transforms, sizeof(PoseModelTransform), jointCount, f);
	std::vector<SourceVertex> source(vertexCount);
	std::vector<Dot3Vector> dot3(vertexCount);
	for (int i = 0; i < vertexCount; ++i)
	{
		RawVertex r; fread(&r, sizeof r, 1, f);
		source[i].m_firstTransformData.m_transformIndex = r.index;
		source[i].m_firstTransformData.m_transformWeight = r.weight;
		source[i].m_extraTransformDataCount = 0;
		source[i].m_position.set(r.p[0], r.p[1], r.p[2]);
		source[i].m_normal.set(r.n[0], r.n[1], r.n[2]);
		dot3[i] = Dot3Vector(Vector(r.d[0], r.d[1], r.d[2]), r.d[3]);
	}
	fclose(f);

	printf("canDoSseMath=%d TRY_FOR_SSE=%d joints=%d vertices=%d csr=0x%X\n", SseMath::canDoSseMath() ? 1 : 0, TRY_FOR_SSE, jointCount, vertexCount, _mm_getcsr());
	int const vertexSize = 48, dot3Offset = 24;
	int failures = 0;
	for (int withDot3 = 0; withDot3 < 2; ++withDot3)
	{
		std::vector<byte> a(vertexSize * vertexCount, 0xCD), b(vertexSize * vertexCount, 0xCD);
		fill_vb_work *wa = new (aligned_alloc(16, sizeof(fill_vb_work))) fill_vb_work;
		fill_vb_work *wb = new (aligned_alloc(16, sizeof(fill_vb_work))) fill_vb_work;
		wa->construct(vertexCount, &source[0], withDot3 ? &dot3[0] : 0, transforms, vertexSize, &a[0], withDot3 ? &a[0] + dot3Offset : 0);
		wb->construct(vertexCount, &source[0], withDot3 ? &dot3[0] : 0, transforms, vertexSize, &b[0], withDot3 ? &b[0] + dot3Offset : 0);
		if (withDot3) { wa->fillDot3VertexBufferHard(); wb->fillDot3VertexBufferHard_sse(); }
		else          { wa->fillVertexBufferHard();     wb->fillVertexBufferHard_sse(); }

		// Tolerance: the two paths sum the same four products in a different order (scalar ((x+y)+z)+t, SSE
		// (x+y)+(z+t)), so they may differ by a few roundings of the partial sums: |a-b| <= 4 * FLT_EPSILON * sum|terms|.
		// Also measured: each path's error against the exact (double) product, in the same unit.
		double worst = 0, worstScalar = 0, worstSse = 0, maxPositionDiff = 0; int worstAt = -1, exact = 0, total = 0;
		for (int i = 0; i < vertexCount; ++i)
		{
			PoseModelTransform const &m = transforms[source[i].m_firstTransformData.m_transformIndex];
			Vector const *in[3] = { &source[i].m_position, &source[i].m_normal, &dot3[i].m_dot3Vector };
			for (int v = 0; v < (withDot3 ? 3 : 2); ++v)
				for (int k = 0; k < 3; ++k)
				{
					double const tx = double(m.matrix[0][k]) * in[v]->x, ty = double(m.matrix[1][k]) * in[v]->y, tz = double(m.matrix[2][k]) * in[v]->z;
					double const tt = v == 0 ? m.matrix[3][k] : 0.0;
					double const ref = tx + ty + tz + tt, mag = std::max(fabs(tx) + fabs(ty) + fabs(tz) + fabs(tt), 1e-30);
					int const off = i * vertexSize + (v < 2 ? 12 * v : dot3Offset) + 4 * k;
					float x, y; memcpy(&x, &a[off], 4); memcpy(&y, &b[off], 4);
					double const unit = FLT_EPSILON * mag;
					double const d = fabs(double(x) - double(y)) / unit;
					++total; if (x == y) ++exact;
					if (!(d <= 4.0)) ++failures;
					if (v == 0) maxPositionDiff = std::max(maxPositionDiff, fabs(double(x) - double(y)));
					if (d > worst) { worst = d; worstAt = i; }
					worstScalar = std::max(worstScalar, fabs(double(x) - ref) / unit);
					worstSse = std::max(worstSse, fabs(double(y) - ref) / unit);
				}
			if (withDot3)
			{
				float x, y; memcpy(&x, &a[i * vertexSize + dot3Offset + 12], 4); memcpy(&y, &b[i * vertexSize + dot3Offset + 12], 4);
				++total; if (x == y) ++exact; else ++failures; // flip state is copied, must be identical
			}
		}
		// Bounds are the min/max over positions, so they may differ by at most the largest position difference.
		double bw = 0;
		float const ra[6] = { wa->minVector.x, wa->minVector.y, wa->minVector.z, wa->maxVector.x, wa->maxVector.y, wa->maxVector.z };
		float const rb[6] = { wb->minVector.x, wb->minVector.y, wb->minVector.z, wb->maxVector.x, wb->maxVector.y, wb->maxVector.z };
		for (int k = 0; k < 6; ++k) bw = std::max(bw, fabs(double(ra[k]) - double(rb[k])));
		if (!(bw <= maxPositionDiff)) ++failures;
		printf("%s: floats=%d bit-identical=%d scalar-vs-sse worst=%.2f eps*sum|terms| (vertex %d); vs exact: scalar %.2f, sse %.2f; bounds |diff| %.3g <= max position |diff| %.3g\n",
			withDot3 ? "dot3" : "plain", total, exact, worst, worstAt, worstScalar, worstSse, bw, maxPositionDiff);
	}
	printf("%s\n", failures ? "FAIL" : "PASS");
	return failures ? 1 : 0;
}
