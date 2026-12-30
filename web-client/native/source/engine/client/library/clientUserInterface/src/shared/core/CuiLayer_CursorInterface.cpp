//======================================================================
//
// CuiLayer_CursorInterface.cpp
// copyright (c) 2002 Sony Online Entertainment
//
//======================================================================

#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/CuiLayer_CursorInterface.h"

#include "UICursor.h"
#include "UICanvas.h"
#include "UIImageStyle.h"
#include "UIImageFrame.h"

#include "clientGraphics/Graphics.h"
#include "clientGraphics/StaticShader.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#include "clientUserInterface/CuiLayer_TextureCanvas.h"
#include "clientUserInterface/ConfigClientUserInterface.h"
#include "sharedIoWin/IoWinManager.h"
#include "sharedFoundation/Os.h"
#include "sharedFoundation/ConfigSharedFoundation.h"

#if defined(PLATFORM_WASM)
#include "clientUserInterface/CuiManager.h"
#include "sharedFoundation/ConfigFile.h"
#include "CuiLayer_PagePointer.h"
#include <map>
#include <string>
#endif

//======================================================================

namespace CursorInterfaceNamespace
{
	const Texture * findTextureAndRectForCursor (unsigned long theTime, UICursor & cursor, UIRect & sourceRect, UISize * const canvasSize = 0)
	{
		UIImageStyle * const imageStyle = cursor.GetImageStyle ();
		
		if (imageStyle)
		{
			UIImageFragment * fragment = const_cast<UIImageFragment *>(imageStyle->GetFragmentSelf ());
			if (!fragment->IsReadyToRender ())
				fragment = 0;
			
			if (!fragment)
			{
				UIImageFrame * frame = 0;			
				if (!imageStyle->GetFrame (theTime, frame) || !frame)
					return 0;
				fragment = frame;
			}

			UICanvas * const sourceCanvas = fragment->GetCanvas ();
			
			if (sourceCanvas)
			{
				sourceRect   = fragment->GetSourceRect ();
				if (canvasSize)
					sourceCanvas->GetSize (*canvasSize);
				CuiLayer::TextureCanvas * const textureCanvas = safe_cast<CuiLayer::TextureCanvas *>(sourceCanvas);
				
				const StaticShader * const shader = textureCanvas->getShader ();
				
				if (shader)
				{
					const Texture * texture = 0;						
					if (shader->getTexture (TAG (M,A,I,N), texture) && texture)
					{
						return texture;
					}
				}
			}
		}
		return 0;
	}

#if defined(PLATFORM_WASM)
	// [ClientUserInterface] pagePointer: the page moves the pointer (CuiLayer_PagePointer.h)
	typedef std::map<std::string, int> PagePictures;   // 0: this picture cannot be handed over
	PagePictures ms_pagePictures;
	int          ms_pagePicture;      // the page was told to show this one
	int          ms_pagePictureCount;

	int fetchPagePicture (UICursor & cursor)
	{
		// time 0, as UICursor::Render draws it
		UIRect rect;
		UISize size;
		const Texture * const texture = findTextureAndRectForCursor (0, cursor, rect, &size);
		if (!texture)
			return 0;

		// a picture larger than its original is cut in original pixels; the interface draws that one itself
		if (size.x != texture->getWidth () || size.y != texture->getHeight ())
			return 0;

		UIPoint const hotSpot = cursor.GetHotSpot ();
		float const scale     = CuiManager::getUiScalingFactor ();
		int const screenWidth  = Graphics::getCurrentRenderTargetWidth ();
		int const screenHeight = Graphics::getCurrentRenderTargetHeight ();
		int const width  = rect.Width ();
		int const height = rect.Height ();

		char key [512];
		snprintf (key, sizeof (key), "%s %d %d %d %d %d %d %g %d %d", texture->getName (), static_cast<int>(rect.left), static_cast<int>(rect.top), width, height,
			static_cast<int>(hotSpot.x), static_cast<int>(hotSpot.y), scale, screenWidth, screenHeight);
		PagePictures::const_iterator const it = ms_pagePictures.find (key);
		if (it != ms_pagePictures.end ())
			return it->second;

		int & id = ms_pagePictures [key];
		id = 0;
		if (texture->getNativeFormat () != TF_ARGB_8888 || width <= 0 || height <= 0 || screenWidth <= 0 || screenHeight <= 0 ||
			rect.left < 0 || rect.top < 0 || rect.right > texture->getWidth () || rect.bottom > texture->getHeight ())
			return 0;

		unsigned char * const rgba = static_cast<unsigned char *>(malloc (static_cast<size_t>(width) * height * 4));
		if (!rgba)
			return 0;

		Texture::LockData lockData (TF_ARGB_8888, 0, rect.left, rect.top, width, height, false);
		texture->lockReadOnly (lockData);
		unsigned char const * const pixels = static_cast<unsigned char const *>(lockData.getPixelData ());
		for (int y = 0; pixels && y < height; ++y)
		{
			unsigned char const * from = pixels + y * lockData.getPitch ();
			unsigned char * to = rgba + static_cast<size_t>(y) * width * 4;
			for (int x = 0; x < width; ++x, from += 4, to += 4)
			{
				to [0] = from [2];
				to [1] = from [1];
				to [2] = from [0];
				to [3] = from [3];
			}
		}
		if (!pixels)
		{
			free (rgba);
			return 0;
		}
		texture->unlock (lockData);

		id = ++ms_pagePictureCount;
		PagePointer::addPicture (id, rgba, width, height,
			width  * scale / screenWidth,     height * scale / screenHeight,
			hotSpot.x * scale / screenWidth,  hotSpot.y * scale / screenHeight);
		return id;
	}

