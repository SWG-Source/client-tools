// TOWN-CPU gate for GU-34: the functions the game calls (_fillVertexBufferHard_sse, _fillDot3VertexBufferHard_sse) against
// fillHardX64, the loop with emulated FTZ on every operation. Every output byte, guard byte and bound must match.
// The two fill functions come from the judged tree's own source file. Speed is printed, never judged.
#include SKIN_CPP
template <bool dot3> static void fillGame(fill_vb_work const *w) { if (dot3) _fillDot3VertexBufferHard_sse(w); else _fillVertexBufferHard_sse(w); }
#include <emscripten.h>
#include <stdio.h>
#include <math.h>
#include <algorithm>
struct Raw { int index; float weight; float p[3]; float n[3]; float d[4]; };
struct Set { std::vector<SourceVertex> s; std::vector<Dot3Vector> d; PoseModelTransform *t; int n; };
static int nanOnly, valueDiffs, boundNan, boundDiffs;
static unsigned seed = 12345;
static unsigned rnd() { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return seed; }
static fill_vb_work *work() { return new (aligned_alloc(16, (sizeof(fill_vb_work) + 15) & ~15)) fill_vb_work; }
template <bool dot3> static bool same(Set &q, int stride)
{
	int const seenValues = valueDiffs, seenBounds = boundDiffs;
	std::vector<byte> a(stride * q.n + 64, 0xCD), b(a);
	fill_vb_work *x = work(), *y = work();
	x->construct(q.n, &q.s[0], dot3 ? &q.d[0] : 0, q.t, stride, &a[0], dot3 ? &a[0] + stride - 16 : 0);
	y->construct(q.n, &q.s[0], dot3 ? &q.d[0] : 0, q.t, stride, &b[0], dot3 ? &b[0] + stride - 16 : 0);
	x->minVector.pad = x->maxVector.pad = y->minVector.pad = y->maxVector.pad = 0;
	fillHardX64<dot3>(x); 
	fillGame<dot3>(y);
	for (size_t i = 0; i + 4 <= (size_t)(stride * q.n); i += 4) { unsigned u, v; memcpy(&u, &a[i], 4); memcpy(&v, &b[i], 4); if (u != v) { float fu, fv; memcpy(&fu, &u, 4); memcpy(&fv, &v, 4); if (fu != fu && fv != fv) ++nanOnly; else { ++valueDiffs; if (valueDiffs < 12) printf("  value: %08x %08x\n", u, v); } } }
	float const *bx = &x->minVector.x, *by = &y->minVector.x; for (int k = 0; k < 8; ++k) { if (k == 3 || k == 7) continue; float const p = k < 4 ? (&x->minVector.x)[k] : (&x->maxVector.x)[k - 4], r = k < 4 ? (&y->minVector.x)[k] : (&y->maxVector.x)[k - 4]; if (memcmp(&p, &r, 4)) { if (p != p && r != r) ++boundNan; else { ++boundDiffs; if (boundDiffs < 6) printf("  bound: %g %g\n", p, r); } } }
	bool guard = true; for (size_t i = stride * q.n; i < a.size(); ++i) guard = guard && a[i] == b[i];
	bool const ok = guard && valueDiffs == seenValues && boundDiffs == seenBounds && _mm_getcsr() == 0x1F80;
	free(x); free(y); return ok;
}
template <bool dot3, bool fresh> static double ns(Set &q, int stride)
{
	std::vector<byte> a(stride * q.n + 64); fill_vb_work *x = work(); std::vector<double> r;
	for (int k = 0; k < 11; ++k)
	{
		double const t0 = emscripten_get_now();
		int const reps = 40;
		for (int i = 0; i < reps; ++i)
		{
			x->construct(q.n, &q.s[0], dot3 ? &q.d[0] : 0, q.t, stride, &a[0], dot3 ? &a[0] + stride - 16 : 0);
			if (fresh) fillGame<dot3>(x); else fillHardX64<dot3>(x);
		}
		r.push_back((emscripten_get_now() - t0) * 1e6 / reps / q.n);
	}
	free(x); std::sort(r.begin(), r.end()); return r[r.size() / 2];
}
int main(int argc, char **argv)
{
	int bad = 0;
	if (argc != 4) { printf("3 meshes expected, got %d\n", argc - 1); return 1; }
	for (int f = 1; f < argc; ++f)
	{
		FILE *in = fopen(argv[f], "rb"); if (!in) { printf("cannot open %s\n", argv[f]); return 1; } int J, V; fread(&J, 4, 1, in); fread(&V, 4, 1, in);
		Set q; q.n = V; q.t = static_cast<PoseModelTransform *>(aligned_alloc(16, 64 * J)); fread(q.t, 64, J, in);
		q.s.resize(V); q.d.resize(V);
		for (int i = 0; i < V; ++i)
		{
			Raw r; fread(&r, sizeof r, 1, in);
			q.s[i].m_firstTransformData.m_transformIndex = r.index; q.s[i].m_firstTransformData.m_transformWeight = r.weight; q.s[i].m_extraTransformDataCount = 0;
			q.s[i].m_position.set(r.p[0], r.p[1], r.p[2]); q.s[i].m_normal.set(r.n[0], r.n[1], r.n[2]);
			q.d[i] = Dot3Vector(Vector(r.d[0], r.d[1], r.d[2]), r.d[3]);
		}
		fclose(in);
		int const nan0 = nanOnly + boundNan; bool const p = same<false>(q, 36), d = same<true>(q, 52); bad += !p + !d + (nanOnly + boundNan != nan0);
		double const o0 = ns<false, false>(q, 36), n0 = ns<false, true>(q, 36), o1 = ns<true, false>(q, 52), n1 = ns<true, true>(q, 52);
		printf("%s vertices %d same bytes: plain %d dot3 %d | ns per vertex, median of 11: plain %.1f -> %.1f (%.1fx), dot3 %.1f -> %.1f (%.1fx)\n", strrchr(argv[f], '/') + 1, V, p, d, o0, n0, o0 / n0, o1, n1, o1 / n1);
	}
	// Hostile numbers: every exponent, exact zeros of both signs, denormals, infinities, NaN, near-cancelling sums.
	int byMode[6] = {}; int cases = 0, wrong = 0, slow = 0;
	Set q; q.n = 64; q.s.resize(64); q.d.resize(64); q.t = static_cast<PoseModelTransform *>(aligned_alloc(16, 64 * 8));
	for (int round = 0; round < 60000; ++round)
	{
		int const mode = round % 6;
		auto value = [&]() -> float {
			unsigned b = rnd();
			switch (mode)
			{
				case 0: break;                                                             // any bits
				case 1: b = (b & 0x807FFFFF) | ((40 + rnd() % 50) << 23); break;            // products near and below 2^-126
				case 2: b = (b & 0x80000003) | ((62 + rnd() % 3) << 23); break;             // products next to FLT_MIN, few bits
				case 3: b = rnd() % 3 ? (b & 0x807FFFFF) | ((120 + rnd() % 12) << 23) : (b & 0x80000000); break; // ordinary and zero
				case 4: b = (b & 0x80000001) | ((74 + rnd() % 4) << 23); break;             // products near 2^-102, cancelling
				case 5: b = rnd() % 4 ? (b & 0x807FFFFF) | ((110 + rnd() % 20) << 23) : (b & 0x807FFFFF); break; // some denormal
			}
			float f; memcpy(&f, &b, 4); return f; };
		for (int j = 0; j < 8; ++j) for (int r = 0; r < 4; ++r) for (int c = 0; c < 4; ++c) q.t[j].matrix[r][c] = c == 3 ? (r == 3 ? 1.f : 0.f) : value();
		for (int i = 0; i < 64; ++i)
		{
			q.s[i].m_firstTransformData.m_transformIndex = rnd() % 8;
			q.s[i].m_position.x = value(); q.s[i].m_position.y = value(); q.s[i].m_position.z = value();
			q.s[i].m_normal.x = value(); q.s[i].m_normal.y = value(); q.s[i].m_normal.z = value();
			q.d[i].m_dot3Vector.x = value(); q.d[i].m_dot3Vector.y = value(); q.d[i].m_dot3Vector.z = value(); q.d[i].m_flipState = 1;
		}
		int const w0 = wrong; cases += 2; wrong += !same<false>(q, 36); wrong += !same<true>(q, 52); byMode[mode] += wrong - w0;
		// did plain arithmetic differ, that is, did this round need the redo?
		if (mode == 1 || mode == 2) ++slow;
	}
	printf("hostile: %d meshes of 64 vertices (%d built around FLT_MIN), %d differ\n", cases, slow * 2, wrong);
	printf("by mode %d %d %d %d %d %d; differing floats: NaN against NaN %d, values %d; bounds: NaN %d, values %d\n", byMode[0], byMode[1], byMode[2], byMode[3], byMode[4], byMode[5], nanOnly, valueDiffs, boundNan, boundDiffs);
	printf("compared %d checks, %d wrong\n", (argc - 1) * 3 + cases, bad + wrong); return bad || wrong ? 1 : 0;
}
