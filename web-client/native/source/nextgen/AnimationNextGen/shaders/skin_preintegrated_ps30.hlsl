// ======================================================================
//
// skin_preintegrated_ps30.hlsl
//
// Shader Model 3.0 (ps_3_0) pre-integrated subsurface scattering skin shader
// for SWG Next-Gen (based on Eric Penner's curvature-dependent SSS LUT).
// Features:
//   - Pre-integrated diffuse SSS lookup (fallback analytic wrap if LUT unbound)
//   - Micro-normal detail blending for pores / fine skin grain
//   - Dual-lobe Kelemen/Szirmay-Kalos + GGX-like specular (epidermis + oil sheen)
//   - Melanin/hemoglobin tone control & cavity occlusion
//   - Back-lit thin-feature translucency (ears, nostrils, eyelids)
//
// ======================================================================

sampler2D sAlbedoCavity     : register(s0); // RGB = albedo, A = cavity AO [0..1]
sampler2D sBaseNormalRough  : register(s1); // RGB = tangent-space normal, A = roughness [0..1]
sampler2D sPreIntSssLut     : register(s2); // U = NdotL*0.5+0.5, V = skin curvature [0..1]
sampler2D sDetailNormal     : register(s3); // RGB = micro-pore tangent-space normal
sampler2D sThicknessMap     : register(s4); // R = subsurface thickness [0..1]

float4 cCameraPosWS         : register(c8);
float4 cKeyLightDirWS       : register(c9); // xyz = normalized dir TO light, w = key specular scale
float4 cKeyLightColor       : register(c10);
float4 cAmbientColor        : register(c11);
float4 cSkinParams          : register(c12); // x = curvatureScale, y = detailTiling, z = detailStrength, w = useAnalyticSss
float4 cTranslucencyParams  : register(c13); // rgb = warm hemoglobin scatter tint, a = translucency power
float4 cSpecularParams      : register(c14); // x = primaryRoughBias, y = oilLobeRoughness, z = oilLobeWeight, w = f0 (0.028)

struct PS_INPUT
{
	float2 uv          : TEXCOORD0;
	float3 worldPos    : TEXCOORD1;
	float3 worldNormal : TEXCOORD2;
	float3 worldTang   : TEXCOORD3;
	float3 worldBitan  : TEXCOORD4;
};

float3 analyticPreIntegratedSss(float ndl, float curvature)
{
	// Smooth RGB wrap approximation matching Penner's red-dominant scatter falloff
	float wrapR = lerp(0.18f, 0.52f, curvature);
	float wrapG = lerp(0.08f, 0.24f, curvature);
	float wrapB = lerp(0.04f, 0.14f, curvature);

	float3 diff;
	diff.r = smoothstep(-wrapR, 1.0f, ndl);
	diff.g = smoothstep(-wrapG, 1.0f, ndl);
	diff.b = smoothstep(-wrapB, 1.0f, ndl);
	return diff;
}

float dualLobeSkinSpecular(float ndh, float ndl, float ndv, float roughness, float f0)
{
	// Primary epidermal lobe (GGX NDF)
	float a  = max(roughness * roughness, 0.015f);
	float a2 = a * a;
	float denom = (ndh * ndh * (a2 - 1.0f) + 1.0f);
	float D1 = a2 / max(3.14159265f * denom * denom, 1.0e-5f);

	// Secondary softer oil/sebum sheen lobe
	float r2 = clamp(cSpecularParams.y, 0.08f, 0.95f);
	float b  = r2 * r2;
	float b2 = b * b;
	float denom2 = (ndh * ndh * (b2 - 1.0f) + 1.0f);
	float D2 = b2 / max(3.14159265f * denom2 * denom2, 1.0e-5f);

	float D = lerp(D1, D2, saturate(cSpecularParams.z));

	// Smith-Schlick geometry approximation
	float k = (roughness + 1.0f);
	k = (k * k) * 0.125f;
	float gL = ndl / (ndl * (1.0f - k) + k);
	float gV = ndv / (ndv * (1.0f - k) + k);

	// Schlick Fresnel (skin IOR ~1.4 => F0 ~0.028)
	float fresnel = f0 + (1.0f - f0) * pow(max(1.0f - ndv, 1.0e-5f), 5.0f);
	return (D * gL * gV * fresnel) / max(4.0f * ndl * ndv, 1.0e-4f);
}

