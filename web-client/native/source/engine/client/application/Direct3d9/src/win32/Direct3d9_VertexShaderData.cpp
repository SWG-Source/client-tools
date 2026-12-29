// ======================================================================
//
// Direct3d9_VertexShaderData.cpp
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#include "FirstDirect3d9.h"
#include "Direct3d9_VertexShaderData.h"

#ifdef VSPS

#include "ConfigDirect3d9.h"
#include "Direct3d9.h"
#include "Direct3d9_PixelShaderConstantRegisters.h"
#include "Direct3d9_ShaderCache.h"
#include "Direct3d9_VertexShaderConstantRegisters.h"
#include "Direct3d9_VertexShaderVertexRegisters.h"
#include "clientGraphics/ShaderCapability.h"
#include "fileInterface/AbstractFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/LessPointerComparator.h"
#include "sharedFoundation/TemporaryCrcString.h"
#include "sharedFoundation/PersistentCrcString.h"

#include "sharedFoundation/ConfigFile.h"
#include <string>
#include <stdio.h>
#include <string.h>
#include <map>
#include <vector>
#include <d3dx9.h>
#include <d3dx9shader.h>

// ======================================================================

// Add terrain height and range to TEXCOORD1.zw and carry the geometric normal
// beside the emissive scalar. Matching legacy PS2 programs read only xy and
// x respectively. Preserve their lighting code, fog and vertex declarations.
namespace
{
	bool extendTerrainVertex(char const * path, char const * source, std::string & text)
	{
		struct KnownVertex { char const * path; uint64 hash; };
		static KnownVertex const known[] =
		{
			{ "vertex_program/terrain_dot3_vs20_blend0.vsh",      0x2afb4e5d322f4508ULL },
			{ "vertex_program/terrain_dot3_vs20_blend0_spec.vsh", 0x76029ee01f151903ULL },
			{ "vertex_program/terrain_dot3_vs20_blend1.vsh",      0xdba3212635b075fcULL },
			{ "vertex_program/terrain_dot3_vs20_blend1_spec.vsh", 0xa256108c4c488e3bULL },
			{ "vertex_program/terrain_dot3_vs20_blend2.vsh",      0xea6a9d1fe1a0fda7ULL },
			{ "vertex_program/terrain_dot3_vs20_blend2_spec.vsh", 0x6360a354a5ac48d0ULL },
			{ "vertex_program/terrain_dot3_vs20_blend3.vsh",      0xbedfa28a934fd99dULL },
			{ "vertex_program/terrain_dot3_vs20_blend3_spec.vsh", 0x493a3d846fcc8a8dULL }
		};
		if (!source || !path)
			return false;
		for (size_t i = 0; i != sizeof(known) / sizeof(known[0]); ++i)
		{
			if (_stricmp(path, known[i].path) != 0)
				continue;
			if (Direct3d9_ShaderCache::fnv1a64(source, strlen(source)) != known[i].hash)
				return false;
			text.assign(source);
			size_t const output = text.find("struct OutputVertex");
			size_t const uv = text.find(": TEXCOORD1;", output);
			size_t const uvType = text.rfind("float2", uv);
			size_t const emissive = text.find("emissive ", output);
			size_t const emitType = text.rfind("float", emissive);
			char const * uvExpression = "= inputVertex.textureCoordinateSet0;";
			char const * emissionExpression = "= intensity(material.emissiveColor);";
			size_t const uvResult = text.find(uvExpression, output);
			size_t const emissionResult = text.find(emissionExpression, output);
			if (!(output < uvType && uvType < uv && uv < emitType && emitType < emissive &&
				emissive < uvResult && uvResult < emissionResult && emissionResult != std::string::npos))
				return false;
			text.replace(emissionResult, strlen(emissionExpression),
				"= float4(intensity(material.emissiveColor), inputVertex.normal.xyz);");
			text.replace(uvResult, strlen(uvExpression),
				"= float4(inputVertex.textureCoordinateSet0, inputVertex.position.y, "
				"4.0 + distance(lightData.dot3[0].cameraPosition_o.xyz, inputVertex.position.xyz));");
			text.replace(emitType, emissive - emitType, "float4 ");
			text.replace(uvType, 6, "float4");
			return true;
		}
		return false;
	}
}

