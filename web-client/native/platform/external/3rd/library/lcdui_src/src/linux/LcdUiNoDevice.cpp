// ======================================================================
//
// LcdUiNoDevice.cpp  (wasm64 port, SDK burn-down: our own implementation)
//
// Replaces the Logitech LCD UI library sources (lcdui_src/src/win32, compiled
// unchanged until now) with the two classes the port uses: CEzLcd
// (SwgCuiG15Lcd) and CLCDOutput (CEzLcd, lglcd_test). Headers:
// sdk-replacements/lcdui (EZ_LCD.h, LCDUI/LCDOutput.h, lglcd.h).
//
// Native path reproduced (a Windows PC without the Logitech LCD Manager):
//   SwgCuiG15Lcd::initializeLcd -> new CEzLcd -> InitYourself -> the output's
//   Initialize -> lgLcdInit fails -> Initialize returns E_FAIL -> InitYourself
//   returns E_FAIL -> SwgCuiG15Lcd::remove deletes the object; s_lcd stays null
//   and updateLcd does nothing. lgLcdInit is WasmLgLcd.cpp's, which always
//   reports that the LCD Manager is not running.
// Native also builds its first (empty) page with GDI calls before lgLcdInit and
// frees it in the destructor; nothing of that is visible, so it is not done here.
//
// ======================================================================

#include "EZ_LCD.h"

// ----------------------------------------------------------------------

CLCDOutput::CLCDOutput() :
	m_libraryInitialized(false)
{
}

CLCDOutput::~CLCDOutput()
{
	Shutdown();
}

HRESULT CLCDOutput::Initialize()
{
	if (lgLcdInit() != ERROR_SUCCESS)
		return E_FAIL;

	// The LCD Manager library answered, but this implementation drives no
	// device: release it again and report the same failure.
	m_libraryInitialized = true;
	Shutdown();
	return E_FAIL;
}

void CLCDOutput::Shutdown()
{
	if (m_libraryInitialized)
	{
		lgLcdDeInit();
		m_libraryInitialized = false;
	}
}

// ----------------------------------------------------------------------

CEzLcd::CEzLcd() :
	m_output(),
	m_connected(false)
{
}

CEzLcd::~CEzLcd()
{
	m_output.Shutdown();
}

HRESULT CEzLcd::InitYourself(LPCTSTR /*friendlyName*/)
{
	if (FAILED(m_output.Initialize()))
	{
		m_connected = false;
		return E_FAIL;
	}
	m_connected = true;
	return S_OK;
}

HANDLE CEzLcd::AddText(LGObjectType, LGTextSize, INT, INT, INT)
{
	return NULL;
}

HRESULT CEzLcd::SetText(HANDLE, LPCTSTR)
{
	return E_FAIL;
}

HRESULT CEzLcd::SetOrigin(HANDLE, INT, INT)
{
	return E_FAIL;
}

HRESULT CEzLcd::SetVisible(HANDLE, BOOL)
{
	return E_FAIL;
}

HRESULT CEzLcd::SetAsForeground(BOOL)
{
	return E_FAIL;
}

BOOL CEzLcd::ButtonTriggered(INT)
{
	return FALSE;
}

VOID CEzLcd::Update()
{
}

// ======================================================================
