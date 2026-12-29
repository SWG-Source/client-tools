// ======================================================================
//
// EZ_LCD.h  (wasm64 port, SDK burn-down: our own header)
//
// The "easy LCD" wrapper class of the Logitech LCD UI library, reduced to the
// members swgClientUserInterface/SwgCuiG15Lcd.cpp calls. SwgCuiG15Lcd creates
// a CEzLcd, calls InitYourself, and deletes it again when that fails; every
// other member is reached only after a successful InitYourself. In the browser
// InitYourself always fails as native does without the Logitech LCD Manager
// (see LCDUI/LCDOutput.h), so the other members report "no device".
// Implementation: lcdui_src/src/linux/LcdUiNoDevice.cpp.
//
// ======================================================================

#ifndef INCLUDED_SwgSdkReplacement_EZ_LCD_H
#define INCLUDED_SwgSdkReplacement_EZ_LCD_H

#include <windows.h>
#include <tchar.h>
#include "LCDUI/LCDOutput.h"

// Soft buttons under the G15 screen, as SwgCuiG15Lcd polls them.
enum
{
	LG_BUTTON_1,
	LG_BUTTON_2,
	LG_BUTTON_3,
	LG_BUTTON_4
};

// Kind of control AddText creates (SwgCuiG15Lcd uses static text only).
enum LGObjectType
{
	LG_STATIC_TEXT,
	LG_SCROLLING_TEXT
};

// Text font sizes.
enum LGTextSize
{
	LG_SMALL,
	LG_MEDIUM,
	LG_BIG
};

class CEzLcd
{
public:
	CEzLcd();
	~CEzLcd();

	// S_OK once connected to the LCD Manager; E_FAIL otherwise (always, in the browser).
	HRESULT InitYourself(LPCTSTR friendlyName);

	// Control handles; NULL / E_FAIL without a connected LCD.
	HANDLE  AddText(LGObjectType type, LGTextSize size, INT alignment, INT maxLengthPixels, INT numberOfLines);
	HRESULT SetText(HANDLE control, LPCTSTR text);
	HRESULT SetOrigin(HANDLE control, INT originX, INT originY);
	HRESULT SetVisible(HANDLE control, BOOL visible);
	HRESULT SetAsForeground(BOOL foreground);

	// TRUE on the frame a soft button goes down; never without a device.
	BOOL ButtonTriggered(INT button);

	// Pushes the current page to the LCD; nothing to push without a device.
	VOID Update();

private:
	CEzLcd(CEzLcd const &);
	CEzLcd &operator=(CEzLcd const &);

	CLCDOutput m_output;
	bool       m_connected;
};

#endif
