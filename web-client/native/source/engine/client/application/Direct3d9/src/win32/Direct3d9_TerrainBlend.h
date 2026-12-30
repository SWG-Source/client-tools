// Included only by Direct3d9_PixelShaderProgramData.cpp. The constant
// registers, sampler layout and interpolators match the fingerprinted
// Source terrain programs. Preserve existing VS2 and D3D9 fog semantics.
namespace
{
	SurfaceProgram const terrainPrograms[] =
	{
		{ "pixel_program/terrain_dot3_ps20_blend0.psh", 864, 0xf922ce4857c1f114ULL, "0" },
		{ "pixel_program/terrain_dot3_ps20_blend0_spec.psh", 1292, 0xd4488109d1624aa7ULL, "1" },
		{ "pixel_program/terrain_dot3_ps20_blend1.psh", 1380, 0xf92cf60567d9faffULL, "2" },
		{ "pixel_program/terrain_dot3_ps20_blend1_pass0_spec.psh", 1400, 0x9ef8e6b5d180ae5cULL, "3" },
		{ "pixel_program/terrain_dot3_ps20_blend1_pass1_spec.psh", 1384, 0x40e70976279430e0ULL, "4" },
		{ "pixel_program/terrain_dot3_ps20_blend2.psh", 1892, 0x4156a7d9a2a26a36ULL, "5" },
		{ "pixel_program/terrain_dot3_ps20_blend2_pass0_spec.psh", 1508, 0x2bff5a7aa1fa2995ULL, "6" },
		{ "pixel_program/terrain_dot3_ps20_blend2_pass1_spec.psh", 1492, 0xb82ff7fc195ba2d0ULL, "7" },
		{ "pixel_program/terrain_dot3_ps20_blend2_pass2_spec.psh", 1384, 0xe29a4b51edb76a06ULL, "8" },
		{ "pixel_program/terrain_dot3_ps20_blend3.psh", 1508, 0x05f08d4eb403e47aULL, "9" },
		{ "pixel_program/terrain_dot3_ps20_blend3_pass0_spec.psh", 1612, 0xd8119896ada534cdULL, "10" },
		{ "pixel_program/terrain_dot3_ps20_blend3_pass1.psh", 1468, 0x0cfabd465c85d932ULL, "11" },
		{ "pixel_program/terrain_dot3_ps20_blend3_pass1_spec.psh", 1596, 0x53ab56a84f59e680ULL, "12" },
		{ "pixel_program/terrain_dot3_ps20_blend3_pass2_spec.psh", 1492, 0x954d6fda9b3a40e7ULL, "13" },
		{ "pixel_program/terrain_dot3_ps20_blend3_pass3_spec.psh", 1384, 0x8ee72d2bf14944c0ULL, "14" },
	};

