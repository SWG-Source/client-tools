// ======================================================================
//
// Direct3d9_PixelShaderProgramData.cpp
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#include "FirstDirect3d9.h"
#include "Direct3d9_PixelShaderProgramData.h"

#ifdef VSPS

#include "Direct3d9.h"
#include "ConfigDirect3d9.h"
#include "Direct3d9_ShaderCache.h"
#include "clientGraphics/ShaderCapability.h"
#include "fileInterface/AbstractFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"

#include <float.h>
#include <stdio.h>
#include <string.h>
#include <vector>
#include <d3dx9.h>
#include <d3dx9shader.h>

// ======================================================================

namespace Direct3d9_PixelShaderProgramDataNamespace
{
	const DWORD cms_ps30VersionToken = 0xFFFF0300u;

	class NextGenIncludeHandler : public ID3DXInclude
	{
	public:
		virtual HRESULT STDMETHODCALLTYPE Open(D3DXINCLUDE_TYPE, LPCSTR pFileName, LPCVOID, LPCVOID * ppData, UINT * pBytes)
		{
			if (!pFileName || !ppData || !pBytes)
				return E_INVALIDARG;

			if (strncmp(pFileName, "../../", 6) == 0)
				pFileName += 6;

			AbstractFile * file = TreeFile::open(pFileName, AbstractFile::PriorityData, true);
			if (!file)
				return STG_E_FILENOTFOUND;

			*pBytes = static_cast<UINT>(file->length());
			*ppData = file->readEntireFileAndClose();
			delete file;
			return S_OK;
		}

		virtual HRESULT STDMETHODCALLTYPE Close(LPCVOID pData)
		{
			delete [] (const_cast<byte *>(reinterpret_cast<byte const *>(pData)));
			return S_OK;
		}
	};

	uint64 hashD3dxDefines(std::vector<D3DXMACRO> const & defines, char const * entryPoint)
	{
		uint64 hash = Direct3d9_ShaderCache::hashString(entryPoint ? entryPoint : "");
		for (size_t i = 0; i < defines.size(); ++i)
		{
			if (!defines[i].Name)
				break;
			hash = Direct3d9_ShaderCache::hashMacro(defines[i].Name, defines[i].Definition, hash);
		}
		return hash;
	}

	void copyErrorMessage(ID3DXBuffer * errorBufferObj, char * outBuffer, unsigned int outBufferSize)
	{
		if (!outBuffer || outBufferSize == 0)
			return;

		if (!errorBufferObj || !errorBufferObj->GetBufferPointer())
		{
			outBuffer[0] = '\0';
			return;
		}

		char const * msg = static_cast<char const *>(errorBufferObj->GetBufferPointer());
		size_t const msgLen = strlen(msg);
		size_t const copyLen = (msgLen < static_cast<size_t>(outBufferSize) - 1) ? msgLen : (static_cast<size_t>(outBufferSize) - 1);
		if (copyLen > 0)
			memcpy(outBuffer, msg, copyLen);
		outBuffer[copyLen] = '\0';
	}

	bool deviceSupportsPixelShaderVersion(DWORD versionMajor, DWORD versionMinor)
	{
		IDirect3DDevice9 * device = Direct3d9::getDevice();
		if (!device)
			return false;

		D3DCAPS9 caps;
		if (FAILED(device->GetDeviceCaps(&caps)))
			return false;

		DWORD const required = ((versionMajor & 0xFFu) << 8) | (versionMinor & 0xFFu);
		return (caps.PixelShaderVersion & 0xFFFFu) >= required;
	}
}
using namespace Direct3d9_PixelShaderProgramDataNamespace;

// ======================================================================

bool Direct3d9_PixelShaderProgramData::supportsShaderModel3()
{
	return deviceSupportsPixelShaderVersion(3, 0);
}

// ----------------------------------------------------------------------