namespace Direct3d9_VertexShaderDataNamespace
{
	struct Include
	{
	public:

		Include(CrcString const &fileName, AbstractFile *file);
		~Include();

	public:

		PersistentCrcString  m_fileName;
		int                  m_length;
		byte *               m_data;

	private:

		Include(Include const &);
		Include & operator =(Include const &);
	};

	class IncludeHandler : public ID3DXInclude
	{
	public:
		virtual HRESULT STDMETHODCALLTYPE Open(D3DXINCLUDE_TYPE IncludeType, LPCSTR pFileName, LPCVOID pParentData, LPCVOID *ppData, UINT *pBytes);
		virtual HRESULT STDMETHODCALLTYPE Close(LPCVOID pData);
	};

	typedef std::vector<D3DXMACRO>  Defines;
	typedef std::map<CrcString const *, Include *, LessPointerComparator> IncludeCache;

	void getToken(char const *& s, char * d);
	void skipRestOfTheLine(char const *& s);
	uint64 hashD3dxDefines(Defines const & defines, char const * entryPoint);
	void copyErrorMessage(ID3DXBuffer * errorBufferObj, char * outBuffer, unsigned int outBufferSize);

	const Tag TAG_DOT3 = TAG(D,O,T,3);

	// these exist to avoid disk access and memory allocations creating shaders
	Defines        ms_defines;
	char           ms_scratchBuffer[2 * 1024];
	IncludeCache * ms_includeCache;
}
using namespace Direct3d9_VertexShaderDataNamespace;

// ======================================================================

#define SCRATCH_STRING(a, b)	strcpy(scratchBuffer, a); DEBUG_FATAL(b != strlen(a), ("wrong string length (was: %d should: %d", b, strlen(a))); scratchBuffer += b
#define SCRATCH_TAG(a)	      ConvertTagToString(a, scratchBuffer); scratchBuffer += 4
#define SCRATCH_INT(a)	      _itoa(a, scratchBuffer, 10); scratchBuffer += strlen(scratchBuffer)
#define SCRATCH_DONE()	      *scratchBuffer = '\0'; scratchBuffer += 1

// ======================================================================

Direct3d9_VertexShaderDataNamespace::Include::Include(CrcString const &fileName, AbstractFile * file)
:
	m_fileName(fileName),
	m_length(file->length()),
	m_data(file->readEntireFileAndClose())
{
}

// ----------------------------------------------------------------------

Direct3d9_VertexShaderDataNamespace::Include::~Include()
{
	delete [] m_data;
}

// ======================================================================

HRESULT Direct3d9_VertexShaderDataNamespace::IncludeHandler::Open(D3DXINCLUDE_TYPE, LPCSTR pFileName, LPCVOID, LPCVOID *ppData, UINT *pBytes)
{
	// hack to support relative path includes when using the command line compiler
	if (strncmp(pFileName, "../../", 6) == 0)
		pFileName += 6;

	if (Direct3d9::engineOwnsWindow())
	{
		TemporaryCrcString findFileName(pFileName, true);
		IncludeCache::iterator i = ms_includeCache->find(&findFileName);
		if (i == ms_includeCache->end())
		{
			AbstractFile *file = TreeFile::open(pFileName, AbstractFile::PriorityData, true);
			if (!file)
			{
				DEBUG_FATAL(true, ("could not open include %s", pFileName));
				return STG_E_FILENOTFOUND;
			}

			Include *include = new Include(findFileName, file);
			delete file;

			i = ms_includeCache->insert(IncludeCache::value_type(&include->m_fileName, include)).first;
		}

		*ppData = reinterpret_cast<void*>(i->second->m_data);
		*pBytes = i->second->m_length;
	}
	else
	{
		AbstractFile *file = TreeFile::open(pFileName, AbstractFile::PriorityData, true);
		if (!file)
		{
			DEBUG_FATAL(true, ("could not open include %s", pFileName));
			return STG_E_FILENOTFOUND;
		}

		*pBytes = file->length();
		*ppData = file->readEntireFileAndClose();
		delete file;
	}

	return S_OK;
}