	char const terrainSource[] = R"AKT(
#ifndef AK_RELIEF_FILTER
#define AK_RELIEF_FILTER 0
#endif
#ifndef AK_TERRAIN_VARIANCE
#define AK_TERRAIN_VARIANCE 0
#endif
#if AK_VARIANT == 0
#define SPEC 0
#define EMIT t2.x
#define GEO t2.yzw
#define VIEW t3.xyz
#define HALF_VECTOR float3(0,0,1)
#endif
#if AK_VARIANT == 1
#define SPEC 1
#define EMIT t3.x
#define GEO t3.yzw
#define VIEW t4.xyz
#define HALF_VECTOR t2.xyz
#endif
#if AK_VARIANT == 2
#define SPEC 0
#define EMIT t3.x
#define GEO t3.yzw
#define VIEW t4.xyz
#define HALF_VECTOR float3(0,0,1)
#endif
#if AK_VARIANT == 3
#define SPEC 1
#define EMIT t4.x
#define GEO t4.yzw
#define VIEW t5.xyz
#define HALF_VECTOR t3.xyz
#endif
#if AK_VARIANT == 4
#define SPEC 1
#define EMIT t4.x
#define GEO t4.yzw
#define VIEW t5.xyz
#define HALF_VECTOR t3.xyz
#endif
#if AK_VARIANT == 5
#define SPEC 0
#define EMIT t4.x
#define GEO t4.yzw
#define VIEW t5.xyz
#define HALF_VECTOR float3(0,0,1)
#endif
#if AK_VARIANT == 6
#define SPEC 1
#define EMIT t5.x
#define GEO t5.yzw
#define VIEW t6.xyz
#define HALF_VECTOR t4.xyz
#endif
#if AK_VARIANT == 7
#define SPEC 1
#define EMIT t5.x
#define GEO t5.yzw
#define VIEW t6.xyz
#define HALF_VECTOR t4.xyz
#endif
#if AK_VARIANT == 8
#define SPEC 1
#define EMIT t5.x
#define GEO t5.yzw
#define VIEW t6.xyz
#define HALF_VECTOR t4.xyz
#endif
#if AK_VARIANT == 9
#define SPEC 0
#define EMIT t5.x
#define GEO t5.yzw
#define VIEW t6.xyz
#define HALF_VECTOR float3(0,0,1)
#endif
#if AK_VARIANT == 10
#define SPEC 1
#define EMIT t6.x
#define GEO t6.yzw
#define VIEW t7.xyz
#define HALF_VECTOR t5.xyz
#endif
#if AK_VARIANT == 11
#define SPEC 0
#define EMIT t5.x
#define GEO t5.yzw
#define VIEW t6.xyz
#define HALF_VECTOR float3(0,0,1)
#endif
#if AK_VARIANT == 12
#define SPEC 1
#define EMIT t6.x
#define GEO t6.yzw
#define VIEW t7.xyz
#define HALF_VECTOR t5.xyz
#endif
#if AK_VARIANT == 13
#define SPEC 1
#define EMIT t6.x
#define GEO t6.yzw
#define VIEW t7.xyz
#define HALF_VECTOR t5.xyz
#endif
#if AK_VARIANT == 14
#define SPEC 1
#define EMIT t6.x
#define GEO t6.yzw
#define VIEW t7.xyz
#define HALF_VECTOR t5.xyz
#endif
// Terrain microstructure for Source VS 2.0 output. Shared UV gradient for all
// randomized samples prevents a discontinuous mip choice at cell boundaries.
float4 cPower : register(c0);
float4 cKey : register(c1);
float4 cSpecular : register(c2);
float4 cSide : register(c3);
float4 cBack : register(c4);
float4 cMaterial : register(c7);
sampler2D sD0 : register(s0);
sampler2D sN0 : register(s1);
sampler2D map2 : register(s2);
sampler2D map3 : register(s3);
sampler2D map4 : register(s4);
sampler2D map5 : register(s5);
sampler2D map6 : register(s6);
sampler2D map7 : register(s7);

// Single-layer matte has room for the same relief as the specular passes.
// Keep the reflectivity texture and specular output exclusive to SPEC.
#define AK_RELIEF_LAYER (SPEC || (AK_VARIANT == 0 && AK_RELIEF_FILTER && AK_LANDSCAPE))
// Only the landscape programs with a full relief layer and tagged flight
// distance can use the extra octave. The multi-layer matte path stays intact.
#ifndef AK_DETAIL_CONTINUITY
#define AK_DETAIL_CONTINUITY 0
#endif
#define AK_CONTINUOUS (AK_DETAIL_CONTINUITY && AK_LANDSCAPE && AK_RELIEF_FILTER && AK_FLIGHT && AK_RELIEF_LAYER)
// Only the verified continuous terrain variants have the extra budget.
#ifndef AK_GROUND_IRRADIANCE
#define AK_GROUND_IRRADIANCE 0
#endif
#define AK_GROUND (AK_CONTINUOUS && AK_GROUND_IRRADIANCE)
#ifndef AK_GROUND_FILTER
#define AK_GROUND_FILTER 0
#endif
#define AK_ALBEDO_FILTER (AK_CONTINUOUS && AK_GROUND_FILTER)
struct Footprint
{
    float2 u0, u1, u2, dx, dy;
    float3 weights;
#if AK_LANDSCAPE
    // World-space planes share their origin with the pre-existing X/-Z UVs.
    float2 yz, xy, axis, grain, broad;
    float3 tangent, bitangent;
    float nearMix, farMix, transition;
#if AK_CONTINUOUS
    float unresolved;
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    float groundRange;
#endif
#endif
#if AK_TERRAIN_VARIANCE && (SPEC || AK_VARIANT == 0)
    float preserve;
#endif
#if AK_RELIEF_LAYER
    float tangentScale;
#endif
#if AK_FLIGHT && (SPEC || AK_VARIANT == 0)
    float flightMix;
#endif
#endif
};
float2 tileOffset(float2 k)
{
    float2 q = frac(k.x * float2(.17137,.83779) + k.y * float2(.53983,.27917));
    return frac((q + .371) * (13.79 + dot(q, float2(7.33, 11.03))));
}
Footprint footprint(float2 uv)
{
    Footprint f = (Footprint)0;
    f.dx = ddx(uv);
    f.dy = ddy(uv);
    // Triangular lattice. Each lattice vertex owns one wrap offset and a
    // hexagonal support. The unshared weight vanishes on each shared edge.
    float2 lattice = float2(uv.x - .577350269 * uv.y, 1.154700538 * uv.y) * .89;
    float2 cell = floor(lattice);
    float2 local = lattice - cell;
    float d = 1.0 - local.x - local.y;
    float2 source = d >= 0 ? cell : cell + 1;
    float2 pair = d >= 0 ? local : 1 - local.yx;
    float3 w = float3(abs(d),pair);
    f.weights = w*w;
    f.u0 = uv + tileOffset(source);
    f.u1 = uv + tileOffset(cell + float2(1,0));
    f.u2 = uv + tileOffset(cell + float2(0,1));
    return f;
}
#if AK_LANDSCAPE
void landscape(inout Footprint f, float4 position, float3 normal)
{
    // An unextended VS exports only xy. Require our range tag before using
    // the extra lanes and validate the normal before reconstructing a basis.
    float valid = step(3.0,position.w) * step(.3,dot(normal,normal));
    float3 n = normalize(lerp(float3(0,1,0), normal, valid));
    float2 uv = position.xy;
    float h = position.z * AK_SCALE * valid;
    float dist = max(0, position.w - 4);
#if AK_TERRAIN_VARIANCE && (SPEC || AK_VARIANT == 0)
#if AK_CONTINUOUS
    // Maintain contrast through the ground-to-flight handoff without
    // exaggerating the lowest mips in the far field.
    f.preserve = valid * (1 - .5*smoothstep(28,310,dist));
#else
    f.preserve = valid * (1 - smoothstep(28,90,dist));
#endif
#endif
    f.yz = float2(h, uv.y);
    f.xy = float2(uv.x, h);
    float2 steep = n.xz * n.xz;
    float2 axes = steep * steep;
    float slope = smoothstep(.16, .76, dot(steep,float2(1,1)));
    f.axis = slope * axes / max(.0001, axes.x + axes.y);
    // Match the VS terrain tangent frame, orthonormalized on steep faces.
#if AK_RELIEF_LAYER
    // transformTerrainDot3 uses two *unnormalized* cross products. Its i
    // and j both have length |N x X|, yet the PS uses unit-length axes.
    // Undo that scale in the light vectors, bounded near the X pole.
    f.tangentScale = rsqrt(max(.015625,n.y*n.y+n.z*n.z));
    f.bitangent = float3(0, n.z, -n.y) * f.tangentScale;
    f.tangent = cross(f.bitangent,n);
#endif
#if AK_FLIGHT && (SPEC || AK_VARIANT == 0)
    // Meters from the tagged vertex program, shared by every material pass.
    f.flightMix = valid * smoothstep(28,310,dist);
#endif
#if AK_CONTINUOUS
    // Keep the full-resolution stochastic surface. Spend the secondary
    // sample on a slower, quarter-turned layer between base and broad
    // instead of repeating narrow strokes nearly four times per tile.
    // Shared lattice offsets are computed before material-specific relief.
    // The same bounded phase field drives all complementary mask passes.
    float3 blend = f.weights / dot(f.weights,float3(1,1,1));
    float2 phase = blend.x*(f.u0-uv) + blend.y*(f.u1-uv) + blend.z*(f.u2-uv);
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    // A rotated 12.5 m octave sits between the base and broad surfaces
    // at normal scale. Keep the phase warp small and the UV stationary.
    f.grain = .32*float2(uv.y,-uv.x) + .04*(phase-.5);
#else
    f.grain = .64*float2(uv.y,-uv.x) + .14*(phase-.5);
#endif
    f.transition = 1.55*(phase.x-.5);
    float footprint2 = max(dot(f.dx,f.dx),dot(f.dy,f.dy));
#if defined(AK_TERRAIN_AF) && AK_TERRAIN_AF > 1
    // Squared major/minor axes of the UV Jacobian. The minor axis controls
    // the filtered mip until the hardware anisotropy limit is reached.
    float xx = dot(f.dx,f.dx), yy = dot(f.dy,f.dy), xy = dot(f.dx,f.dy);
    float major = .5*(xx+yy+sqrt(max(0,(xx-yy)*(xx-yy)+4*xy*xy)));
    float determinant = f.dx.x*f.dy.y-f.dx.y*f.dy.x;
    footprint2 = max(major*(1.0/(AK_TERRAIN_AF*AK_TERRAIN_AF)), determinant*determinant/max(major,1e-14));
#endif
    f.unresolved = saturate((65536.0 * footprint2 - 1.0) * (1.0/15.0));
#else
    f.grain = uv * 3.73;
#endif
    f.broad = float2(.17*uv.x+.08*uv.y,.17*uv.y-.08*uv.x);
#if AK_CONTINUOUS
    // Keep the fine octave through player and ground-camera ranges.
    // Fade by footprint as well as distance when a grazing surface minifies.
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    // Transfer some of the fine texture to larger features at oblique
    // ground ranges. The original flight response resumes at 64 m.
    f.groundRange = saturate(.08*dist);
    f.nearMix = saturate(1 - .015625*dist) * (1 - slope) * (1-f.unresolved);
    f.farMix = (.25 + .32*f.flightMix) * (1 - slope) + .24*f.groundRange*f.nearMix;
#else
    f.nearMix = saturate(1 - .02*dist) * (1 - slope) * (1-f.unresolved);
    f.farMix = (.25 + .32*f.flightMix) * (1 - slope);
#endif
#else
    f.nearMix = (1 - smoothstep(3,28,dist)) * (1 - slope);
    f.farMix = (.14 + .44*smoothstep(12,150,dist)) * (1 - slope);
#endif
#if !AK_CONTINUOUS
    // The same world-anchored field is used on *every* pass of a tile.
    // Using layer-specific height here would break complementary masks.
    float2 wave = sin(uv * float2(5.52,8.27) + uv.yx * float2(1.27,-2.63));
    f.transition = .52 * wave.x * wave.y;
#endif
}
#endif
)AKT"
	R"AKT(struct Light
{
    float3 ambient, tint, key, view, halfway;
    float emission;
};
float mask(Footprint f, float a)
{
#if AK_LANDSCAPE
    a = saturate(a + a * (1-a) * f.transition);
#endif
    // The remap preserves the endpoints and stays monotone.
    return lerp(a,a*a*(3.0-2.0*a),.42);
}
#define FETCH(s,u) tex2D(s,u,f.dx,f.dy)
float4 layer(Footprint f, Light l, sampler2D albedo, sampler2D relief, sampler2D reflectivity)
{
    float3 heights = float3(FETCH(relief,f.u0).a,FETCH(relief,f.u1).a,FETCH(relief,f.u2).a);
    float3 w = f.weights * (.68 + heights * .64);
    w /= dot(w,float3(1,1,1));
#if AK_RELIEF_LAYER && AK_LANDSCAPE
    // Authored relief maps do not share a height zero. Take the local
    // reference at the same UV, three mips coarser, before moving the UV.
    // Each tap keeps its own baseline as its lattice weight tends to zero.
    float2 coarseX = f.dx * 8, coarseY = f.dy * 8;
    float3 reliefDelta = heights - float3(tex2D(relief,f.u0,coarseX,coarseY).a,
        tex2D(relief,f.u1,coarseX,coarseY).a, tex2D(relief,f.u2,coarseX,coarseY).a);
    float recess = saturate(-dot(reliefDelta,w) * 3);
    float2 parallax = l.view.xy * .02;
    f.u0 += reliefDelta.x*parallax;
    f.u1 += reliefDelta.y*parallax;
    f.u2 += reliefDelta.z*parallax;
#elif !AK_LANDSCAPE
    float2 parallax = l.view.xy * .02;
    f.u0 += (heights.x-.5)*parallax;
    f.u1 += (heights.y-.5)*parallax;
    f.u2 += (heights.z-.5)*parallax;
#endif
#if AK_ALBEDO_FILTER
    // Sharpened intermediate levels alias in oblique views. Expand both
    // axes equally so anisotropy and the common lattice phase survive.
    // Only diffuse RGB and the specular mask need this footprint.
#if AK_GROUND_FILTER == 2
    // Half the previous log2 expansion. Keep the broad and grain
    // octaves independent so mid-scale shapes survive minification.
    float footprintScale = l.emission>0 ? 1.0 : 1.27;
#elif AK_GROUND_FILTER == 3
    // Pre-filtered mip chain. Keep actual UV derivatives.
    float footprintScale = 1.0;
#else
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    float footprintScale = l.emission>0 ? 1.0 : 1.65 - .24*(1-f.groundRange) + .25*f.nearMix;
#else
    float footprintScale = l.emission>0 ? 1.0 : 1.65;
#endif
#endif
    float2 adx=f.dx*footprintScale, ady=f.dy*footprintScale;
    float4 color = w.x*tex2D(albedo,f.u0,adx,ady) + w.y*tex2D(albedo,f.u1,adx,ady)
                 + w.z*tex2D(albedo,f.u2,adx,ady);
#else
    float4 color = w.x * FETCH(albedo,f.u0) + w.y * FETCH(albedo,f.u1) + w.z * FETCH(albedo,f.u2);
#endif
    float3 normal = w.x * FETCH(relief,f.u0).rgb + w.y * FETCH(relief,f.u1).rgb + w.z * FETCH(relief,f.u2).rgb;
#if AK_LANDSCAPE
    // Sample the two side planes with their own implicit gradients. Blend
    // gradients in the common geometric frame to keep a flat normal flat.
    float2 axis = f.axis;
    float top = 1 - axis.x - axis.y;
#if AK_RELIEF_LAYER
    float4 sideX = tex2D(relief,f.yz), sideZ = tex2D(relief,f.xy);
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    // Ignore lattice-cell derivative jumps in the same manner as the
    // primary projection. Keep relief and color at the same location.
    float4 grain = tex2D(relief,f.grain,.32*float2(f.dx.y,-f.dx.x),.32*float2(f.dy.y,-f.dy.x));
#else
    float4 grain = tex2D(relief,f.grain);
#endif
    float3 broadNormal = tex2D(relief,f.broad).xyz * 2 - 1;
    // Bring the rotated macro texture's gradient back into the top plane.
    broadNormal.xy = .904819 * broadNormal.xy + float2(-.425797,.425797) * broadNormal.yx;
#endif
#if AK_VARIANT != 5
#if AK_ALBEDO_FILTER
#if AK_GROUND_FILTER == 2
    float3 broad = tex2D(albedo,f.broad).rgb;
    float3 fine = tex2Dbias(albedo,float4(f.grain,0,.35)).rgb;
#elif AK_GROUND_FILTER == 3
    float3 broad = tex2D(albedo,f.broad).rgb;
    float3 fine = tex2D(albedo,f.grain).rgb;
#else
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    // A wide pixel can cross several strokes on the rotated projection.
    // Co-filter broad reflectivity, restoring the former bias in flight.
    float broadBias = .60 + .64*f.nearMix;
    float3 broad = tex2Dbias(albedo,float4(f.broad,0,broadBias)).rgb;
#else
    float3 broad = tex2Dbias(albedo,float4(f.broad,0,.60)).rgb;
#endif
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    // Filter the intermediate albedo along both projected axes.
    float3 fine = tex2D(albedo,f.grain,.8*float2(f.dx.y,-f.dx.x),.8*float2(f.dy.y,-f.dy.x)).rgb;
#else
    float3 fine = tex2Dbias(albedo,float4(f.grain,0,.65)).rgb;
#endif
#endif
#else
    float3 broad = tex2D(albedo,f.broad).rgb;
    float3 fine = tex2D(albedo,f.grain).rgb;
#endif
    color.rgb = lerp(color.rgb, broad, f.farMix);
#if AK_CONTINUOUS
    // Reference the material mean. Subtracting the broad octave here
    // made its net coefficient negative close to the viewer.
    float3 centerRGB = tex2D(albedo,float2(.5,.5),float2(2,0),float2(0,2)).rgb;
#if AK_ALBEDO_FILTER
#if AK_GROUND_FILTER >= 2
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    float grainWeight = (.24 + .16*f.groundRange)*f.nearMix;
#else
    float grainWeight = .24 * f.nearMix;
#endif
#else
    float grainWeight = .13 * f.nearMix;
#endif
#else
    float grainWeight = .35 * f.nearMix;
#endif
#if AK_CONTINUOUS && AK_TERRAIN_VARIANCE && AK_GROUND_FILTER == 5
    // A terminal mip averaged in light can sit above the mean encoded
    // sample. Estimate part of this offset from two decorrelated octaves.
    // Attenuate by resolution, slope and distance. Never alter the flight
    // pivot, alpha, emissive surfaces, or untagged vertex programs.
    float contrast = dot(fine-broad,float3(.2126,.7152,.0722));
    float offset = min(.08,1.55*contrast*contrast);
    float support = l.emission>0 ? 0 : f.nearMix*f.preserve;
#if AK_VARIANT != 10
    // Keep the original factorization on the remaining paths to stay in 22 temps.
    float3 localMean = centerRGB - centerRGB*(offset*support);
#else
    float3 localMean = centerRGB*(1-offset*support);
#endif
    color.rgb = saturate(color.rgb + grainWeight * clamp(fine-localMean,-.25,.25));
#else
    color.rgb = saturate(color.rgb + grainWeight * clamp(fine-centerRGB,-.25,.25));
#endif
#else
    float3 delta = fine - broad;
    color.rgb = saturate(color.rgb + .26 * f.nearMix * clamp(delta,-.27,.27));
#endif
#endif
#if AK_ALBEDO_FILTER
    // Match the side-plane footprint to the top through the cross-fade.
    // Keep the native sample for emissive receivers, including alpha.
#if AK_GROUND_FILTER == 2
    float sideBias = l.emission>0 ? 0.0 : .35;
#elif AK_GROUND_FILTER == 3
    float sideBias = 0.0;
#else
    float sideBias = l.emission>0 ? 0.0 : .72;
#endif
    color = top*color + axis.x*tex2Dbias(albedo,float4(f.yz,0,sideBias))
                      + axis.y*tex2Dbias(albedo,float4(f.xy,0,sideBias));
#else
    color = top * color + axis.x * tex2D(albedo,f.yz) + axis.y * tex2D(albedo,f.xy);
#endif
#if AK_TERRAIN_VARIANCE && (SPEC || AK_VARIANT == 0)
    // Approximate retained variance from the combined tap coefficients.
    // The macro image also contributes negatively to the grain difference.
#if AK_CONTINUOUS
    float2 other = float2(f.farMix,grainWeight);
#else
    float grainWeight = .26 * f.nearMix;
    float2 other = float2(f.farMix - grainWeight,grainWeight);
#endif
    float projected = dot(w,w)*(1-f.farMix)*(1-f.farMix)+dot(other,other);
    float energy = projected*top*top + dot(axis,axis);
    float boost = .8 * f.preserve * (min(1.55,rsqrt(max(.25,energy)))-1);
#if !AK_CONTINUOUS
    // The final full-chain mip is a per-albedo approximation of mean RGB.
    float3 centerRGB = tex2D(albedo,float2(.5,.5),float2(2,0),float2(0,2)).rgb;
#endif
#if AK_ALBEDO_FILTER
    // Restore some luminance contrast lost in the stochastic blend.
    // Never amplify colour noise. Leave constant and neutral inputs alone.
#if AK_CONTINUOUS && AK_TERRAIN_VARIANCE && AK_GROUND_FILTER == 5
    float3 residual = color.rgb-localMean;
#else
    float3 residual = color.rgb-centerRGB;
#endif
    float y = dot(residual,float3(.2126,.7152,.0722));
#if AK_GROUND_FILTER >= 2
    // Preserve more mixed luminance while keeping chroma gain below unity.
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    float3 recoveredRGB = boost*((.24+.24*f.nearMix)*y - .52*(residual-y));
#else
    float3 recoveredRGB = boost*(.65*y - .24*(residual-y));
#endif
#else
    float3 recoveredRGB = boost*(.24*y - .52*(residual-y));
#endif
#else
    float3 recoveredRGB = (color.rgb-centerRGB)*boost;
#endif
    color.rgb += clamp(recoveredRGB,-.6*color.rgb,.6*(1-color.rgb));
#endif
#if AK_FLIGHT && (SPEC || AK_VARIANT == 0)
    // Extend the existing 4 m and 21 m scales to an oblique ~90 m octave.
    // The y component keeps relief on vertical cliffs. Keep coordinates
    // world locked: interpolating the UV with distance would swim in flight.
)AKT"
	R"AKT(    float2 macroUV = f.broad.yx*.25 + float2(.02,-.02)*f.yz.x;
    float3 macroColor = tex2D(albedo,macroUV).rgb;
