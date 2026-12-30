//===================================================================
//
// ClientProceduralTerrainAppearanceTemplate.cpp
// asommers
//
// copyright 2000, verant interactive
//
//===================================================================

#include "clientTerrain/FirstClientTerrain.h"
#include "clientTerrain/ClientProceduralTerrainAppearanceTemplate.h"

#include "clientGraphics/ShaderTemplate.h"
#include "clientGraphics/ShaderTemplateList.h"
#include "clientTerrain/ConfigClientTerrain.h"
#include "clientTerrain/ClientProceduralTerrainAppearance.h"
#include "sharedFile/Iff.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedObject/AppearancePreload.h"
#include "sharedObject/AppearanceTemplateList.h"
#include "sharedTerrain/ConfigSharedTerrain.h"
#include "sharedUtility/FileName.h"

#include <vector>

//===================================================================
// a material of the ground or of its plants
//===================================================================

namespace ClientProceduralTerrainAppearanceTemplateNamespace
{
	class ShaderPreload : public TerrainPreload
	{
	public:

		explicit ShaderPreload (const char* const fileName) :
			m_template (0)
		{
			m_template = ShaderTemplateList::fetch (fileName);
		}

		virtual ~ShaderPreload ()
		{
			m_template->release ();
		}

	private:

		const ShaderTemplate* m_template;
	};
}

using namespace ClientProceduralTerrainAppearanceTemplateNamespace;

//===================================================================
// ClientProceduralTerrainAppearanceTemplate::PreloadManager
//===================================================================

class ClientProceduralTerrainAppearanceTemplate::PreloadManager
{
public:

	explicit PreloadManager (const ClientProceduralTerrainAppearanceTemplate* clientProceduralTerrainAppearanceTemplate);
	~PreloadManager ();

private:
	
	PreloadManager ();
	PreloadManager (const PreloadManager&);
	PreloadManager& operator= (const PreloadManager&);

private:

	std::vector<TerrainPreload*> m_preloads;
};

//-------------------------------------------------------------------

ClientProceduralTerrainAppearanceTemplate::PreloadManager::PreloadManager (const ClientProceduralTerrainAppearanceTemplate* const clientProceduralTerrainAppearanceTemplate) :
	m_preloads ()
{
	const TerrainGenerator* const generator = clientProceduralTerrainAppearanceTemplate->getTerrainGenerator ();

	//-- handle terrain shaders
	{
		const ShaderGroup& shaderGroup = generator->getShaderGroup ();

		int i;
		for (i = 0; i < shaderGroup.getNumberOfFamilies (); ++i)
		{
			int j;
			for (j = 0; j < shaderGroup.getNumberOfChildren (i); ++j)
			{
				const ShaderGroup::FamilyChildData fcd = shaderGroup.getChild (i, j);
				m_preloads.push_back (new ShaderPreload (FileName (FileName::P_shader, fcd.shaderTemplateName)));
			}
		}
	}

	//-- handle appearances
	{
		const FloraGroup& floraGroup = generator->getFloraGroup ();

		int i;
		for (i = 0; i < floraGroup.getNumberOfFamilies (); ++i)
		{
			int j;
			for (j = 0; j < floraGroup.getNumberOfChildren (i); ++j)
			{
				const FloraGroup::FamilyChildData fcd = floraGroup.getChild (i, j);
				m_preloads.push_back (new AppearancePreload (FileName (FileName::P_appearance, fcd.appearanceTemplateName)));
			}
		}
	}

	//-- handle flora shaders
	{
		const RadialGroup& radialGroup = generator->getRadialGroup ();

		int i;
		for (i = 0; i < radialGroup.getNumberOfFamilies (); ++i)
		{
			int j;
			for (j = 0; j < radialGroup.getNumberOfChildren (i); ++j)
			{
				const RadialGroup::FamilyChildData fcd = radialGroup.getChild (i, j);
				m_preloads.push_back (new ShaderPreload (FileName (FileName::P_shader, fcd.shaderTemplateName)));
			}
		}
	}
}

//-------------------------------------------------------------------

ClientProceduralTerrainAppearanceTemplate::PreloadManager::~PreloadManager ()
{
	uint i;
	for (i = 0; i < m_preloads.size (); ++i)
		delete m_preloads [i];

	m_preloads.clear ();
}

//===================================================================

void ClientProceduralTerrainAppearanceTemplate::install ()
{
	DEBUG_REPORT_LOG_PRINT (ConfigSharedTerrain::getDebugReportInstall (), ("ClientProceduralTerrainAppearanceTemplate::install\n"));

	AppearanceTemplateList::assignBinding (TAG (M,P,T,A), ClientProceduralTerrainAppearanceTemplate::create);
	AppearanceTemplateList::assignBinding (TAG (P,T,A,T), ClientProceduralTerrainAppearanceTemplate::create);

	ExitChain::add (remove, "ClientProceduralTerrainAppearanceTemplate::remove");
}

//-------------------------------------------------------------------

void ClientProceduralTerrainAppearanceTemplate::remove ()
{
	AppearanceTemplateList::removeBinding (TAG (M,P,T,A));
	AppearanceTemplateList::removeBinding (TAG (P,T,A,T));
}

//-------------------------------------------------------------------

AppearanceTemplate* ClientProceduralTerrainAppearanceTemplate::create (const char* filename, Iff* iff)
{
	AppearanceTemplate* const appearanceTemplate = new ClientProceduralTerrainAppearanceTemplate (filename, iff);
	appearanceTemplate->preloadAssets ();

	return appearanceTemplate;
}

//===================================================================

ClientProceduralTerrainAppearanceTemplate::ClientProceduralTerrainAppearanceTemplate (const char* filename, Iff* iff) :
	ProceduralTerrainAppearanceTemplate (filename, iff, false, 2, 2),
	m_preloadManager (0)
{
}

//-------------------------------------------------------------------

ClientProceduralTerrainAppearanceTemplate::~ClientProceduralTerrainAppearanceTemplate ()
{
	if (m_preloadManager)
	{
		delete m_preloadManager;
		m_preloadManager = 0;
	}
}

//-------------------------------------------------------------------

Appearance* ClientProceduralTerrainAppearanceTemplate::createAppearance () const
{
	return new ClientProceduralTerrainAppearance (this);
}

//-------------------------------------------------------------------

void ClientProceduralTerrainAppearanceTemplate::preloadAssets () const
{
	AppearanceTemplate::preloadAssets ();

	if (!m_preloadManager)
		m_preloadManager = new PreloadManager (this);
}

//-------------------------------------------------------------------

void ClientProceduralTerrainAppearanceTemplate::garbageCollect () const
{
	AppearanceTemplate::garbageCollect ();

	if (m_preloadManager)
	{
		delete m_preloadManager;
		m_preloadManager = 0;
	}
}

//===================================================================
