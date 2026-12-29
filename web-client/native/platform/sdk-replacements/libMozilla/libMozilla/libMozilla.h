// ======================================================================
//
// libMozilla/libMozilla.h  (wasm64 port, SDK burn-down: our own header)
//
// Replaces the SOE wrapper header that shipped inside the Gecko SDK directory
// (external/3rd/library/libMozilla). Includers: swgClientUserInterface
// SwgCuiWebBrowserWidget.h (always; it keeps a Window pointer), and, only when
// DEBUG is set, clientGame Game.cpp (include only, nothing used) and
// SwgCuiWebBrowserManager.cpp / SwgCuiWebBrowserWidget.cpp (the browser itself).
//
// Release (DEBUG=0, what native x64 ships and what we ship): every call into the
// wrapper is compiled out and native does not link libMozilla, so only the names
// below exist; nothing is defined or called.
//
// DEBUG: native embeds the Gecko browser here. The wasm port does not provide
// it, and it is not a build target. Instead of a silent no-op, each use of the
// browser API fails to compile at its call site with the message below; a TU
// that only includes this header (Game.cpp) still compiles.
//
// ======================================================================

#ifndef INCLUDED_SwgSdkReplacement_libMozilla_H
#define INCLUDED_SwgSdkReplacement_libMozilla_H

namespace libMozilla
{
	class Window;     // opaque: SwgCuiWebBrowserWidget::m_MozillaWindow

#if defined(DEBUG) && DEBUG
#define SWG_LIBMOZILLA_UNAVAILABLE __attribute__((unavailable( \
	"wasm64 port: the embedded Gecko browser (native DEBUG-only libMozilla) is not provided; build with DEBUG=0")))

	// The free functions the DEBUG browser code calls; any argument list is rejected with the message.
	template <typename... A> void init(A...)              SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> void update(A...)            SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> void release(A...)           SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> void setUserAgent(A...)      SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> void enableMemoryCache(A...) SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> void enableDiskCache(A...)   SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> Window *createWindow(A...)   SWG_LIBMOZILLA_UNAVAILABLE;
	template <typename... A> void destroyWindow(A...)     SWG_LIBMOZILLA_UNAVAILABLE;

	// Callback bases the DEBUG widget derives from: constructing one is rejected with the message.
	class ICallback { protected: ICallback() SWG_LIBMOZILLA_UNAVAILABLE; public: virtual ~ICallback() {} };
	class IBlitter  { protected: IBlitter()  SWG_LIBMOZILLA_UNAVAILABLE; public: virtual ~IBlitter()  {} };

#undef SWG_LIBMOZILLA_UNAVAILABLE
#else
	class ICallback;  // opaque in Release
	class IBlitter;   // opaque in Release
#endif
}

#endif