#if AK_CONTINUOUS
    // The broad and ninety-meter octaves are projected differently.
    // Recover the macro slope through the transpose of its coordinate
    // transform (X, height, -Z) and project it onto the same terrain basis.
    float2 macroN = tex2D(relief,macroUV).xy * 2 - 1;
    float3 macroSlope = float3(.904819*macroN.y-.425797*macroN.x,
                              .425797*(macroN.x-macroN.y),
                              -.904819*macroN.x-.425797*macroN.y);
    float2 macroTangent = float2(dot(macroSlope,f.tangent),dot(macroSlope,f.bitangent));
#endif
#if !AK_TERRAIN_VARIANCE && !AK_CONTINUOUS
    float3 centerRGB = tex2D(albedo,float2(.5,.5),float2(2,0),float2(0,2)).rgb;
#endif
    // A signed residual avoids a constant exposure change and keeps a
    // constant albedo flat. Limit excursions on strongly painted surfaces.
    float3 macroDelta = clamp(macroColor-centerRGB,-.25,.25);
    color.rgb = saturate(color.rgb + .42*f.flightMix*macroDelta);
#endif
#if AK_RELIEF_LAYER
    float2 dx = (sideX.xy * 2 - 1) * axis.x;
    float2 dz = (sideZ.xy * 2 - 1) * axis.y;
    float3 gradient = float3(dz.x,dx.x + dz.y,-dx.y);
