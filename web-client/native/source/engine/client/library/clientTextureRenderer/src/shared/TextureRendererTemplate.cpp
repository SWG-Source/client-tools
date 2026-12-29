// ======================================================================
//
// TextureRendererTemplate.cpp
// copyright 2001 Sony Online Entertainment
// 
// ======================================================================

#include "clientTextureRenderer/FirstClientTextureRenderer.h"
#include "clientTextureRenderer/TextureRendererTemplate.h"

#include "clientGraphics/TextureList.h"
#include "clientTextureRenderer/CompositeDetail.h"
#include "clientTextureRenderer/TextureRendererList.h"
#include "sharedFoundation/CrcLowerString.h"

#include "sharedFoundation/ConfigFile.h"

#include <vector>

// ======================================================================

TextureRendererTemplate::TextureRendererTemplate(const char *name) :
	m_referenceCount(0),
	m_crcName(new CrcLowerString(name)),
	m_destinationPreferredWidth(0),
	m_destinationPreferredHeight(0),
	m_runtimeFormats(new TextureFormatContainer())
{
}

// ----------------------------------------------------------------------

TextureRendererTemplate::~TextureRendererTemplate()
{
	delete m_runtimeFormats;
	delete m_crcName;
}

// ----------------------------------------------------------------------

void TextureRendererTemplate::release() const
{
	--m_referenceCount;
	DEBUG_WARNING(m_referenceCount < 0, ("bad reference handling %d\n", m_referenceCount));
	if (m_referenceCount == 0)
	{
		TextureRendererList::removeFromList(this);
		delete const_cast<TextureRendererTemplate*>(this);
	}
}

// ----------------------------------------------------------------------

int TextureRendererTemplate::getDestinationRuntimeFormatCount() const
{
	return static_cast<int>(m_runtimeFormats->size());
}

// ----------------------------------------------------------------------

TextureFormat TextureRendererTemplate::getDestinationRuntimeFormat(int index) const
{
	VALIDATE_RANGE_INCLUSIVE_EXCLUSIVE(0, index, static_cast<int>(m_runtimeFormats->size()));
	return (*m_runtimeFormats)[static_cast<size_t>(index)];
}

// ----------------------------------------------------------------------

void TextureRendererTemplate::setDestinationRuntimeFormats(const TextureFormat *runtimeFormats, int runtimeFormatCount)
{
#if 0
	m_runtimeFormats->insert(m_runtimeFormats->end(), runtimeFormats, runtimeFormats + runtimeFormatCount);
#else
	UNREF(runtimeFormats);
	UNREF(runtimeFormatCount);

	const TextureFormat singleTextureFormat = TF_ARGB_8888;
	m_runtimeFormats->insert(m_runtimeFormats->end(), &singleTextureFormat, &singleTextureFormat + 1);
#endif
}

// ----------------------------------------------------------------------

Texture *TextureRendererTemplate::fetchCompatibleTexture(int const size) const
{
	if (size != CompositeDetail::Off)
	{
		int width  = 0;
		int height = 0;
		CompositeDetail::dimensions(getDestinationPreferredWidth(), getDestinationPreferredHeight(), size, width, height);
		return TextureList::fetch(0, width, height, CompositeDetail::levelCount(width, height), &(*m_runtimeFormats)[0], getDestinationRuntimeFormatCount());
	}

	//-- create the texture of the requested size and format
	int textureWidth  = getDestinationPreferredWidth();
	int textureHeight = getDestinationPreferredHeight();

	// The blueprint camera uses the actual target dimensions. Preserve the
	// aspect ratio, and bound the extra allocation to a 1024 x 1024 target.
	if (textureWidth > 0 && textureHeight > 0 && textureWidth <= 512 && textureHeight <= 512 &&
		ConfigFile::getKeyInt("ClientTextureRenderer", "compositeScale", 1) == 2)
	{
		textureWidth *= 2;
		textureHeight *= 2;
	}

#if 1
	const int mipmapCount = 1;
#else
	const int mipmapCount        = 1 + GetFirstBitSet(static_cast<uint>(std::min(textureWidth, textureHeight)));
#endif
	const int runtimeFormatCount = getDestinationRuntimeFormatCount();
	
	return TextureList::fetch(0, textureWidth, textureHeight, mipmapCount, &(*m_runtimeFormats)[0], runtimeFormatCount);
}

// ======================================================================
