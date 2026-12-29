// ======================================================================
//
// compile_shaders_d3dx.c
//
// Standalone Win32/MinGW verifier that loads d3dx9_43.dll and compiles
// AnimationNextGen HLSL shaders via D3DXCompileShaderFromFileA under ps_3_0,
// verifying 0 errors and 0 warnings.
//
// ======================================================================

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef HRESULT (WINAPI *PFN_D3DXCompileShaderFromFileA)(
	LPCSTR pSrcFile,
	const void * pDefines,
	void * pInclude,
	LPCSTR pFunctionName,
	LPCSTR pProfile,
	DWORD Flags,
	void ** ppShader,
	void ** ppErrorMsgs,
	void ** ppConstantTable);

typedef struct ID3DXBufferVtbl
{
	HRESULT (STDMETHODCALLTYPE * QueryInterface)(void * This, const void * riid, void ** ppvObject);
	ULONG   (STDMETHODCALLTYPE * AddRef)(void * This);
	ULONG   (STDMETHODCALLTYPE * Release)(void * This);
	LPVOID  (STDMETHODCALLTYPE * GetBufferPointer)(void * This);
	DWORD   (STDMETHODCALLTYPE * GetBufferSize)(void * This);
} ID3DXBufferVtbl;

typedef struct ID3DXBufferSimple
{
	const ID3DXBufferVtbl * lpVtbl;
} ID3DXBufferSimple;

static void releaseBuf(void * p)
{
	if (p)
	{
		ID3DXBufferSimple * b = (ID3DXBufferSimple *)p;
		b->lpVtbl->Release(p);
	}
}

int main(int argc, char ** argv)
{
	const char * dllPath = "d3dx9_43.dll";
	int failures = 0;
	int warningsTotal = 0;
	int i;
	HMODULE mod;
	PFN_D3DXCompileShaderFromFileA compileFn;

	if (argc < 2)
	{
		printf("Usage: %s [--dll <path>] <shader.hlsl> [...]\n", argv[0]);
		return 2;
	}

	i = 1;
	if (argc >= 4 && strcmp(argv[1], "--dll") == 0)
	{
		dllPath = argv[2];
		i = 3;
	}

	mod = LoadLibraryA(dllPath);
	if (!mod)
	{
		printf("ERROR: LoadLibraryA(%s) failed (err=%lu)\n", dllPath, (unsigned long)GetLastError());
		return 2;
	}

	{
		FARPROC rawProc = GetProcAddress(mod, "D3DXCompileShaderFromFileA");
		memcpy(&compileFn, &rawProc, sizeof(compileFn));
	}
	if (!compileFn)
	{
		printf("ERROR: GetProcAddress(D3DXCompileShaderFromFileA) failed\n");
		FreeLibrary(mod);
		return 2;
	}

	for (; i < argc; ++i)
	{
		const char * file = argv[i];
		void * shader = NULL;
		void * errors = NULL;
		void * ctab = NULL;
		HRESULT hr = compileFn(file, NULL, NULL, "main", "ps_3_0", 0, &shader, &errors, &ctab);
		const char * msg = NULL;
		DWORD msgLen = 0;
		DWORD bytecodeLen = 0;

		if (errors)
		{
			ID3DXBufferSimple * eb = (ID3DXBufferSimple *)errors;
			msg = (const char *)eb->lpVtbl->GetBufferPointer(errors);
			msgLen = eb->lpVtbl->GetBufferSize(errors);
		}
		if (shader)
		{
			ID3DXBufferSimple * sb = (ID3DXBufferSimple *)shader;
			bytecodeLen = sb->lpVtbl->GetBufferSize(shader);
		}

		if (FAILED(hr) || !shader)
		{
			++failures;
			printf("FAIL %s hr=0x%08lx msg=%.*s\n", file, (unsigned long)hr, (int)msgLen, msg ? msg : "");
		}
		else if (msg && msgLen > 0)
		{
			++warningsTotal;
			printf("WARN %s bytes=%lu msg=%.*s\n", file, (unsigned long)bytecodeLen, (int)msgLen, msg);
		}
		else
		{
			printf("PASS %s bytes=%lu errors=0 warnings=0\n", file, (unsigned long)bytecodeLen);
		}

		releaseBuf(ctab);
		releaseBuf(errors);
		releaseBuf(shader);
	}

	FreeLibrary(mod);
	printf("TOTAL failures=%d warnings=%d\n", failures, warningsTotal);
	return (failures == 0 && warningsTotal == 0) ? 0 : 1;
}
