// ======================================================================
//
// Direct3d9_PixelShaderProgramData.h
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#ifndef INCLUDED_Direct3d9_PixelShaderProgramData_H
#define INCLUDED_Direct3d9_PixelShaderProgramData_H

#ifdef VSPS

// ======================================================================

struct IDirect3DPixelShader9;

#include "Direct3d9_ShaderCache.h"
#include "clientGraphics/ShaderImplementation.h"

// ======================================================================

class Direct3d9_PixelShaderProgramData : public ShaderImplementationPassPixelShaderProgramGraphicsData
{
public:

	static bool supportsShaderModel3();
	static IDirect3DPixelShader9 * compileNextGenPS(
		char const * hlsl,
		char const * entryPoint = "main",
		char const * profile = "ps_3_0",
		Direct3d9_ShaderCache::Macro const * defines = NULL,
		unsigned long compileFlags = 0,
		char * errorBuffer = NULL,
		unsigned int errorBufferSize = 0
	);

public:

	Direct3d9_PixelShaderProgramData(ShaderImplementation::Pass::PixelShader::Program const & pixelShaderProgram);
	virtual ~Direct3d9_PixelShaderProgramData();

	IDirect3DPixelShader9 * getPixelShader() const;
	bool                    isShaderModel3() const;
	uint32                  getShaderVersionToken() const;

private:

	IDirect3DPixelShader9 * m_pixelShader;
	uint32                  m_shaderVersionToken;
	bool                    m_isShaderModel3;
};

// ======================================================================

inline IDirect3DPixelShader9 * Direct3d9_PixelShaderProgramData::getPixelShader() const
{
	return m_pixelShader;
}

// ----------------------------------------------------------------------

inline bool Direct3d9_PixelShaderProgramData::isShaderModel3() const
{
	return m_isShaderModel3;
}

// ----------------------------------------------------------------------

inline uint32 Direct3d9_PixelShaderProgramData::getShaderVersionToken() const
{
	return m_shaderVersionToken;
}

// ======================================================================

#endif
#endif
