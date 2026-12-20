#pragma once

#include <d3dcompiler.h>

// D3DAssemble is exported by the system compiler but has no Windows SDK
// import-library entry. Keep the existing assembler available if it is absent.
class VertexAssembler
{
public:
	VertexAssembler() : m_module(NULL), m_assemble(NULL) {}

	void install()
	{
		if (m_module)
			return;
		m_module = LoadLibraryExW(L"d3dcompiler_47.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
		if (m_module)
		{
			FARPROC const entry = GetProcAddress(m_module, "D3DAssemble");
			static_assert(sizeof(entry) == sizeof(m_assemble), "Unexpected function pointer size");
			memcpy(&m_assemble, &entry, sizeof(entry));
		}
	}

	void remove()
	{
		m_assemble = NULL;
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

private:
	typedef HRESULT (WINAPI *Assemble)(LPCVOID, SIZE_T, LPCSTR, D3D_SHADER_MACRO const *,
		ID3DInclude *, UINT, ID3DBlob **, ID3DBlob **);
	HMODULE m_module;
	Assemble m_assemble;
	VertexAssembler(VertexAssembler const &);
	VertexAssembler &operator=(VertexAssembler const &);
};