// ----------------------------------------------------------------------

HRESULT Direct3d9_VertexShaderDataNamespace::IncludeHandler::Close(LPCVOID data)
{
	// this is a hack to unload include files for the viewer so that it can be used for interactive shader editing
	if (!Direct3d9::engineOwnsWindow())
		delete [] (const_cast<byte *>(reinterpret_cast<byte const *>(data)));

	return 0;
}

// ----------------------------------------------------------------------

void Direct3d9_VertexShaderDataNamespace::getToken(const char *& s, char *d)
{
	// handle end of the buffer
	if (s == 0 || *s == '\0')
	{
		*d = '\0';
		return;
	}

	// skip leading whitespace
	while (*s && (*s == ' ' || *s == '\r' || *s == '\n' || *s == '\t'))
		++s;

	// copy characters until a NUL or whitespace
	for ( ; *s && *s != ' ' && *s != '\n' && *s != '\r' && *s != '\t'; ++s, ++d)
		*d = *s;

	// terminate the destination buffer
	*d = '\0';
}

// ----------------------------------------------------------------------

void Direct3d9_VertexShaderDataNamespace::skipRestOfTheLine(const char *& s)
{
	// handle end of the buffer
	if (s == 0 || *s == '\0')
		return;

	// skip characters until a NUL or whitespace
	for ( ; *s && *s != '\n' && *s != '\r' ; )
		if (*s == '\\')
		{
			// handle a quoted newline
			++s;
			if (*s == '\r')
				++s;
			if (*s == '\n')
				++s;
		}
		else
		{
			++s;
		}
}

// ----------------------------------------------------------------------

uint64 Direct3d9_VertexShaderDataNamespace::hashD3dxDefines(Defines const & defines, char const * entryPoint)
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

// ----------------------------------------------------------------------

void Direct3d9_VertexShaderDataNamespace::copyErrorMessage(ID3DXBuffer * errorBufferObj, char * outBuffer, unsigned int outBufferSize)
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

// ======================================================================

void Direct3d9_VertexShaderData::install()
{
	ms_defines.reserve(32);
	ms_includeCache = new IncludeCache;
	Direct3d9_ShaderCache::install();
}

// ----------------------------------------------------------------------

void Direct3d9_VertexShaderData::remove()
{
	Direct3d9_ShaderCache::remove();

	if (ms_includeCache)
	{
		while (!ms_includeCache->empty())
		{
			IncludeCache::iterator i = ms_includeCache->begin();
			Include *include = i->second;
			ms_includeCache->erase(i);
			delete include;
		}
		delete ms_includeCache;
		ms_includeCache = NULL;
	}
}

// ----------------------------------------------------------------------

bool Direct3d9_VertexShaderData::supportsShaderModel3()
{
	IDirect3DDevice9 * device = Direct3d9::getDevice();
	if (!device)
		return false;

	D3DCAPS9 caps;
	if (FAILED(device->GetDeviceCaps(&caps)))
		return false;

	return (caps.VertexShaderVersion & 0xFFFFu) >= 0x0300u;
}

// ----------------------------------------------------------------------

