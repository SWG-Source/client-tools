// ======================================================================
//
// BlueprintSharedTextureRenderer.cpp
// Copyright 2002 Sony Online Entertainment Inc.
// All Rights Reserved.
// 
// ======================================================================

#include "clientTextureRenderer/FirstClientTextureRenderer.h"
#include "clientTextureRenderer/BlueprintSharedTextureRenderer.h"

#include "clientGraphics/Shader.h"
#include "clientGraphics/ShaderTemplate.h"
#include "clientGraphics/Texture.h"
#include "clientTextureRenderer/BlueprintTextureRendererTemplate.h"
#include "clientTextureRenderer/CompositeDetail.h"
#include "clientTextureRenderer/TextureRendererManager.h"
#include "sharedFoundation/VoidMemberFunction.h"

#include <algorithm>
#include <vector>

// ======================================================================

namespace
{
	int s_largeCount;

	// all living ones, for composeAgain()
	std::vector<BlueprintSharedTextureRenderer *> s_all;
}

// the renderer's Room.inc: the card refused storage while this picture was composed, so it may be black or blurred.
// Without a picture: is there any such picture now?
extern "C" int swg_texture_compose_again(TextureGraphicsData const *) __attribute__((weak));

// ======================================================================

BlueprintSharedTextureRenderer::BlueprintSharedTextureRenderer(const BlueprintTextureRendererTemplate &textureRendererTemplate, const IntVector &intValues, int const size) :
	TextureRenderer(textureRendererTemplate),
	m_intValues(new IntVector(intValues)),
	m_texture(textureRendererTemplate.fetchCompatibleTexture(size)),
	m_shaders(new ShaderVector()),
	m_isBakingComplete(false),
	m_size(size)
{
	if (m_size == CompositeDetail::Large)
		++s_largeCount;

	s_all.push_back(this);

	//-- create the shaders
	typedef BlueprintTextureRendererTemplate::ShaderTemplateContainer                  STContainer;
	typedef BlueprintTextureRendererTemplate::ShaderTemplateContainer::const_iterator  STCIterator;

	const STContainer &shaderTemplates = textureRendererTemplate.getShaderTemplates();
	m_shaders->reserve(shaderTemplates.size());

	const STCIterator itEnd = shaderTemplates.end();
	for (STCIterator it = shaderTemplates.begin(); it != itEnd; ++it)
	{
		const ShaderTemplate *const shaderTemplate = (*it);
		m_shaders->push_back(shaderTemplate->fetchModifiableShader());
	}

	//-- queue for initial bake
	TextureRendererManager::submitTextureRenderer(this);
}

// ----------------------------------------------------------------------

int BlueprintSharedTextureRenderer::getLargeCount()
{
	return s_largeCount;
}

// ----------------------------------------------------------------------

/**
 * Compose again what the graphics card lost or never had room for. Once a
 * frame, before the compositions of the frame.
 */

void BlueprintSharedTextureRenderer::composeAgain()
{
	if (!&swg_texture_compose_again || !swg_texture_compose_again(0))
		return;

	for (std::vector<BlueprintSharedTextureRenderer *>::const_iterator it = s_all.begin(); it != s_all.end(); ++it)
		if ((*it)->m_isBakingComplete && (*it)->m_texture->getGraphicsData() && swg_texture_compose_again((*it)->m_texture->getGraphicsData()))
			TextureRendererManager::submitTextureRenderer(*it);
}

// ----------------------------------------------------------------------

bool BlueprintSharedTextureRenderer::render()
{
	// Several changes in one frame each ask for a composition. When only the queue still holds this one, nobody can
	// ever see it: the queue releases it next, and it is gone.
	if (m_size != CompositeDetail::Off && getReferenceCount() == 1)
		return true;

	const BlueprintTextureRendererTemplate *const trTemplate = safe_cast<const BlueprintTextureRendererTemplate*>(&getTextureRendererTemplate());
	NOT_NULL(trTemplate);

	NOT_NULL(m_intValues); 
	trTemplate->prepareShaders(*m_intValues, *m_shaders);

	//-- render
	const bool result = trTemplate->render(m_texture, *m_intValues, *m_shaders);

	//-- baking is complete
	if (result)
		m_isBakingComplete = true;

	return result;
}

// ----------------------------------------------------------------------

void BlueprintSharedTextureRenderer::setCustomizationData(CustomizationData * /* customizationData */)
{
	DEBUG_FATAL(true, ("this should never be called for the BlueprintSharedTextureRenderer class"));
}

// ----------------------------------------------------------------------

void BlueprintSharedTextureRenderer::addCustomizationVariables(CustomizationData & /* customizationData */) const
{
	DEBUG_FATAL(true, ("this should never be called for the BlueprintSharedTextureRenderer class"));
}

// ----------------------------------------------------------------------

const Texture *BlueprintSharedTextureRenderer::fetchTexture() const
{
	m_texture->fetch();
	return m_texture;
}

// ----------------------------------------------------------------------

bool BlueprintSharedTextureRenderer::isTextureReady() const
{
	return isBakingComplete();
}

// ======================================================================

BlueprintSharedTextureRenderer::~BlueprintSharedTextureRenderer()
{
	if (m_size == CompositeDetail::Large)
		--s_largeCount;

	std::vector<BlueprintSharedTextureRenderer *>::iterator const place = std::find(s_all.begin(), s_all.end(), this);
	if (place != s_all.end())
	{
		*place = s_all.back();
		s_all.pop_back();
	}

	//-- notify the template that this shared texture renderer is getting destroyed
	const BlueprintTextureRendererTemplate *const trTemplate = safe_cast<const BlueprintTextureRendererTemplate*>(&getTextureRendererTemplate());
	NOT_NULL(trTemplate);

	trTemplate->notifySharedTextureDestruction(this);

	//-- cleanup resources
	std::for_each(m_shaders->begin(), m_shaders->end(), VoidMemberFunction(&Shader::release));
	delete m_shaders;

	delete m_intValues;

	//lint -esym(1740, BlueprintSharedTextureRenderer::m_texture) // not zero'ed or freed // released, it's okay
	m_texture->release();
}

// ======================================================================
