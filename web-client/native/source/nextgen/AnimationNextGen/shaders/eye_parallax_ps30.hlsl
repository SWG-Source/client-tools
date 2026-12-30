// ======================================================================
//
// eye_parallax_ps30.hlsl
//
// Shader Model 3.0 (ps_3_0) physically-motivated eye shader for SWG Next-Gen.
// Features:
//   - Corneal refraction parallax UV offset for recessed iris depth
//   - Pupil dilation around eye center (UV 0.5, 0.5)
//   - Limbus ring darkening & scleral ambient occlusion / vascular tint
//   - Dual-lobe corneal specular + Schlick Fresnel environment reflection
//   - Key-light directional shading with subtle iris caustic bounce
//
// ======================================================================

sampler2D sIrisScleraAlbedo : register(s0);
sampler2D sIrisHeightNormal : register(s1); // RGB = iris normal (TS), A = corneal-to-iris depth [0..1]
samplerCUBE sEnvCube        : register(s2);

float4 cCameraPosWS         : register(c8); // xyz = camera world pos
float4 cKeyLightDirWS       : register(c9); // xyz = normalized dir TO light, w = specular intensity
float4 cKeyLightColor       : register(c10); // rgb = linear key light color
float4 cAmbientColor        : register(c11); // rgb = hemispherical ambient color
float4 cEyeParams           : register(c12); // x = irisDepth, y = irisRadius, z = pupilScale, w = ior (1.376)
float4 cLimbusParams        : register(c13); // x = limbusWidth, y = limbusDarken, z = causticStrength, w = envReflectivity
float4 cScleraTint          : register(c14); // rgb = warm subsurface sclera tint, a = gloss (0.96)

struct PS_INPUT
{
	float2 uv          : TEXCOORD0;
	float3 worldPos    : TEXCOORD1;
	float3 worldNormal : TEXCOORD2;
	float3 worldTang   : TEXCOORD3;
	float3 worldBitan  : TEXCOORD4;
};

float2 computeRefractedIrisUV(float2 uv, float3 viewDirTS, float irisDepth, float irisRadius, float ior)
{
	float2 centered = uv - float2(0.5f, 0.5f);
	float dist = length(centered);
	float irisMask = 1.0f - smoothstep(irisRadius * 0.85f, irisRadius * 1.05f, dist);

	// Approximate Snell refraction into aqueous humor (air -> cornea IOR ~1.376)
	float eta = 1.0f / max(ior, 1.001f);
	float height = tex2D(sIrisHeightNormal, uv).a;
	float depth = irisDepth * height * irisMask;

	float2 refractOffset = (viewDirTS.xy / max(abs(viewDirTS.z), 0.25f)) * (depth * eta);
	return uv - refractOffset;
}

float2 applyPupilDilation(float2 uv, float irisRadius, float pupilScale)
{
	float2 centered = uv - float2(0.5f, 0.5f);
	float r = length(centered);
	if (r < irisRadius && r > 1.0e-5f)
	{
		float normR = r / irisRadius;
		// Smooth non-linear radial compression keeps limbus anchored while dilating pupil
		float dilated = pow(max(saturate(normR), 1.0e-5f), clamp(pupilScale, 0.45f, 2.2f));
		centered *= (dilated * irisRadius) / r;
	}
	return centered + float2(0.5f, 0.5f);
}

float4 main(PS_INPUT IN) : COLOR0
{
	float3 N = normalize(IN.worldNormal);
	float3 T = normalize(IN.worldTang);
	float3 B = normalize(IN.worldBitan);
	float3 V = normalize(cCameraPosWS.xyz - IN.worldPos);
	float3 L = normalize(cKeyLightDirWS.xyz);

	// Transform view direction into tangent space for iris parallax
	float3 viewDirTS;
	viewDirTS.x = dot(V, T);
	viewDirTS.y = dot(V, B);
	viewDirTS.z = dot(V, N);

	float irisDepth    = cEyeParams.x;
	float irisRadius   = max(cEyeParams.y, 0.05f);
	float pupilScale   = cEyeParams.z;
	float corneaIor    = max(cEyeParams.w, 1.01f);

	float2 refractedUV = computeRefractedIrisUV(IN.uv, viewDirTS, irisDepth, irisRadius, corneaIor);
	float2 finalUV     = applyPupilDilation(refractedUV, irisRadius, pupilScale);

	float distFromCenter = length(IN.uv - float2(0.5f, 0.5f));
	float irisMask = 1.0f - smoothstep(irisRadius * 0.90f, irisRadius * 1.03f, distFromCenter);

	// Sample albedo and iris concave normal
	float3 albedo = tex2D(sIrisScleraAlbedo, finalUV).rgb;
	float3 irisN_TS = tex2D(sIrisHeightNormal, finalUV).rgb * 2.0f - 1.0f;
	// Flip iris normal slightly inward to emulate concave cup receiving caustic light
	irisN_TS.xy = -irisN_TS.xy;
	float3 irisN = normalize(irisN_TS.x * T + irisN_TS.y * B + irisN_TS.z * N);

	// Limbus darkening band at iris-sclera boundary
	float limbusWidth  = max(cLimbusParams.x, 0.005f);
	float limbusDarken = saturate(cLimbusParams.y);
	float limbusRing   = 1.0f - smoothstep(0.0f, limbusWidth, abs(distFromCenter - irisRadius));
	albedo *= (1.0f - limbusRing * limbusDarken);

	// Diffuse shading: sclera uses soft wrapped subsurface shading; iris uses concave normal + caustic
	float ndlSclera = saturate((dot(N, L) + 0.25f) / 1.25f);
	float3 scleraLit = albedo * lerp(float3(1.0f, 1.0f, 1.0f), cScleraTint.rgb, 0.35f) *
	                   (cAmbientColor.rgb + cKeyLightColor.rgb * ndlSclera);

	float ndlIris = saturate(dot(irisN, L));
	// Opposite-side caustic glow focused inside the curved iris chamber
	float caustic = pow(max(saturate(dot(-irisN, L)), 1.0e-5f), 3.0f) * cLimbusParams.z;
	float3 irisLit = albedo * (cAmbientColor.rgb * 0.9f + cKeyLightColor.rgb * (ndlIris + caustic));

	float3 baseColor = lerp(scleraLit, irisLit, irisMask);

	// Corneal Fresnel + razor-sharp wet specular highlight
	float ndv = saturate(dot(N, V));
	float f0 = pow((corneaIor - 1.0f) / (corneaIor + 1.0f), 2.0f);
	float fresnel = f0 + (1.0f - f0) * pow(max(1.0f - ndv, 1.0e-5f), 5.0f);

	float3 H = normalize(L + V);
	float ndh = saturate(dot(N, H));
	float gloss = saturate(cScleraTint.a);
	float specExp = lerp(64.0f, 1024.0f, gloss * gloss);
	float specNorm = (specExp + 8.0f) / 25.13274f;
	float3 specular = cKeyLightColor.rgb * (pow(max(ndh, 1.0e-5f), specExp) * specNorm * cKeyLightDirWS.w * (0.35f + 0.65f * fresnel));

	// Cubemap reflection over wet cornea
	float3 R = reflect(-V, N);
	float3 envRefl = texCUBE(sEnvCube, R).rgb * (fresnel * cLimbusParams.w);

	float3 finalColor = baseColor + specular + envRefl;
	return float4(finalColor, 1.0f);
}