#if !AK_ALBEDO_FILTER
    float2 perturb = float2(dot(gradient,f.tangent),dot(gradient,f.bitangent));
#endif
    float3 raw = normal * 2 - 1;
    // The broad projection must move the normal at the same rate as
    // albedo, including across tile and camera-distance transitions.
    raw = lerp(raw,broadNormal,f.farMix);
    float variance = saturate(1 - dot(raw,raw)) * top;
    // Recover shallow relief lost to filtering without multiplying sharp
    // rock faces or turning a uniform normal into a directional bias.
    float shallow = saturate(1 - 4 * dot(raw.xy,raw.xy));
#if AK_RELIEF_FILTER
    // Fade the shallow-normal boost with the major projected UV axis.
    // Preserve the 256 and finer levels. Stop boosting at 64 texels/tile.
    // Shortened normals already carry variance. Only supply a lower bound
    // for unit-length filtered mips, without adding it twice or changing walls.
#if AK_CONTINUOUS
    float unresolved = f.unresolved;
#else
    float footprint2 = max(dot(f.dx,f.dx),dot(f.dy,f.dy));
#if defined(AK_TERRAIN_AF) && AK_TERRAIN_AF > 1
    // Squared major/minor axes of the UV Jacobian. The minor axis controls
    // the filtered mip until the hardware anisotropy limit is reached.
    float xx = dot(f.dx,f.dx), yy = dot(f.dy,f.dy), xy = dot(f.dx,f.dy);
    float major = .5*(xx+yy+sqrt(max(0,(xx-yy)*(xx-yy)+4*xy*xy)));
    float determinant = f.dx.x*f.dy.y-f.dx.y*f.dy.x;
    footprint2 = max(major*(1.0/(AK_TERRAIN_AF*AK_TERRAIN_AF)), determinant*determinant/max(major,1e-14));