IDirect3DVertexShader9 * Direct3d9_VertexShaderData::compileNextGenVS(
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
	char const * effectiveProfile = (profile && profile[0] != '\0') ? profile : "vs_3_0";

	bool const wantsSm3 = (strncmp(effectiveProfile, "vs_3_", 5) == 0);
	if (wantsSm3 && !supportsShaderModel3())
	{
		if (errorBuffer && errorBufferSize > 0)
		{
			_snprintf(errorBuffer, errorBufferSize, "Device does not support %s", effectiveProfile);
			errorBuffer[errorBufferSize - 1] = '\0';
		}
		DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_VertexShaderData::compileNextGenVS: device does not support %s\n", effectiveProfile));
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
		IDirect3DVertexShader9 * cachedShader = NULL;
		HRESULT const hr = device->CreateVertexShader(reinterpret_cast<DWORD const *>(&cachedBytecode[0]), &cachedShader);
		if (SUCCEEDED(hr) && cachedShader)
			return cachedShader;
		DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_VertexShaderData::compileNextGenVS: cached shader rejected (0x%08lx), recompiling\n", static_cast<unsigned long>(hr)));
	}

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

	IDirect3DVertexShader9 * vertexShader = NULL;
	HRESULT const hresult = device->CreateVertexShader(reinterpret_cast<DWORD const *>(bytecodePtr), &vertexShader);
	compiledShader->Release();

	if (FAILED(hresult))
	{
		DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_VertexShaderData::compileNextGenVS: CreateVertexShader failed (0x%08lx)\n", static_cast<unsigned long>(hresult)));
		return NULL;
	}

	return vertexShader;
}

// ----------------------------------------------------------------------

Direct3d9_VertexShaderData::Direct3d9_VertexShaderData(ShaderImplementation::Pass::VertexShader const & vertexShader)
: ShaderImplementationPassVertexShaderGraphicsData(),
	m_vertexShader(&vertexShader),
	m_hlsl(false),
	m_compileText(NULL),
	m_compileTextLength(0),
	m_textureCoordinateSetTags(NULL),
	m_container(NULL),
	m_nonPatchedVertexShader(NULL),
	m_lastRequestedKey(0xFFFFFFFF),
	m_lastReturnedValue(NULL)
{
	m_hlslTarget[0] = '\0';
	char const * text = m_vertexShader->m_text;

	// here's two samples of the data we're parsing
	/*

	//hlsl vs_1_1
	#define textureCoordinateSetMAIN        textureCoordinateSet0
	#define DECLARE_textureCoordinateSet0   float2 textureCoordinateSet0 : TEXCOORD0 : register(v7);

	//asm vs_1_1
	#define maxTextureCoordinate      2
	#define vTextureCoordinateSetDTLA vTextureCoordinateSet0
	#define vTextureCoordinateSetDTLB vTextureCoordinateSet1
	#define vTextureCoordinateSetMASK vTextureCoordinateSet2

	*/

	bool assembly = false;
	for (bool done = false; !done; )
	{
		// remember where we were before the first bad token
		m_compileText = text;

		char token[128];
		getToken(text, token);

		if (strcmp(token, "//hlsl") == 0)
		{
			m_hlsl = true;
			while (*text == ' ' || *text == '\t')
				++text;
			if (*text && *text != '\r' && *text != '\n')
			{
				char profileToken[16];
				size_t profileLen = 0;
				while (*text && *text != ' ' && *text != '\t' && *text != '\r' && *text != '\n')
				{
					if (profileLen < sizeof(profileToken) - 1)
						profileToken[profileLen++] = *text;
					++text;
				}
				profileToken[profileLen] = '\0';
				if (strcmp(profileToken, "vs_3_0") == 0)
					memcpy(m_hlslTarget, "vs_3_0", 7);
			}
			skipRestOfTheLine(text);
		}
		else if (strcmp(token, "//asm") == 0)
		{
			assembly = true;
			skipRestOfTheLine(text);
		}
		else if (strcmp(token, "#define") == 0)
		{
			getToken(text, token);

			char * tag = 0;
			if (m_hlsl)
			{
				if (strncmp(token, "textureCoordinateSet", 20) == 0)
					tag = token + 20;
			}
			if (assembly)
			{
				if (strncmp(token, "vTextureCoordinateSet", 21) == 0)
					tag = token + 21;
			}

			if (tag)
			{
				if (!m_textureCoordinateSetTags)
					m_textureCoordinateSetTags = new TextureCoordinateSetTags();
				m_textureCoordinateSetTags->push_back(ConvertStringToTag(tag));
			}

			skipRestOfTheLine(text);
		}
		else
		{
			done = true;
		}
	}

	DEBUG_FATAL(!assembly && !m_hlsl, ("Could not determine shader language for %s",  m_vertexShader->getFilename()));
	m_compileTextLength = strlen(m_compileText);
}

// ----------------------------------------------------------------------

