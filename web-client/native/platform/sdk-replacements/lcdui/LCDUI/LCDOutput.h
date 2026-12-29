// ======================================================================
//
// LCDUI/LCDOutput.h  (wasm64 port, SDK burn-down: our own header)
//
// The output object of the Logitech LCD UI library, reduced to what the port
// uses. Its Initialize() is the first thing the LCD UI does: connect to the
// LCD Manager library with lgLcdInit. Without the LCD Manager (always, in the
// browser) that fails and Initialize returns E_FAIL before any device work,
// which is native's "no G-series LCD" result. This object never drives a
// device. Implementation: lcdui_src/src/linux/LcdUiNoDevice.cpp.
//
// ======================================================================

#ifndef INCLUDED_SwgSdkReplacement_LCDOutput_H
#define INCLUDED_SwgSdkReplacement_LCDOutput_H

#include <windows.h>
#include "lglcd.h"

class CLCDOutput
{
public:
	CLCDOutput();
	~CLCDOutput();

	// E_FAIL when the LCD Manager library cannot be initialised (the browser's only outcome).
	HRESULT Initialize();
	// Releases the LCD Manager library if Initialize reached it.
	void Shutdown();

private:
	CLCDOutput(CLCDOutput const &);
	CLCDOutput &operator=(CLCDOutput const &);

	bool m_libraryInitialized;
};

#endif
