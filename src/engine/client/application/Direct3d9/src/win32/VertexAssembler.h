#pragma once

#include <d3dcompiler.h>
#include <string>

// D3DAssemble is exported by the system compiler but has no Windows SDK
// import-library entry. Keep the existing assembler available if it is absent.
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

	HRESULT compile20(char const *source, size_t length, D3D_SHADER_MACRO const *defines,
		ID3DInclude *includes, ID3DBlob **code, ID3DBlob **errors) const
	{
		if (!m_compile)
			return E_NOTIMPL;
		std::string text(source, length);
		stripInputSlots(text);
		return m_compile(text.data(), text.size(), NULL, defines, includes, "main", "vs_2_0",
			D3DCOMPILE_ENABLE_BACKWARDS_COMPATIBILITY, 0, code, errors);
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