IDirect3DPixelShader9 * Direct3d9_PixelShaderProgramData::compileNextGenPS(
	char const * hlsl,
	char const * entryPoint,
	char const * profile,
	Direct3d9_ShaderCache::Macro const * defines,
	unsigned long compileFlags,
	char * errorBuffer,
	unsigned int errorBufferSize)
{
	if (errorBuffer && errorBufferSize > 0)
		errorBuffer[0] = '\0';

	if (!hlsl || hlsl[0] == '\0')
		return NULL;

	IDirect3DDevice9 * device = Direct3d9::getDevice();
	if (!device)
		return NULL;

	char const * effectiveEntry = (entryPoint && entryPoint[0] != '\0') ? entryPoint : "main";
	char const * effectiveProfile = (profile && profile[0] != '\0') ? profile : "ps_3_0";

	bool const wantsSm3 = (strncmp(effectiveProfile, "ps_3_", 5) == 0);
	if (wantsSm3 && !supportsShaderModel3())
	{
		if (errorBuffer && errorBufferSize > 0)
		{
			_snprintf(errorBuffer, errorBufferSize, "Device does not support %s", effectiveProfile);
			errorBuffer[errorBufferSize - 1] = '\0';
		}
		DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_PixelShaderProgramData::compileNextGenPS: device does not support %s\n", effectiveProfile));
		return NULL;
	}

	std::vector<D3DXMACRO> d3dxDefines;
	if (defines)
	{
		for (size_t i = 0; defines[i].name != NULL; ++i)
		{
			D3DXMACRO m;
			m.Name = defines[i].name;
			m.Definition = defines[i].definition;
			d3dxDefines.push_back(m);
		}
	}
	{
		D3DXMACRO terminator = { NULL, NULL };
		d3dxDefines.push_back(terminator);
	}

	size_t const hlslLen = strlen(hlsl);
	uint64 const definesHash = hashD3dxDefines(d3dxDefines, effectiveEntry);
	Direct3d9_ShaderCache::CacheKey const cacheKey = Direct3d9_ShaderCache::makeKey(
		hlsl,
		hlslLen,
		effectiveProfile,
		definesHash,
		static_cast<uint32>(compileFlags));

	std::vector<uint8> cachedBytecode;
	if (Direct3d9_ShaderCache::load(cacheKey, cachedBytecode))
	{
		IDirect3DPixelShader9 * cachedShader = NULL;
		HRESULT const hr = device->CreatePixelShader(reinterpret_cast<DWORD const *>(&cachedBytecode[0]), &cachedShader);
		if (SUCCEEDED(hr) && cachedShader)
			return cachedShader;
		DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_PixelShaderProgramData::compileNextGenPS: cached shader rejected (0x%08lx), recompiling\n", static_cast<unsigned long>(hr)));
	}

	NextGenIncludeHandler includeHandler;
	ID3DXBuffer * compiledShader = NULL;
	ID3DXBuffer * error = NULL;
	HRESULT const result = D3DXCompileShader(
		hlsl,
		static_cast<UINT>(hlslLen),
		&d3dxDefines[0],
		&includeHandler,
		effectiveEntry,
		effectiveProfile,
		static_cast<DWORD>(compileFlags),
		&compiledShader,
		&error,
		NULL);

	_clearfp();

	if (error)
	{
		copyErrorMessage(error, errorBuffer, errorBufferSize);
		DEBUG_REPORT_LOG_PRINT(true, ("%s", static_cast<char const *>(error->GetBufferPointer())));
		error->Release();
	}

	if (FAILED(result) || !compiledShader)
	{
		if (compiledShader)
			compiledShader->Release();
		return NULL;
	}

	void const * bytecodePtr = compiledShader->GetBufferPointer();
	size_t const bytecodeSize = static_cast<size_t>(compiledShader->GetBufferSize());
	Direct3d9_ShaderCache::store(cacheKey, bytecodePtr, bytecodeSize);

	IDirect3DPixelShader9 * pixelShader = NULL;
	HRESULT const hresult = device->CreatePixelShader(reinterpret_cast<DWORD const *>(bytecodePtr), &pixelShader);
	compiledShader->Release();

	if (FAILED(hresult))
	{
		DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_PixelShaderProgramData::compileNextGenPS: CreatePixelShader failed (0x%08lx)\n", static_cast<unsigned long>(hresult)));
		return NULL;
	}

	return pixelShader;
}

// ======================================================================

namespace
{
	struct SurfaceProgram
	{
		char const * path;
		UINT length;
		uint64 fingerprint;
		char const * variant;
	};