#endif
    float unresolved = saturate((65536.0 * footprint2 - 1.0) * (1.0/15.0));
#endif
    variance = max(variance, .04 * unresolved * top);
#if AK_ALBEDO_FILTER
    raw.xy *= 1 + .28 * shallow * shallow * (1 - unresolved);
#else
    raw.xy *= 1 + .75 * shallow * shallow * (1 - unresolved);
#endif
#else
    raw.xy *= 1 + .75 * shallow * shallow;
#endif
#if AK_CONTINUOUS
    float2 grainN = grain.xy * 2 - 1;
    grainN = float2(-grainN.y,grainN.x);
#if AK_ALBEDO_FILTER
    // UV=(X,-Z), sideX=(Y,-Z), sideZ=(X,Y). Sum the three
    // gradients in the world frame before projecting onto terrain.
    float2 upper = (raw.xy + grainN * (.24*f.nearMix))*top;
    gradient.xz += float2(upper.x,-upper.y);
    float2 tangent = float2(dot(gradient,f.tangent),dot(gradient,f.bitangent));
#else
    float2 tangent = (raw.xy + grainN * (.48*f.nearMix)) * top + perturb;
#endif
    tangent += .32*f.flightMix*macroTangent;
#else
    float2 tangent = (raw.xy + (grain.xy * 2 - 1) * (.37*f.nearMix)) * top + perturb;
#endif
    normal = normalize(float3(tangent, max(.28, raw.z * top + axis.x * (2*sideX.z-1) + axis.y * (2*sideZ.z-1))));
    // Only the stochastic top projection has a measured cavity term.
    recess *= top * (1 - f.farMix);
#else
    // The non-specular path may blend three materials in one PS2a pass.
    // Fade lateral normals to the geometric surface to stay in 22 registers.
    normal = normalize(float3((normal.xy * 2 - 1) * top, max(.28,normal.z * 2 - 1)));
#endif
#else
    normal = normalize(normal * 2 - 1);
#endif
    float nl = dot(normal,l.key);
#if AK_FLIGHT && (SPEC || AK_VARIANT == 0) && AK_LANDSCAPE
    // Match the AK_BASE object ramp. The terrain VS has already tinted
    // ambient, but leaves the directional term for this shader.
#if AK_CONTINUOUS && AK_TERRAIN_VARIANCE && AK_GROUND_FILTER == 5 && AK_VARIANT == 10 && !AK_GROUND
    // The two directional weights already saturate. Clamp only the
    // angular falloff, avoiding redundant operations on the PS2a path.
    float facing = nl;
#else
    float facing = clamp(nl,-1,1);
#endif
    float3 front = max(0,cKey.rgb);
    float3 sideLight = max(0,cKey.rgb+cSide.rgb);
    float3 back = max(0,sideLight-cBack.rgb);
#if AK_GROUND
    // c1/c3/c4 contain the directional, tangent and rear illumination.
    // Integrate the sky over the broad receiver, not every normal texel.
    // Only the sun sees fine relief. Let grazing slopes transition smoothly.
    float plane = l.key.z;
    float sun = saturate(lerp(plane,facing,.72))*saturate(1+5*plane);
    float3 field = lerp(sideLight*sideLight,back*back,saturate(-plane));
    float3 hemi = sqrt(lerp(field,front*front,sun));