float4 main(PS_INPUT IN) : COLOR0
{
	float4 albedoSample = tex2D(sAlbedoCavity, IN.uv);
	float3 albedo = albedoSample.rgb;
	float  cavity = saturate(albedoSample.a);

	float4 baseNrmRough = tex2D(sBaseNormalRough, IN.uv);
	float3 nBase = baseNrmRough.rgb * 2.0f - 1.0f;
	float  roughness = clamp(baseNrmRough.a + cSpecularParams.x, 0.08f, 0.98f);

	// Micro-normal detail blending (RNM-lite in tangent space)
	float3 nDetail = tex2D(sDetailNormal, IN.uv * cSkinParams.y).rgb * 2.0f - 1.0f;
	nDetail.xy *= cSkinParams.z;
	float3 nCombinedTS = normalize(float3(nBase.xy + nDetail.xy, nBase.z * nDetail.z));

	float3 T = normalize(IN.worldTang);
	float3 B = normalize(IN.worldBitan);
	float3 Ngeom = normalize(IN.worldNormal);
	float3 N = normalize(nCombinedTS.x * T + nCombinedTS.y * B + nCombinedTS.z * Ngeom);

	float3 V = normalize(cCameraPosWS.xyz - IN.worldPos);
	float3 L = normalize(cKeyLightDirWS.xyz);
	float3 H = normalize(L + V);

	float ndlRaw = dot(N, L);
	float ndl    = saturate(ndlRaw);
	float ndv    = saturate(dot(N, V));
	float ndh    = saturate(dot(N, H));

	// Estimate local surface curvature from screen-space derivatives (SM 3.0 ddx/ddy)
	float dNLen = length(ddx(Ngeom)) + length(ddy(Ngeom));
	float dPLen = max(length(ddx(IN.worldPos)) + length(ddy(IN.worldPos)), 1.0e-4f);
	float curvature = saturate((dNLen / dPLen) * cSkinParams.x);

	float3 sssDiffuse;
	if (cSkinParams.w > 0.5f)
	{
		sssDiffuse = analyticPreIntegratedSss(ndlRaw, curvature);
	}
	else
	{
		float2 lutUV = float2(ndlRaw * 0.5f + 0.5f, curvature);
		sssDiffuse = tex2D(sPreIntSssLut, lutUV).rgb;
	}

	// Diffuse energy conservation: slightly attenuate diffuse under Fresnel grazing reflection
	float f0 = max(cSpecularParams.w, 0.02f);
	float fresnelGrazing = f0 + (1.0f - f0) * pow(max(1.0f - ndv, 1.0e-5f), 5.0f);
	float3 kD = (1.0f - fresnelGrazing) * albedo * lerp(0.55f, 1.0f, cavity);

	float3 directDiffuse = kD * cKeyLightColor.rgb * sssDiffuse;
	float3 ambientTerm   = kD * cAmbientColor.rgb;

	// Dual-lobe skin specular
	float specVal = dualLobeSkinSpecular(ndh, max(ndl, 1.0e-4f), max(ndv, 1.0e-4f), roughness, f0);
	float3 specular = cKeyLightColor.rgb * (specVal * ndl * cKeyLightDirWS.w * cavity);

	// Back-lit subsurface translucency (ears, nose tip, cheeks)
	float thickness = saturate(tex2D(sThicknessMap, IN.uv).r);
	float3 backDir = normalize(L + N * 0.35f);
	float transDot = pow(max(saturate(dot(V, -backDir)), 1.0e-5f), max(cTranslucencyParams.a, 1.0f));
	float3 translucency = albedo * cTranslucencyParams.rgb * cKeyLightColor.rgb * (transDot * (1.0f - thickness) * 0.65f);

	float3 finalColor = directDiffuse + ambientTerm + specular + translucency;
	return float4(finalColor, 1.0f);
}
