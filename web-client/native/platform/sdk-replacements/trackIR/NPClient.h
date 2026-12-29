// ======================================================================
//
// NPClient.h  (wasm64 port, SDK burn-down: our own header)
//
// Declares the part of the NaturalPoint TrackIR client-DLL interface that
// clientGame/ClientHeadTracking.cpp uses. That file finds NPClient(64).dll
// through HKCU\Software\NaturalPoint\NATURALPOINT\NPClient Location, loads it
// with LoadLibrary and resolves the NP_* exports with GetProcAddress; nothing
// here is linked. In the browser (as on a Windows machine without TrackIR)
// the registry key is absent, LoadLibrary is never reached and head tracking
// stays unsupported, so none of these types is ever filled in.
//
// The layouts and values are the DLL's binary interface as documented by
// NaturalPoint and implemented by the open-source TrackIR-compatible clients:
// byte-packed structures, 16-bit request masks, the NPRESULT codes below.
//
// ======================================================================

#ifndef INCLUDED_SwgSdkReplacement_NPClient_H
#define INCLUDED_SwgSdkReplacement_NPClient_H

#include <windows.h>
#include <stdint.h>

// NP_GetData status word: the remote is sending data.
#define NPSTATUS_REMOTEACTIVE   0

// NP_RequestData mask bits (only the axes the client requests).
#define NPPitch                 2
#define NPYaw                   4

// Return codes of every NP_* export.
typedef enum SwgNpResult
{
	NP_OK                     = 0,
	NP_ERR_DEVICE_NOT_PRESENT = 1,
	NP_ERR_UNSUPPORTED_OS     = 2,
	NP_ERR_INVALID_ARG        = 3,
	NP_ERR_DLL_NOT_FOUND      = 4,
	NP_ERR_NO_DATA            = 5,
	NP_ERR_INTERNAL_DATA      = 6
} NPRESULT;

#pragma pack(push, 1)

// NP_GetSignature: two fixed 200-byte strings the client compares with its own.
typedef struct SwgNpSignature
{
	char DllSignature[200];
	char AppSignature[200];
} SIGNATUREDATA, *LPTRACKIRSIGNATURE;

// NP_GetData frame. The client reads the status, frame signature, pitch and yaw;
// the remaining members keep the structure the size the DLL writes.
typedef struct SwgNpFrame
{
	uint16_t wNPStatus;
	uint16_t wPFrameSignature;
	uint32_t dwNPIOData;           // 32-bit on Windows (unsigned long, LLP64)
	float    fNPRoll;
	float    fNPPitch;
	float    fNPYaw;
	float    fNPPosition[3];       // X, Y, Z
	float    fNPRawPosition[3];    // raw X, Y, Z
	float    fNPDeltaPosition[3];  // delta X, Y, Z
	float    fNPSmoothPosition[3]; // smoothed X, Y, Z
} TRACKIRDATA, *LPTRACKIRDATA;

#pragma pack(pop)

// Export signatures, resolved by name with GetProcAddress (stdcall on 32-bit Windows). Alphabetical.
#define SWG_NP_EXPORT(name, params) typedef NPRESULT (__stdcall *name) params
SWG_NP_EXPORT(PF_NP_GETDATA,                  (LPTRACKIRDATA frame));
SWG_NP_EXPORT(PF_NP_GETSIGNATURE,             (LPTRACKIRSIGNATURE signature));
SWG_NP_EXPORT(PF_NP_QUERYVERSION,             (unsigned short *version));
SWG_NP_EXPORT(PF_NP_REGISTERPROGRAMPROFILEID, (unsigned short profileId));
SWG_NP_EXPORT(PF_NP_REGISTERWINDOWHANDLE,     (HWND window));
SWG_NP_EXPORT(PF_NP_REQUESTDATA,              (unsigned short fieldMask));
SWG_NP_EXPORT(PF_NP_STARTDATATRANSMISSION,    (void));
SWG_NP_EXPORT(PF_NP_STOPCURSOR,               (void));
#undef SWG_NP_EXPORT

#endif
