#pragma once

#include <d3dcompiler.h>
#include <string>

// D3DAssemble is exported by the system compiler but has no Windows SDK
// import-library entry. Resolve it only from the Windows system directory.
class VertexAssembler
{
public:
	VertexAssembler() : m_module(NULL), m_assemble(NULL), m_compile(NULL) {}

	void install()
	{
		if (m_module)
			return;
		m_module = LoadLibraryExW(L"d3dcompiler_47.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
		if (m_module)
		{
			FARPROC entry = GetProcAddress(m_module, "D3DAssemble");
			static_assert(sizeof(entry) == sizeof(m_assemble), "Unexpected function pointer size");
			memcpy(&m_assemble, &entry, sizeof(entry));
			entry = GetProcAddress(m_module, "D3DCompile");
			memcpy(&m_compile, &entry, sizeof(entry));
		}
	}

	void remove()
	{
		m_assemble = NULL;
		m_compile = NULL;
		if (m_module)
			FreeLibrary(m_module);
		m_module = NULL;
	}

	bool available() const { return m_assemble != NULL; }

	HRESULT assemble(char const *source, size_t length, D3D_SHADER_MACRO const *defines,
		ID3DInclude *includes, ID3DBlob **code, ID3DBlob **errors) const
	{
		if (!m_assemble)
			return E_NOTIMPL;
		return m_assemble(source, length, NULL, defines, includes, 0, code, errors);
	}

	// D3D9 matches vertex declarations by semantic. The modern compiler assigns
	// its own input slots, but must retain all explicit constant bindings.
	static void stripInputSlots(std::string &text)
	{
		for (size_t i = 0; (i = text.find(':', i)) != std::string::npos; ++i)
		{
			size_t j = text.find_first_not_of(" \t", i+1);
			if (j == std::string::npos || text.compare(j, 8, "register"))
				continue;
			j = text.find_first_not_of(" \t", j+8);
			if (j == std::string::npos || text.compare(j, 2, "(v"))
				continue;
			size_t const end = text.find_first_not_of("0123456789", j+2);
			if (end != std::string::npos && end > j+2 && text[end] == ')')
				text.erase(i, end-i+1);
		}
	}

	// vs_1_1 has only 128 slots. Batch four scalar clamps and multiplies
	// into vector operations while reusing the asset's attenuation calculation.
	static void batchPointLights(std::string &text)
	{
		std::string const signature = "float4 calculateDiffusePointLight(";
		std::string const tail = "return max(dot(normal_w, lightDirection), 0.0) * distanceAttenuation * light.diffuseColor;";
		size_t const start = text.find(signature);
		if (start == std::string::npos || text.find("swgPointFactors") != std::string::npos)
			return;
		size_t const finish = text.find(tail, start);
		if (finish == std::string::npos || text.find('}', start) < finish)
			return;

		std::string helper = "float2 swgPointFactors(" + text.substr(start+signature.size(), finish-start-signature.size());
		helper += "return float2(dot(normal_w,lightDirection),distanceAttenuation);}\n";
		helper += "float4 swgPointWeights(float3 pos,float3 n){float4 d,a;float2 f;\n";
		for (int i = 0; i < 4; ++i)
		{
			std::string const index(1, char('0'+i));
			helper += "f=swgPointFactors(lightData.point["+index+"],pos,n);d["+index+"]=f.x;a["+index+"]=f.y;\n";
		}
		helper += "return max(d,0)*a;}\n";

		bool changed = false;
		char const *outputs[] = {"result", "output.diffuse"};
		for (char const *output : outputs)
		{
			std::string const add = std::string(output) + " += ";
			std::string before, after = "float4 swgWeights = swgPointWeights(vertexPosition_w, normal_w);\n";
			for (int i = 0; i < 4; ++i)
			{
				std::string const index(1, char('0'+i));
				std::string const light = "lightData.point[" + index + "]";
				if (i)
					before += text.find("\r\n") == std::string::npos ? "\n\t" : "\r\n\t";
				before += add + "calculateDiffusePointLight(" + light + ", vertexPosition_w, normal_w);";
				after += add + "swgWeights[" + index + "] * " + light + ".diffuseColor;\n";
			}
			for (size_t pos = text.find(before, finish); pos != std::string::npos; pos = text.find(before, pos+after.size()))
			{
				text.replace(pos, before.size(), after);
				changed = true;
			}
		}
		if (changed)
			text.insert(start, helper);
	}

	HRESULT compile(char const *target, char const *source, size_t length, D3D_SHADER_MACRO const *defines,
		ID3DInclude *includes, ID3DBlob **code, ID3DBlob **errors) const
	{
		if (!m_compile)
			return E_NOTIMPL;
		std::string text(source, length);
		stripInputSlots(text);
		return m_compile(text.data(), text.size(), NULL, defines, includes, "main", target,
			D3DCOMPILE_ENABLE_BACKWARDS_COMPATIBILITY | (!strcmp(target, "vs_1_1") ? D3DCOMPILE_OPTIMIZATION_LEVEL3 : 0), 0, code, errors);
	}

private:
	typedef HRESULT (WINAPI *Assemble)(LPCVOID, SIZE_T, LPCSTR, D3D_SHADER_MACRO const *,
		ID3DInclude *, UINT, ID3DBlob **, ID3DBlob **);
	HMODULE m_module;
	Assemble m_assemble;
	decltype(&D3DCompile) m_compile;
	VertexAssembler(VertexAssembler const &);
	VertexAssembler &operator=(VertexAssembler const &);
};