#else
    float3 sky = .65*sideLight + .35*back;
#if AK_CONTINUOUS && AK_TERRAIN_VARIANCE && AK_GROUND_FILTER == 5 && AK_VARIANT == 10
    float3 bounce = sky*(.48+.22*saturate(1-abs(facing)));
#else
    float3 bounce = sky*(.48+.22*(1-abs(facing)));
#endif
    float3 direct = lerp(sideLight*sideLight,front*front,saturate(facing))
                  + (back*back-sideLight*sideLight)*saturate(-facing);
    float3 hemi = sqrt(max(0,direct+bounce*bounce));
#endif
#else
    float3 hemi = cKey.rgb + cSide.rgb * (1 - max(nl,0)) + cBack.rgb * min(nl,0);
#endif
#if AK_LANDSCAPE && AK_RELIEF_LAYER
    hemi *= 1 - .32 * recess * (1 - saturate(nl));
#endif
    float lum = color.a * l.emission;
#if AK_FLIGHT && (SPEC || AK_VARIANT == 0) && AK_LANDSCAPE
#if AK_RELIEF_FILTER
    // Combine the tinted directional and ambient terms in squared space.
    // Keep the original emissive floor and output alpha.
    float3 litHemi = l.tint*hemi;
#if AK_CONTINUOUS
    // Attenuate indirect light in measured recesses. Leave the key,
    // authored emission floor and output alpha intact.
    float3 ambient = l.ambient * (1 - .25*recess);
    float4 result = float4(color.rgb * max(sqrt(ambient*ambient + litHemi*litHemi),lum),.5*lum);
#else
    float4 result = float4(color.rgb * max(sqrt(l.ambient*l.ambient + litHemi*litHemi),lum),.5*lum);
#endif
#else
    float4 result = float4(color.rgb * max(l.ambient+l.tint*hemi,lum),.5*lum);
#endif
#else
    float4 result = float4(color.rgb * max(saturate(l.ambient+l.tint*hemi),lum),.5*lum);
#endif
#if SPEC
#if AK_ALBEDO_FILTER
    // Co-filter reflectivity with albedo. The mask is independent of
    // normal variance, which is accounted for once by the width below.
    float spec = w.x*tex2D(reflectivity,f.u0,adx,ady).r + w.y*tex2D(reflectivity,f.u1,adx,ady).r
               + w.z*tex2D(reflectivity,f.u2,adx,ady).r;
#else
    float spec = w.x * FETCH(reflectivity,f.u0).r + w.y * FETCH(reflectivity,f.u1).r + w.z * FETCH(reflectivity,f.u2).r;
#endif
#if AK_LANDSCAPE
    // Broaden the lobe as the filtered normals diverge and conserve its
    // integral. Keep the original specular map, power and material tint.
#if AK_ALBEDO_FILTER
#if AK_GROUND_FILTER == 2
    spec = lerp(spec,tex2D(reflectivity,f.broad).r,f.farMix)*top
        + axis.x*tex2Dbias(reflectivity,float4(f.yz,0,.35)).r
        + axis.y*tex2Dbias(reflectivity,float4(f.xy,0,.35)).r;
#elif AK_GROUND_FILTER == 3
    spec = lerp(spec,tex2D(reflectivity,f.broad).r,f.farMix)*top
        + axis.x*tex2D(reflectivity,f.yz).r
        + axis.y*tex2D(reflectivity,f.xy).r;
#else
#if AK_CONTINUOUS && AK_GROUND_FILTER >= 4
    spec = lerp(spec,tex2Dbias(reflectivity,float4(f.broad,0,broadBias)).r,f.farMix)*top
#else
    spec = lerp(spec,tex2Dbias(reflectivity,float4(f.broad,0,.60)).r,f.farMix)*top
#endif
        + axis.x*tex2Dbias(reflectivity,float4(f.yz,0,.72)).r
        + axis.y*tex2Dbias(reflectivity,float4(f.xy,0,.72)).r;
#endif
    // A cliff can occupy the full pixel. Charge measured normal variance
    // for the side projection only for its own fraction of the footprint.
    float3 sx = sideX.xyz*2-1;
    float3 sz = sideZ.xyz*2-1;
    variance += dot(axis,saturate(.995-float2(dot(sx,sx),dot(sz,sz))));
#else
    spec = lerp(spec,tex2D(reflectivity,f.broad).r,f.farMix) * top
        + axis.x * tex2D(reflectivity,f.yz).r + axis.y * tex2D(reflectivity,f.xy).r;
#endif
#if AK_GROUND
    // The old highlight survived even on a patch facing away from the key.
    spec *= sun;
#endif
    float power = max(cPower.w,1);
    float filtered = power / (1 + .33 * power * variance);
    spec *= (filtered + 2)/(power + 2) * (1 - .55*recess);
    float3 r = cSpecular.rgb*cMaterial.rgb*spec*pow(saturate(dot(normal,l.halfway)),filtered);
#else
    float3 r = cSpecular.rgb*cMaterial.rgb*spec*pow(saturate(dot(normal,l.halfway)),cPower.w);
#endif
    result += float4(r,.5*cMaterial.a*dot(r,float3(.3,.59,.11)));
#endif
#if AK_FLIGHT && (SPEC || AK_VARIANT == 0) && AK_LANDSCAPE
#if AK_GROUND
    // Match the masonry shoulder without changing the resolve or LUT.
    float peak = max(result.r,max(result.g,result.b));
    float over = max(0,peak-.76);
    result.rgb *= (peak-over+over/(1+over/.24))/max(.00001,peak);
#else
    // Similar hue-preserving shoulder as AK_BASE, before pass weights.
    float peak = max(result.r,max(result.g,result.b));
    float over = max(0,peak-.75);
    result.rgb *= (peak-over+over/(1+over/.25))/max(.0001,peak);
#endif
#endif
    return result;
}

