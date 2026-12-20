// Compare both Win32 assemblers without a GPU or game data.
#include <d3dx9.h>
#include "VertexAssembler.h"
#include <stdio.h>
#include <stdlib.h>

#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "Assembly check failed at line %d: %s\n", __LINE__, #expr); exit(1); } } while (0)

class Includes : public ID3DInclude, public ID3DXInclude
{
public:
	int opens = 0;
	int closes = 0;

	HRESULT STDMETHODCALLTYPE Open(D3DXINCLUDE_TYPE, LPCSTR name, LPCVOID, LPCVOID *data, UINT *bytes)
	{
		static char const body[] = "mov oPos, v0\nmov oT0.xy, UV.xy\n";
		if (strcmp(name, "body.inc"))
			return STG_E_FILENOTFOUND;
		++opens;
		*data = body;
		*bytes = sizeof(body) - 1;
		return S_OK;
	}

	HRESULT STDMETHODCALLTYPE Open(D3D_INCLUDE_TYPE, LPCSTR name, LPCVOID parent, LPCVOID *data, UINT *bytes)
	{
		return Open(D3DXINC_LOCAL, name, parent, data, bytes);
	}

	HRESULT STDMETHODCALLTYPE Close(LPCVOID)
	{
		++closes;
		return S_OK;
	}
};

int main()
{
	VertexAssembler assembler;
	CHECK(!assembler.available());
	assembler.install();
	CHECK(assembler.available());
	Includes includes;
	char const source[] = "TARGET\ndcl_position0 v0\ndcl_texcoord0 UV\n#include \"body.inc\"\n";
	char const *targets[] = {"vs_1_1", "vs_2_0"};
	char const *registers[] = {"v7", "v9", "v14"};
	for (char const *target : targets)
		for (char const *reg : registers)
		{
			D3DXMACRO legacy[] = {{"TARGET", target}, {"UV", reg}, {NULL, NULL}};
			D3D_SHADER_MACRO macros[] = {{"TARGET", target}, {"UV", reg}, {NULL, NULL}};
			ID3DXBuffer *reference = NULL;
			ID3DBlob *code = NULL;
			CHECK(SUCCEEDED(D3DXAssembleShader(source, sizeof(source) - 1, legacy, &includes, 0, &reference, NULL)));
			CHECK(SUCCEEDED(assembler.assemble(source, sizeof(source) - 1, macros, &includes, &code, NULL)));
			CHECK(reference->GetBufferSize() == code->GetBufferSize());
			CHECK(!memcmp(reference->GetBufferPointer(), code->GetBufferPointer(), code->GetBufferSize()));
			reference->Release();
			code->Release();
		}
	CHECK(includes.opens == 12 && includes.closes == includes.opens);

	ID3DBlob *code = NULL;
	ID3DBlob *errors = NULL;
	char const bad[] = "vs_2_0\n#include \"missing.inc\"\n";
	CHECK(FAILED(assembler.assemble(bad, sizeof(bad) - 1, NULL, &includes, &code, &errors)));
	CHECK(!code && errors && errors->GetBufferSize());
	errors->Release();
	std::string declaration = "float2 uv : TEXCOORD7 : register(v14);";
	VertexAssembler::stripInputSlots(declaration);
	CHECK(declaration == "float2 uv : TEXCOORD7 ;");
	std::string constant = "float4 offset : register(c9);";
	VertexAssembler::stripInputSlots(constant);
	CHECK(constant == "float4 offset : register(c9);");
	char const hlsl[] =
		"float4 point : register(c9);"
		"struct Input { float4 pos : POSITION0 : register (v0); DECLARE_textureCoordinateSets };"
		"float4 main(Input i) : POSITION { return i.pos + point * i.uv.x; }";
	D3D_SHADER_MACRO macros[] = {{"point", "swgPoint"},
		{"DECLARE_textureCoordinateSets", declaration.c_str()}, {NULL, NULL}};
	CHECK(SUCCEEDED(assembler.compile20(hlsl, sizeof(hlsl)-1, macros, NULL, &code, NULL)));
	CHECK(code && *static_cast<DWORD const *>(code->GetBufferPointer()) == D3DVS_VERSION(2,0));
	code->Release();
	code = NULL;
	assembler.remove();
	CHECK(assembler.compile20(hlsl, sizeof(hlsl)-1, macros, NULL, &code, NULL) == E_NOTIMPL);
	CHECK(!assembler.available());
	CHECK(assembler.assemble(source, sizeof(source) - 1, NULL, &includes, &code, NULL) == E_NOTIMPL);
	puts("Win32 vertex assembly, HLSL, remapping, includes and error checks passed");
}