	void logSurface(char const * event, SurfaceProgram const & entry, char const * reason = "")
	{
		FILE * f = fopen("material.log", "a");
		if (f)
		{
			fprintf(f, "%s %s %s %s\n", event, entry.variant, entry.path, reason);
			fclose(f);
		}
	}
}

#include "Direct3d9_TerrainBlend.h"

void direct3d9TraceSurfaceBind(IDirect3DPixelShader9 * shader)
{
	if (!shader)
		return;
	consumeTerrainBind(shader, true);
}

Direct3d9_PixelShaderProgramData::Direct3d9_PixelShaderProgramData(ShaderImplementation::Pass::PixelShader::Program const & pixelShaderProgram)
: ShaderImplementationPassPixelShaderProgramGraphicsData(),
	m_pixelShader(NULL),
	m_shaderVersionToken(0),
	m_isShaderModel3(false)
{
#ifdef _DEBUG
	if (ConfigDirect3d9::getCreateShaders())
#endif
	{
		if (Direct3d9::supportsPixelShaders() && pixelShaderProgram.m_exe)
		{
			DWORD const versionToken = pixelShaderProgram.m_exe[0];
			m_shaderVersionToken = static_cast<uint32>(versionToken);

			bool const hasPixelShaderToken = ((versionToken & 0xFFFF0000u) == 0xFFFF0000u);
			DWORD const tokenMajor = hasPixelShaderToken ? ((versionToken >> 8) & 0xFFu) : static_cast<DWORD>(pixelShaderProgram.getVersionMajor());
			DWORD const tokenMinor = hasPixelShaderToken ? (versionToken & 0xFFu) : static_cast<DWORD>(pixelShaderProgram.getVersionMinor());

			bool const isSm3 = (versionToken == cms_ps30VersionToken) || (tokenMajor >= 3);
			m_isShaderModel3 = isSm3;

			if (isSm3)
			{
				if (!deviceSupportsPixelShaderVersion(tokenMajor, tokenMinor))
				{
					DEBUG_FATAL(true, ("%s requires pixel shader %lu.%lu which is not supported by this device", pixelShaderProgram.getFileName(), static_cast<unsigned long>(tokenMajor), static_cast<unsigned long>(tokenMinor)));
					DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_PixelShaderProgramData: %s requires unsupported ps_%lu_%lu\n", pixelShaderProgram.getFileName(), static_cast<unsigned long>(tokenMajor), static_cast<unsigned long>(tokenMinor)));
					return;
				}
			}
			else
			{
#ifdef _DEBUG
				int const pixelShaderVersionRequested = ShaderCapability(pixelShaderProgram.getVersionMajor(), pixelShaderProgram.getVersionMinor());
				DEBUG_FATAL(pixelShaderVersionRequested > Direct3d9::getShaderCapability(), ("%s is compiled for %d.%d but we only support %d.%d", pixelShaderProgram.getFileName(), GetShaderCapabilityMajor(pixelShaderVersionRequested), GetShaderCapabilityMinor(pixelShaderVersionRequested), GetShaderCapabilityMajor(Direct3d9::getShaderCapability()), GetShaderCapabilityMinor(Direct3d9::getShaderCapability())));
#endif
			}

			HRESULT const hresult = Direct3d9::getDevice()->CreatePixelShader(pixelShaderProgram.m_exe, &m_pixelShader);
			FATAL_DX_HR("CreatePixelShader failed %s", hresult);
			if (SUCCEEDED(hresult) && versionToken == 0xFFFF0200u)
			{
				selectTerrainProgram(pixelShaderProgram.getFileName(), pixelShaderProgram.m_exe, m_pixelShader);
			}
			else if (SUCCEEDED(hresult) && versionToken == 0xFFFF0101u)
			{
				selectCloudHorizon(pixelShaderProgram.getFileName(),pixelShaderProgram.m_exe,m_pixelShader);
			}
		}
	}
}

// ----------------------------------------------------------------------

Direct3d9_PixelShaderProgramData::~Direct3d9_PixelShaderProgramData()
{
	if (m_pixelShader)
	{
		consumeTerrainBind(m_pixelShader, false);
		m_pixelShader->Release();
	}
}

// ======================================================================

#endif