float4 main(float3 indirect:COLOR0,float3 vertex:COLOR1,
    float3 t0:TEXCOORD0,float4 t1:TEXCOORD1,float4 t2:TEXCOORD2,float4 t3:TEXCOORD3,
    float4 t4:TEXCOORD4,float4 t5:TEXCOORD5,float4 t6:TEXCOORD6,float4 t7:TEXCOORD7) : COLOR0
{
    Light l;
    l.ambient = indirect;
    l.tint = vertex;
    l.key = normalize(t0);
    l.view = normalize(VIEW);
    l.halfway = normalize(HALF_VECTOR);
    l.emission = EMIT;
    Footprint f = footprint(t1.xy);
#if AK_LANDSCAPE
    landscape(f,t1,GEO);
#if AK_RELIEF_LAYER
    float3 toUnitFrame = float3(f.tangentScale,f.tangentScale,1);
    l.key = normalize(t0 * toUnitFrame);
    l.view = normalize(VIEW * toUnitFrame);
    l.halfway = normalize(HALF_VECTOR * toUnitFrame);
#endif
#endif
#if AK_VARIANT == 0
    return layer(f,l,sD0,sN0,sD0);
#endif
#if AK_VARIANT == 1
    return layer(f,l,sD0,sN0,map2);
#endif
#if AK_VARIANT == 2
    return lerp(layer(f,l,sD0,sN0,sD0),layer(f,l,map2,map3,sD0),mask(f,tex2D(map4,t2.xy).a));
#endif
#if AK_VARIANT == 3
    return layer(f,l,sD0,sN0,map3) * (1 - mask(f,tex2D(map2,t2.xy).a));
#endif
#if AK_VARIANT == 4
    return layer(f,l,sD0,sN0,map3) * mask(f,tex2D(map2,t2.xy).a);
#endif
#if AK_VARIANT == 5
    return lerp(lerp(layer(f,l,sD0,sN0,sD0),layer(f,l,map2,map3,sD0),mask(f,tex2D(map4,t2.xy).a)),layer(f,l,map5,map6,sD0),mask(f,tex2D(map7,t3.xy).a));
#endif
#if AK_VARIANT == 6
    return layer(f,l,sD0,sN0,map4) * (1 - mask(f,tex2D(map2,t2.xy).a)) * (1 - mask(f,tex2D(map3,t3.xy).a));
#endif
#if AK_VARIANT == 7
    return layer(f,l,sD0,sN0,map4) * mask(f,tex2D(map2,t2.xy).a) * (1 - mask(f,tex2D(map3,t3.xy).a));
#endif
#if AK_VARIANT == 8
    return layer(f,l,sD0,sN0,map3) * mask(f,tex2D(map2,t3.xy).a);
#endif
#if AK_VARIANT == 9
    return lerp(layer(f,l,sD0,sN0,sD0),layer(f,l,map2,map3,sD0),mask(f,tex2D(map4,t2.xy).a)) * (1 - mask(f,tex2D(map5,t3.xy).a));
#endif
#if AK_VARIANT == 10
    return layer(f,l,sD0,sN0,map5) * (1 - mask(f,tex2D(map2,t2.xy).a)) * (1 - mask(f,tex2D(map3,t3.xy).a)) * (1 - mask(f,tex2D(map4,t4.xy).a));
#endif
#if AK_VARIANT == 11
    return lerp(layer(f,l,sD0,sN0,sD0),layer(f,l,map3,map4,sD0),mask(f,tex2D(map5,t4.xy).a)) * mask(f,tex2D(map2,t3.xy).a);
#endif
#if AK_VARIANT == 12
    return layer(f,l,sD0,sN0,map5) * mask(f,tex2D(map2,t2.xy).a) * (1 - mask(f,tex2D(map3,t3.xy).a)) * (1 - mask(f,tex2D(map4,t4.xy).a));
#endif
#if AK_VARIANT == 13
    return layer(f,l,sD0,sN0,map4) * mask(f,tex2D(map2,t3.xy).a) * (1 - mask(f,tex2D(map3,t4.xy).a));
#endif
#if AK_VARIANT == 14
    return layer(f,l,sD0,sN0,map3) * mask(f,tex2D(map2,t4.xy).a);
#endif
}
)AKT";
	size_t const terrainProgramCount = sizeof(terrainPrograms) / sizeof(terrainPrograms[0]);
	void * volatile pendingTerrainBinds[terrainProgramCount] = {};
	volatile LONG hasTerrainTrace = 0;

	void selectTerrainProgram(char const * path, DWORD const * program, IDirect3DPixelShader9 *& original)
	{
		if (!path || !original || !ConfigFile::getKeyBool("ClientTerrain", "terrainHexBlend", false))
			return;
		for (size_t i = 0; i < terrainProgramCount; ++i)
		{
			SurfaceProgram const & entry = terrainPrograms[i];
			if (_stricmp(entry.path, path) != 0)
				continue;
			bool const trace = ConfigFile::getKeyBool("NextGen/Materials", "materialTrace", false);
			if (D3DXGetShaderSize(program) != entry.length ||
				Direct3d9_ShaderCache::fnv1a64(program, entry.length) != entry.fingerprint)
			{
				if (trace)
					logSurface("terrain-fallback", entry, "different executable");
				return;
			}
			D3DCAPS9 caps;
			IDirect3DDevice9 * device = Direct3d9::getDevice();
			if (!device || FAILED(device->GetDeviceCaps(&caps)) ||
				caps.PixelShaderVersion < D3DPS_VERSION(3, 0) ||
				!(caps.PS20Caps.Caps & D3DPS20CAPS_GRADIENTINSTRUCTIONS))
			{
				if (trace)
					logSurface("terrain-fallback", entry, "requires SM3 hardware and explicit gradients");
				return;
			}
			bool const landscape = ConfigFile::getKeyBool("ClientTerrain", "terrainLandscape", false);
			bool const flight = landscape && ConfigFile::getKeyBool("ClientTerrain", "terrainFlightResponse", false)
				&& (strstr(entry.path, "_spec.psh") != NULL || strcmp(entry.variant, "0") == 0);
			char const * scale = ConfigFile::getKeyInt("ClientTerrain", "materialRepeat", 1) == 2 ? ".5" : ".25";
			bool const continuous = flight && ConfigFile::getKeyBool("ClientTerrain","terrainReliefFilter",false)
                && ConfigFile::getKeyBool("ClientTerrain","terrainDetailContinuity",false);
            bool const ground = continuous && ConfigFile::getKeyBool("NextGen/Materials","groundIrradiance",false);
            bool const soften = continuous && ConfigFile::getKeyBool("NextGen/Materials","groundFilter",false);
            // Preserve the original on/off path on absent or invalid input.
            int const shaping = soften ? ConfigFile::getKeyInt("NextGen/Materials","groundFilterMode",0) : 0;
            char const *filterMacro = !soften ? "0" : shaping==1 ? "2" : shaping==2 ? "3" : shaping==3 ? "4" : shaping==4 ? "5" : "1";
            DWORD const af = Direct3d9::getWorldAnisotropy();
            Direct3d9_ShaderCache::Macro const defines[] = {
                { "AK_GROUND_IRRADIANCE", ground ? "1" : "0" },
                { "AK_GROUND_FILTER", filterMacro },
                { "AK_DETAIL_CONTINUITY", continuous ? "1" : "0" },
                { "AK_TERRAIN_AF", af==16?"16":af==8?"8":af==4?"4":af==2?"2":"1" },
				{ "AK_VARIANT", entry.variant }, { "AK_LANDSCAPE", landscape ? "1" : "0" },
				{ "AK_SCALE", scale }, { "AK_FLIGHT", flight ? "1" : "0" },
				// Multi-layer matte passes use the existing 22-register path.
				{ "AK_RELIEF_FILTER", landscape && ConfigFile::getKeyBool("ClientTerrain","terrainReliefFilter",false) ? "1" : "0" },
				{ "AK_TERRAIN_VARIANCE", landscape && ConfigFile::getKeyBool("ClientTerrain","terrainPreserveVariance",false) ? "1" : "0" },
				{ NULL, NULL }
			};
#ifdef D3DXSHADER_OPTIMIZATION_LEVEL3
			unsigned long const compileFlags = D3DXSHADER_OPTIMIZATION_LEVEL3;
#else
			unsigned long const compileFlags = 0;
#endif
			char error[512] = {};
			IDirect3DPixelShader9 * replacement = Direct3d9_PixelShaderProgramData::compileNextGenPS(
				terrainSource, "main", "ps_2_a", defines, compileFlags, error, sizeof(error));
			if (!replacement)
			{
				if (trace)
					logSurface("terrain-fallback", entry, error[0] ? error : "compile or create failed");
				return;
			}
			original->Release();
			original = replacement;
			// Tied to the verified stock executable and successful replacement above.
			if (trace)
			{
				logSurface("terrain-created", entry, ground ? (soften ? "ground-both" : "ground-irradiance") : soften ? "ground-filter" : continuous ? "landscape-continuous" : flight ? "landscape-flight" : (landscape ? "landscape" : "hex"));
				if (shaping==1 || shaping==2 || shaping==3 || shaping==4)
					logSurface("terrain-profile",entry,shaping==1 ? "balanced" : shaping==2 ? "native" : shaping==4 ? "pivot" : "layered");
				InterlockedExchangePointer(&pendingTerrainBinds[i], replacement);
				InterlockedExchange(&hasTerrainTrace, 1);
			}
			return;
		}
	}

	// The original near-horizontal cloud plane ends at a square footprint
	// with no edge alpha in the shipped shaders. Fade to the visible sky
	// using the true elevation of each ray, independent of player heading.
	SurfaceProgram const cloudProgram = {
		"pixel_program/cloudlayer.psh", 148, 0x0e45a6ff957cbb5cULL, "horizon"
	};
	void * volatile pendingCloudBind = NULL;

	char const cloudHorizonSource[] = R"AKCL(
