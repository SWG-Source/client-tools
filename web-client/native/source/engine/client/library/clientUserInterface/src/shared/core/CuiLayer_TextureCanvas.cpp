//======================================================================
//
// CuiLayer_TextureCanvas.cpp
// copyright (c) 2002 Sony Online Entertainment
//
//======================================================================

#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/CuiLayer_TextureCanvas.h"

#include "clientGraphics/Graphics.h"
#include "clientGraphics/Shader.h"
#include "clientGraphics/ShaderTemplate.h"
#include "clientGraphics/ShaderTemplateList.h"
#include "clientGraphics/StaticShader.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#include "clientUserInterface/CuiLayerRenderer.h"
#include "clientUserInterface/CuiManager.h"
#include "CuiFontSheet.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"
#include <cstdio>
#include <vector>

//======================================================================

namespace
{	
	bool                   s_debugReportCanvases     = false;
	bool                   s_debugReportCanvasesInit = false;

	const char * const UICANVAS_SHT            = "shader/uicanvas_filtered.sht";

	inline unsigned int readUint32 (unsigned char const * const p)
	{
		return static_cast<unsigned int>(p [0]) | (static_cast<unsigned int>(p [1]) << 8) | (static_cast<unsigned int>(p [2]) << 16) | (static_cast<unsigned int>(p [3]) << 24);
	}

	// [ClientUserInterface] sharpLetters: on an enlarged interface, letters come from a larger sheet made from the player's
	// own one. The logical size stays, so every letter keeps its place and width. 0 means: use the old sheet.
	const Texture * fetchSharpLetters (const std::string & textureName, UISize & logicalSize)
	{
		if (textureName.compare (0, 13, "texture/font/") != 0)
			return 0;

		int const factor = CuiFontSheet::getFactor (CuiManager::getUiScalingFactor ());
		if (factor < 2 || !ConfigFile::getKeyBool ("ClientUserInterface", "sharpLetters", false))
			return 0;

		AbstractFile * const file = TreeFile::open (textureName.c_str (), AbstractFile::PriorityData, true);
		if (!file)
			return 0;

		int const headerSize = 128;
		int const length = file->length ();
		unsigned char * const data = file->readEntireFileAndClose ();
		delete file;
		if (!data)
			return 0;

		const Texture * texture = 0;
		if (length > headerSize && data [0] == 'D' && data [1] == 'D' && data [2] == 'S' && data [3] == ' ')
		{
			int const height = static_cast<int>(readUint32 (data + 12));
			int const width  = static_cast<int>(readUint32 (data + 16));
			bool const plain = readUint32 (data + 84) == 0 && readUint32 (data + 88) == 32 &&
				readUint32 (data + 92) == 0x00ff0000 && readUint32 (data + 100) == 0x000000ff && readUint32 (data + 104) == 0xff000000;

			if (plain && width > 1 && width <= 256 && height > 1 && height <= 256 && length >= headerSize + width * height * 4)
			{
				std::vector<unsigned char> pixels;
				if (CuiFontSheet::enlarge (data + headerSize, width, height, factor, pixels))
				{
					TextureFormat const format = TF_ARGB_8888;
					texture = TextureList::fetch (&pixels [0], format, width * factor, height * factor, &format, 1);
					logicalSize.x = width;
					logicalSize.y = height;
				}
			}
		}

		delete [] data;
		return texture;
	}