Direct3d9_VertexShaderData::~Direct3d9_VertexShaderData()
{
	m_vertexShader = NULL;

	if (m_nonPatchedVertexShader)
	{
		m_nonPatchedVertexShader->Release();
		m_nonPatchedVertexShader = NULL;
	}

	if (m_container)
	{
		while (!m_container->empty())
		{
			m_container->begin()->second->Release();
			m_container->erase(m_container->begin());
		}
		delete m_container;
	}

	delete m_textureCoordinateSetTags;
	m_compileText = 0;
}

// ----------------------------------------------------------------------

IDirect3DVertexShader9 * Direct3d9_VertexShaderData::createVertexShader(uint32 textureCoordinateSetKey) const
{
	ID3DXBuffer *compiledShader = NULL;

	ms_defines.clear();
	char const * target = NULL;
	bool const supportsExplicitVs30 =
		m_hlsl
		&& strcmp(m_hlslTarget, "vs_3_0") == 0
		&& (Direct3d9::getShaderCapability() >= ShaderCapability(3,0)
			|| (Direct3d9::getShaderCapability() >= ShaderCapability(2,0)
				&& supportsShaderModel3()
				&& ConfigDirect3d9::getMaxVertexShaderVersion() >= 0x0300));
	if (supportsExplicitVs30)
		target = "vs_3_0";
	else if (Direct3d9::getShaderCapability() >= ShaderCapability(2,0))
		target = "vs_2_0";
	else
		target = "vs_1_1";

	const int numberOfTextureCoordinateSets = 8;
	if (m_hlsl)
	{
		if (m_textureCoordinateSetTags)
		{
			int textureCoordinateSetDimension[numberOfTextureCoordinateSets] = { 0, 0, 0, 0, 0, 0, 0, 0 };

			char *scratchBuffer = ms_scratchBuffer;
			{
				int const size = m_textureCoordinateSetTags->size();
				for (int i = 0; i < size; ++i)
				{
					int const textureCoordinateSet = (textureCoordinateSetKey >> (i * 3)) & 7;
					int const dimension = ((*m_textureCoordinateSetTags)[i] == TAG_DOT3) ? 4 : 2;
					DEBUG_FATAL(textureCoordinateSetDimension[textureCoordinateSet] != 0 && textureCoordinateSetDimension[textureCoordinateSet] != dimension, ("Competing dimensions (existing %d, new %d) for texture coordinate %d", textureCoordinateSetDimension[textureCoordinateSet], dimension, textureCoordinateSet));
					textureCoordinateSetDimension[textureCoordinateSet] = dimension;

					D3DXMACRO macro;

					// here's an example of what we are defining:
					// #define textureCoordinateSetMAIN textureCoordinateSet0

					macro.Name = scratchBuffer;
					SCRATCH_STRING("textureCoordinateSet", 20);
					SCRATCH_TAG((*m_textureCoordinateSetTags)[i]);
					SCRATCH_DONE();

					macro.Definition = scratchBuffer;
					SCRATCH_STRING("textureCoordinateSet", 20);
					SCRATCH_INT(textureCoordinateSet);
					SCRATCH_DONE();

					ms_defines.push_back(macro);
				}
			}

			{
				// here's an example of what we are defining:
				// #define DECLARE_textureCoordinateSets  float2 textureCoordinateSet0 : TEXCOORD0 : register(v7);

				D3DXMACRO macro;

				macro.Name = scratchBuffer;
				SCRATCH_STRING("DECLARE_textureCoordinateSets", 29);
				SCRATCH_DONE();

				macro.Definition = scratchBuffer;

				for (int i = 0; i < numberOfTextureCoordinateSets; ++i)
					if (textureCoordinateSetDimension[i])
					{

						SCRATCH_STRING("float", 5);
						SCRATCH_INT(textureCoordinateSetDimension[i]);
						SCRATCH_STRING(" textureCoordinateSet", 21);
						SCRATCH_INT(i);
						SCRATCH_STRING(" : TEXCOORD", 11);
						SCRATCH_INT(i);
						SCRATCH_STRING(" : register(v", 13);
 						SCRATCH_INT(VSVR_textureCoordinateSet0 + i);
						SCRATCH_STRING(");", 2);
					}

				SCRATCH_DONE();

				ms_defines.push_back(macro);
			}

			DEBUG_FATAL(ms_scratchBuffer + sizeof(ms_scratchBuffer) < scratchBuffer, ("Scratch buffer overflow"));
		}

		{
			D3DXMACRO empty = { NULL, NULL };
			ms_defines.push_back(empty);
		}

		DWORD compileFlags = 0;
#ifdef _WIN64
#ifdef D3DXSHADER_USE_LEGACY_D3DX9_31_DLL
		// The x64 SDK defaults to the newer HLSL language; stock assets use D3D9 syntax.
		compileFlags = D3DXSHADER_USE_LEGACY_D3DX9_31_DLL;
#endif
#endif

		if (!m_textureCoordinateSetTags && strcmp(target, "vs_2_0") == 0 &&
			ConfigFile::getKeyBool("ClientTerrain", "terrainHexBlend", false) &&
			ConfigFile::getKeyBool("ClientTerrain", "terrainLandscape", false))
		{
			std::string terrainText;
			char const * path = m_vertexShader->m_fileName.getString();
			if (extendTerrainVertex(path, m_vertexShader->m_text, terrainText))
			{
				char errorText[512] = {};
				IDirect3DVertexShader9 * shader = compileNextGenVS(terrainText.c_str(),
					"main", target, NULL, compileFlags, errorText, sizeof(errorText));
				if (ConfigFile::getKeyBool("NextGen/Materials", "materialTrace", false))
				{
					FILE * log = fopen("material.log", "a");
					if (log)
					{
						fprintf(log, "terrain-vs-%s %s %s\n", shader ? "created" : "fallback", path,
							shader ? "" : errorText);
						fclose(log);
					}
				}
				if (shader)
					return shader;
			}
		}

		uint64 const definesHash = hashD3dxDefines(ms_defines, "main");
		Direct3d9_ShaderCache::CacheKey const cacheKey = Direct3d9_ShaderCache::makeKey(
			m_compileText,
			static_cast<size_t>(m_compileTextLength),
			target,
			definesHash,
			static_cast<uint32>(compileFlags));

		std::vector<uint8> cachedBytecode;
		if (Direct3d9_ShaderCache::load(cacheKey, cachedBytecode))
		{
			IDirect3DVertexShader9 * cachedShader = NULL;
			HRESULT const cachedHr = Direct3d9::getDevice()->CreateVertexShader(reinterpret_cast<DWORD const *>(&cachedBytecode[0]), &cachedShader);
			if (SUCCEEDED(cachedHr) && cachedShader)
				return cachedShader;
			DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_VertexShaderData: cached HLSL shader %s rejected (0x%08lx), recompiling\n", m_vertexShader->m_fileName.getString(), static_cast<unsigned long>(cachedHr)));
		}

		IncludeHandler includeHandler;
		ID3DXBuffer *error = NULL;
		HRESULT result = D3DXCompileShader(m_compileText, m_compileTextLength, &(ms_defines.front()), &includeHandler, "main", target, compileFlags, &compiledShader, &error, NULL);

		//-----------------------------------------------------------------------------------
		// DBE - I was getting strange Float Invalid Operation Exceptions (0xC0000090) in the 
		// Debug Build on floating point instructions which I eventually traced back to the FPU 
		// being left in some bad state after a call to D3DXCompileShader (on a certain .vsh).
		// I also found that calling '_clearfp()' cleared up the problem.
		_clearfp();
		//-----------------------------------------------------------------------------------

		FATAL(FAILED(result), ("Could not compile shader %s %d (%s)", m_vertexShader->m_fileName.getString(), HRESULT_CODE(result), error ? error->GetBufferPointer() : "none"));
		if (error)
		{
			DEBUG_REPORT_LOG_PRINT(true, ("%s", error->GetBufferPointer()));
			error->Release();
		}

		Direct3d9_ShaderCache::store(cacheKey, compiledShader->GetBufferPointer(), static_cast<size_t>(compiledShader->GetBufferSize()));
	}
	else
	{
		if (m_textureCoordinateSetTags)
		{
#ifdef _DEBUG
			int textureCoordinateSetDimension[numberOfTextureCoordinateSets] = { 0, 0, 0, 0, 0, 0, 0, 0 };
#endif

			int maxTextureCoordinateSet = -1;

			char *scratchBuffer = ms_scratchBuffer;
			int const size = m_textureCoordinateSetTags->size();
			for (int i = 0; i < size; ++i)
			{
				int const textureCoordinateSet = (textureCoordinateSetKey >> (i * 3)) & 7;

#ifdef _DEBUG
				int const dimension = ((*m_textureCoordinateSetTags)[i] == TAG_DOT3) ? 4 : 2;
				DEBUG_FATAL(textureCoordinateSetDimension[textureCoordinateSet] != 0 && textureCoordinateSetDimension[textureCoordinateSet] != dimension, ("Competing dimensions (existing %d, new %d) for texture coordinate %d", textureCoordinateSetDimension[textureCoordinateSet], dimension, textureCoordinateSet));
				textureCoordinateSetDimension[textureCoordinateSet] = dimension;
#endif

				if (textureCoordinateSet > maxTextureCoordinateSet)
					maxTextureCoordinateSet = textureCoordinateSet;

				D3DXMACRO macro;

				// here's an example of what we are defining:
				// #define vTextureCoordinateSetDTLA vTextureCoordinateSet0

				macro.Name = scratchBuffer;
				SCRATCH_STRING("vTextureCoordinateSet", 21);
				SCRATCH_TAG((*m_textureCoordinateSetTags)[i]);
				SCRATCH_DONE();

				macro.Definition = scratchBuffer;
				SCRATCH_STRING("vTextureCoordinateSet", 21);
				SCRATCH_INT(textureCoordinateSet);
				SCRATCH_DONE();

				ms_defines.push_back(macro);
			}

			{
				// here's an example of what we are defining:
				// #define maxTextureCoordinate 2
				D3DXMACRO macro;

				macro.Name = "maxTextureCoordinate";

				macro.Definition = scratchBuffer;
				SCRATCH_INT(maxTextureCoordinateSet);
				SCRATCH_DONE();

				ms_defines.push_back(macro);
			}

			DEBUG_FATAL(ms_scratchBuffer + sizeof(ms_scratchBuffer) < scratchBuffer, ("Scratch buffer overflow"));
		}

		{
			D3DXMACRO d = { "TARGET", target };
			ms_defines.push_back(d);
		}

		{
			D3DXMACRO empty = { NULL, NULL };
			ms_defines.push_back(empty);
		}

		// Preserve the original transform, fog, lighting and weather scroll.
		// Only extend unused lanes of this exact stock VS2 program. A failed
		// extension continues down the original assembler/cache path.
		if (strcmp(target, "vs_2_0") == 0 &&
			_stricmp(m_vertexShader->m_fileName.getString(), "vertex_program/cloudlayer.vsh") == 0 &&
			ConfigFile::getKeyBool("ClientTerrain", "cloudHorizon", false) && supportsShaderModel3())
		{
			bool const match = strlen(m_vertexShader->m_text) == 2375 &&
				Direct3d9_ShaderCache::fnv1a64(m_vertexShader->m_text, 2375) == 0xc0ab6ebb2cb5486eULL;
			IDirect3DVertexShader9 * cloudShader = NULL;
			if (match)
			{
				std::string source(m_compileText);
				source += "\nmov oT0.zw, vPosition.xyxz\nmov oT1.z, cFog.z\nmov oT1.w, c0_5\n";
				IncludeHandler includeHandler;
				ID3DXBuffer * code = NULL;
				HRESULT const result = D3DXAssembleShader(source.c_str(), static_cast<UINT>(source.size()),
					&ms_defines.front(), &includeHandler, 0, &code, NULL);
				if (SUCCEEDED(result) && code)
				{
					HRESULT const hr = Direct3d9::getDevice()->CreateVertexShader(
						reinterpret_cast<DWORD const *>(code->GetBufferPointer()), &cloudShader);
					if (FAILED(hr))
						cloudShader = NULL;
				}
				if (code)
					code->Release();
			}
			if (ConfigFile::getKeyBool("NextGen/Materials", "materialTrace", false))
			{
				FILE * log = fopen("material.log", "a");
				if (log)
				{
					fprintf(log, "cloud-vs-%s %s\n", cloudShader ? "created" : "fallback",
						match ? "horizon" : "different source");
					fclose(log);
				}
			}
			if (cloudShader)
				return cloudShader;
		}

		char asmProfile[24];
		_snprintf(asmProfile, sizeof(asmProfile), "asm_%s", target);
		asmProfile[sizeof(asmProfile) - 1] = '\0';

		uint64 const definesHash = hashD3dxDefines(ms_defines, "asm");
		Direct3d9_ShaderCache::CacheKey const cacheKey = Direct3d9_ShaderCache::makeKey(
			m_compileText,
			static_cast<size_t>(m_compileTextLength),
			asmProfile,
			definesHash,
			0);

		std::vector<uint8> cachedBytecode;
		if (Direct3d9_ShaderCache::load(cacheKey, cachedBytecode))
		{
			IDirect3DVertexShader9 * cachedShader = NULL;
			HRESULT const cachedHr = Direct3d9::getDevice()->CreateVertexShader(reinterpret_cast<DWORD const *>(&cachedBytecode[0]), &cachedShader);
			if (SUCCEEDED(cachedHr) && cachedShader)
				return cachedShader;
			DEBUG_REPORT_LOG_PRINT(true, ("Direct3d9_VertexShaderData: cached ASM shader %s rejected (0x%08lx), reassembling\n", m_vertexShader->m_fileName.getString(), static_cast<unsigned long>(cachedHr)));
		}

		IncludeHandler includeHandler;
		HRESULT result = D3DXAssembleShader(m_compileText, m_compileTextLength, &(ms_defines.front()), &includeHandler, 0, &compiledShader, NULL);
		FATAL(FAILED(result), ("Could not compile shader %s %d", m_vertexShader->m_fileName.getString(), HRESULT_CODE(result)));

		Direct3d9_ShaderCache::store(cacheKey, compiledShader->GetBufferPointer(), static_cast<size_t>(compiledShader->GetBufferSize()));
	}

	// create the vertex shader	from the binary token stream
	IDirect3DVertexShader9 *vertexShader = NULL;
	HRESULT const hresult = Direct3d9::getDevice()->CreateVertexShader(reinterpret_cast<DWORD const *>(compiledShader->GetBufferPointer()), &vertexShader);
	FATAL_DX_HR("CreateVertexShader failed %s", hresult);
	NOT_NULL(vertexShader);
	compiledShader->Release();

	return vertexShader;
}

// ----------------------------------------------------------------------

IDirect3DVertexShader9 * Direct3d9_VertexShaderData::getVertexShader(uint32 textureCoordinateSetKey) const
{
	if(m_lastRequestedKey == textureCoordinateSetKey)
		return m_lastReturnedValue;
#ifdef _DEBUG
	if (!ConfigDirect3d9::getCreateShaders())
		return 0;
#endif

	// non-patched vertex shaders can always return the same value
	if (!m_textureCoordinateSetTags)
	{
		if (!m_nonPatchedVertexShader)
			m_nonPatchedVertexShader = createVertexShader(0);

		return m_nonPatchedVertexShader;
	}

	if (!m_container)
		m_container = new Container();

	// see if we have a vertex shader already created for this set of texture coordinate sets
	Container::const_iterator i = m_container->find(textureCoordinateSetKey);
	if (i == m_container->end())
	{
		// create it and put it into the map
		i = m_container->insert(Container::value_type(textureCoordinateSetKey, createVertexShader(textureCoordinateSetKey))).first;
	}

	m_lastRequestedKey = textureCoordinateSetKey;
	m_lastReturnedValue = i->second;
	return i->second;
}

// ======================================================================

#endif