sampler2D cloudMap : register(s0);
sampler2D normalMap : register(s1);
float4 sun : register(c1);
float4 layer : register(c5);
float4 main(float3 ambient:COLOR0, float4 tex:TEXCOORD0,
            float4 detail:TEXCOORD1, float3 encodedLight:TEXCOORD2) : COLOR0
{
    float4 base = tex2D(cloudMap,tex.xy);
    float3 n = tex2D(normalMap,detail.xy).xyz * 2 - 1;
    float3 light = encodedLight * 2 - 1;
    light *= 1.5 - .5 * dot(light,light);
    float3 lit = ambient + sun.rgb * saturate(dot(n,light));

    // Preserve the stock sample if the VS did not supply our signature.
    // All four edges of the stock 10 m high plane are >= 200 m away.
    // sin(atan(10 / 200)) < .05, so the entire boundary vanishes.
    float linked = 1 - step(.01,abs(detail.w - .5));
    float elevation = 10 * rsqrt(100 + dot(tex.zw,tex.zw));
    float haze = saturate(24 * detail.z);
    float clear = smoothstep(.052, .140 + .10*haze, elevation);
    return float4(lit * base.rgb, base.a * lerp(1, clear, linked)) * layer;
}
)AKCL";

	void selectCloudHorizon(char const * path, DWORD const * program, IDirect3DPixelShader9 *& original)
	{
		if (!path || !original || _stricmp(path, cloudProgram.path) != 0 ||
			!ConfigFile::getKeyBool("ClientTerrain", "cloudHorizon", false))
			return;
		bool const trace = ConfigFile::getKeyBool("NextGen/Materials", "materialTrace", false);
		if (D3DXGetShaderSize(program) != cloudProgram.length ||
			Direct3d9_ShaderCache::fnv1a64(program, cloudProgram.length) != cloudProgram.fingerprint ||
			!Direct3d9_PixelShaderProgramData::supportsShaderModel3())
		{
			if (trace)
				logSurface("cloud-fallback", cloudProgram, "requires known cloudlayer and SM3 device");
			return;
		}
		char error[512] = {};
		IDirect3DPixelShader9 * shader = Direct3d9_PixelShaderProgramData::compileNextGenPS(
			cloudHorizonSource, "main", "ps_2_0", NULL, 0, error, sizeof(error));
		if (!shader)
		{
			if (trace)
				logSurface("cloud-fallback", cloudProgram, error[0] ? error : "compile or create failed");
			return;
		}
		original->Release();
		original = shader;
		if (trace)
		{
			logSurface("cloud-created", cloudProgram);
			InterlockedExchangePointer(&pendingCloudBind, shader);
		}
	}

	void consumeTerrainBind(IDirect3DPixelShader9 * shader, bool bound)
	{
		if (pendingCloudBind == shader &&
			InterlockedCompareExchangePointer(&pendingCloudBind, NULL, shader) == shader && bound)
			logSurface("cloud-bound", cloudProgram);
		if (!hasTerrainTrace)
			return;
		for (size_t i = 0; i < terrainProgramCount; ++i)
		{
			IDirect3DPixelShader9 * expected = shader;
			if (pendingTerrainBinds[i] == shader &&
				InterlockedCompareExchangePointer(&pendingTerrainBinds[i], NULL, expected) == expected && bound)
				logSurface("terrain-bound", terrainPrograms[i]);
		}
	}
}