	inline const StaticShader * loadUIShader (const std::string & shaderName, const std::string & textureName, UISize & size)
	{
		std::string fname;
		
		const StaticShader * shader = 0;
		const Texture * texture = 0;	
		UISize sharpSize;
		
		const ShaderTemplate * const shaderTemplate = ShaderTemplateList::fetch (shaderName.empty () ? UICANVAS_SHT : shaderName.c_str ());
		
		if (shaderTemplate)
		{
			StaticShader * const modShader = safe_cast<StaticShader *>(NON_NULL (shaderTemplate->fetchModifiableShader ()));
			
			if (!textureName.empty ())
			{
				texture = fetchSharpLetters (textureName, sharpSize);
				if (!texture)
					texture = TextureList::fetch (textureName.c_str ());
				
				if (texture)
				{
					modShader->setTexture(TAG(M,A,I,N), *texture); //lint !e1774
					shader = modShader;
				}
				else
					WARNING (true, ("No such UI texture: '%s'", textureName.c_str ()));
			}
			else
			{
				shader = modShader;
				modShader->getTexture(TAG (M,A,I,N), texture);
				if (texture)
					texture->fetch ();
			}

			shaderTemplate->release ();
		}
		else
			WARNING (true, ("No such UI shader template: '%s'", shaderName.c_str ()));

		if (texture)
		{
			//-- extract size
			size.x = texture->getWidth ();
			size.y = texture->getHeight ();			
			if (sharpSize.x > 0)
				size = sharpSize;
			texture->release();
		}
		else
		{
			WARNING (true, ("UI shader with no texture: %s:%s", textureName.c_str (), shaderName.c_str ()));
		}

		return shader;
	}
}

//----------------------------------------------------------------------

float CuiLayer::TextureCanvas::ms_currentTime  = 0.0f;
int   CuiLayer::TextureCanvas::ms_currentFrame = 0;

//-----------------------------------------------------------------
// TextureCanvas
//-----------------------------------------------------------------

CuiLayer::TextureCanvas::TextureCanvas (const std::string & shaderName, const std::string & textureName) :
UICanvas       (UISize ()),
m_shaderName   (shaderName),
m_textureName  (textureName),
m_shader       (0),
m_initialized  (false),
m_lastTimeUsed (0.0f),
m_lastFrameUsed (0)
{
	if (!s_debugReportCanvasesInit)
	{
		s_debugReportCanvasesInit = true;
		DebugFlags::registerFlag(s_debugReportCanvases, "ClientUserInterface", "canvases");
	}

	if (!m_shaderName.empty ())
		m_shaderName = "shader/" + m_shaderName + ".sht";

	if (!m_textureName.empty ())
		m_textureName = "texture/" + m_textureName + ".dds";
}

//-------------------------------------------------------------------

CuiLayer::TextureCanvas::~TextureCanvas ()
{
	if (m_shader)
	{
		CuiLayerRenderer::flushRenderQueueIfCurShader (*m_shader);
		m_shader->release();
		m_shader = 0;
	}
}

//-------------------------------------------------------------------

/**
* initShader will simply re-initialize the shader if called more than once.
* It will properly release the old shader.
*/
void CuiLayer::TextureCanvas::initShader () const
{
	if (m_shader)
	{
		CuiLayerRenderer::flushRenderQueueIfCurShader (*m_shader);
		m_shader->release();
		m_shader = 0;
	}

	UISize s;
	m_shader = loadUIShader (m_shaderName, m_textureName, s);

	if (m_shader)
		const_cast<TextureCanvas *>(this)->SetSize (s);

	m_initialized = true;
	REPORT_LOG_PRINT (s_debugReportCanvases, (":: Cui initialized shader %s:%s\n", m_shaderName.c_str (), m_textureName.c_str ()));
}

//-----------------------------------------------------------------

/**
* releases the shader, sets the initialized flag to false
*/
void CuiLayer::TextureCanvas::unloadShader ()
{
	if (m_shader)
	{
		CuiLayerRenderer::flushRenderQueueIfCurShader (*m_shader);
		m_shader->release();
		m_shader = 0;
	}

	m_initialized = false;
	REPORT_LOG_PRINT (s_debugReportCanvases, (":: Cui unloaded shader %s:%s\n", m_shaderName.c_str (), m_textureName.c_str ()));
}

//-----------------------------------------------------------------

void CuiLayer::TextureCanvas::setCurrentTime (float time, int frame)
{
	ms_currentTime  = time;
	ms_currentFrame = frame;
}

//-----------------------------------------------------------------

void CuiLayer::TextureCanvas::Reload(UINarrowString const & newTextureName)
{
	if(m_textureName != newTextureName)
	{
		m_textureName = newTextureName;
		initShader();

	}
}
//======================================================================