	// true: the page shows the pointer
	bool showOnPage (UICursor * const cursor)
	{
		static bool const enabled = ConfigFile::getKeyBool ("ClientUserInterface", "pagePointer", false);
		if (!enabled)
			return false;

		int const id = cursor ? fetchPagePicture (*cursor) : 0;
		if (id != ms_pagePicture)
		{
			ms_pagePicture = id;
			PagePointer::show (id);
		}
		return id != 0 && PagePointer::isShown ();
	}
#endif

	bool ms_acquiredFocus = true;
	void acquiredFocus()
	{
		ms_acquiredFocus = true;
	}
}

using namespace CursorInterfaceNamespace;

//----------------------------------------------------------------------

CuiLayer::CursorInterface::CursorInterface () :
UICursorInterface (),
mCursor (0),
mLastTexture (0),
mBlankCursorTexture(0),
mCursorVisible(true)
{
	mBlankCursorTexture = TextureList::fetch("texture/ui_cursor_blank.dds");
	Os::setAcquiredFocusHookFunction2(CursorInterfaceNamespace::acquiredFocus);
}

//----------------------------------------------------------------------

CuiLayer::CursorInterface::~CursorInterface ()
{
	Os::setAcquiredFocusHookFunction2(NULL);

	if (mCursor)
	{
		mCursor->Detach (0);
		mCursor = 0;
	}

	if (mLastTexture)
	{
		mLastTexture->release ();
		mLastTexture = 0;
	}

	if (mBlankCursorTexture)
	{
		mBlankCursorTexture->release();
		mBlankCursorTexture = 0;
	}
}

//----------------------------------------------------------------------

void CuiLayer::CursorInterface::setCursor (UICursor * cursor)
{
	if (cursor != mCursor)
	{
		if (cursor)
			cursor->Attach (0);
		
		if (mCursor)
			mCursor->Detach (0);
		
		mCursor = cursor;
	}
}

//----------------------------------------------------------------------

void CuiLayer::CursorInterface::render    (unsigned long theTime, UICursor * cursor, UICanvas & destinationCanvas, const UIPoint & position)
{
	ms_acquiredFocus |= Graphics::wasDeviceReset();

	bool failed = false;

	setCursor (cursor);

	if (Graphics::getHardwareMouseCursorEnabled())
	{
		//-- handle hardware cursor
		const Texture * texture = NULL;
		if (cursor)
		{
			UIRect sourceRect;
			texture = findTextureAndRectForCursor (theTime, *mCursor, sourceRect);
		}

		bool visible = true;
		if (!texture)
		{
			texture = mBlankCursorTexture;
			visible = false;
		}

		int hotSpotX = 0;
		int hotSpotY = 0;
		if (cursor)
		{
			UIPoint const hotSpot = mCursor->GetHotSpot();
			hotSpotX = hotSpot.x;
			hotSpotY = hotSpot.y;
		}

		if (mLastTexture != texture || ms_acquiredFocus || ConfigClientUserInterface::getAlwaysSetMouseCursor ())
		{
			// switch to the new texture
			if (texture)
				texture->fetch ();
			if (mLastTexture)
				mLastTexture->release ();
			mLastTexture = texture;

			if (!Graphics::setMouseCursor(*texture, hotSpotX, hotSpotY))
				failed = true;
		}

		if (mCursorVisible != visible || ms_acquiredFocus || ConfigClientUserInterface::getAlwaysSetMouseCursor())
		{
			if (!Graphics::showMouseCursor(visible))
				failed = true;
			mCursorVisible = visible;
		}
	}
	else
	{
		if (mCursor)
		{
			destinationCanvas.Flush();
#if defined(PLATFORM_WASM)
			if (!showOnPage (mCursor))
#endif
			mCursor->Render (destinationCanvas, position - mCursor->GetHotSpot ());
		}
#if defined(PLATFORM_WASM)
		else
			IGNORE_RETURN (showOnPage (0));
#endif
	}

	if (!failed && ms_acquiredFocus)
		ms_acquiredFocus = false;
}

//======================================================================
