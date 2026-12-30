// ======================================================================
//
// dinput.h  (Emscripten platform layer, clientDirectInput owner)
//
// DirectInput 8 for the wasm32 client: the subset of the Microsoft
// DirectX 9 SDK <dinput.h> that clientDirectInput/src/win32/DirectInput.cpp
// uses, with the SDK's names, values and (ILP32) struct layouts. Values
// were taken from the native build's own SDK header
// (external/3rd/library/directx9/include/dinput.h) and are re-checked by
// test/check_dinput_values.py; the c_dfDI* data formats were dumped from the
// native build's dinput8.lib (see NOTES-input.md). Implementation:
// clientDirectInput/src/linux/dinput_web.cpp (+ library_swg_dinput.js).
//
// Only DIRECTINPUT_VERSION 0x0800 is provided (DirectInput.cpp forces it).
// Interfaces declare only the methods the client calls, in SDK vtable order;
// calling any other method is a compile error, not a silent stub.
//
// One deliberate representation change: the SDK's MAKEDIPROP(n) is
// *(const GUID *)(n), a reference bound to address 1..n. Clang marks
// reference parameters align(4)/dereferenceable, so the implementation could
// not reliably recognise those addresses. Here the predefined properties are
// distinct elements of a GUID array; which property is meant is unchanged.
//
// ======================================================================

#ifndef __DINPUT_INCLUDED__
#define __DINPUT_INCLUDED__

#include <stddef.h>
#include "swg_wasm_com.h"
// The SDK header reaches <windows.h> through <objbase.h>; DirectInput.cpp relies on that for
// GetKeyboardLayoutName/KL_NAMELENGTH and GetSystemMetrics/SM_SWAPBUTTON (win32 layer, Win32User.cpp).
#include <windows.h>

#define DIRECTINPUT_HEADER_VERSION  0x0800
#ifndef DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION         DIRECTINPUT_HEADER_VERSION
#endif
#if DIRECTINPUT_VERSION != 0x0800
#error "wasm dinput.h implements DIRECTINPUT_VERSION 0x0800 only"
#endif

// ----------------------------------------------------------------------
// GUIDs (values in dinput_web.cpp; on Windows from dxguid.lib)

EXTERN_C const GUID IID_IDirectInput8A;
EXTERN_C const GUID IID_IDirectInputDevice8A;
EXTERN_C const GUID IID_IDirectInputEffect;

EXTERN_C const GUID GUID_XAxis;
EXTERN_C const GUID GUID_YAxis;
EXTERN_C const GUID GUID_ZAxis;
EXTERN_C const GUID GUID_RxAxis;
EXTERN_C const GUID GUID_RyAxis;
EXTERN_C const GUID GUID_RzAxis;
EXTERN_C const GUID GUID_Slider;
EXTERN_C const GUID GUID_Button;
EXTERN_C const GUID GUID_Key;
EXTERN_C const GUID GUID_POV;
EXTERN_C const GUID GUID_Unknown;

EXTERN_C const GUID GUID_SysMouse;
EXTERN_C const GUID GUID_SysKeyboard;
EXTERN_C const GUID GUID_Joystick;

// ----------------------------------------------------------------------
// constants

#define DIEGES_PLAYING              0x00000001
#define DIEGES_EMULATED             0x00000002

#define DI8DEVCLASS_ALL             0
#define DI8DEVCLASS_DEVICE          1
#define DI8DEVCLASS_POINTER         2
#define DI8DEVCLASS_KEYBOARD        3
#define DI8DEVCLASS_GAMECTRL        4

#define DI8DEVTYPE_DEVICE           0x11
#define DI8DEVTYPE_MOUSE            0x12
#define DI8DEVTYPE_KEYBOARD         0x13
#define DI8DEVTYPE_JOYSTICK         0x14
#define DI8DEVTYPE_GAMEPAD          0x15
#define DI8DEVTYPEMOUSE_UNKNOWN     1
#define DI8DEVTYPEMOUSE_TRADITIONAL 2
#define DI8DEVTYPEKEYBOARD_PCENH    4
#define DI8DEVTYPEJOYSTICK_STANDARD 2
#define DI8DEVTYPEGAMEPAD_STANDARD  2
#define DIDEVTYPE_HID               0x00010000
#define GET_DIDEVICE_TYPE(dwDevType)    ((BYTE)((DWORD)(dwDevType) & 0xff))
#define GET_DIDEVICE_SUBTYPE(dwDevType) ((BYTE)(((DWORD)(dwDevType) >> 8) & 0xff))

#define DIDC_ATTACHED           0x00000001
#define DIDC_POLLEDDEVICE       0x00000002
#define DIDC_EMULATED           0x00000004
#define DIDC_POLLEDDATAFORMAT   0x00000008
#define DIDC_FORCEFEEDBACK      0x00000100

#define DIDFT_ALL           0x00000000
#define DIDFT_RELAXIS       0x00000001
#define DIDFT_ABSAXIS       0x00000002
#define DIDFT_AXIS          0x00000003
#define DIDFT_PSHBUTTON     0x00000004
#define DIDFT_TGLBUTTON     0x00000008
#define DIDFT_BUTTON        0x0000000C
#define DIDFT_POV           0x00000010
#define DIDFT_COLLECTION    0x00000040
#define DIDFT_NODATA        0x00000080
#define DIDFT_ANYINSTANCE   0x00FFFF00
#define DIDFT_INSTANCEMASK  DIDFT_ANYINSTANCE
#define DIDFT_MAKEINSTANCE(n) ((WORD)(n) << 8)
#define DIDFT_GETTYPE(n)     ((BYTE)((DWORD)(n) & 0xff))
#define DIDFT_GETINSTANCE(n) ((WORD)(((DWORD)(n) >> 8) & 0xffff))
#define DIDFT_FFACTUATOR        0x01000000
#define DIDFT_FFEFFECTTRIGGER   0x02000000
#define DIDFT_OUTPUT            0x10000000
#define DIDFT_VENDORDEFINED     0x04000000
#define DIDFT_ALIAS             0x08000000
#define DIDFT_OPTIONAL          0x80000000

#define DIDOI_ASPECTPOSITION    0x00000100
#define DIDOI_ASPECTVELOCITY    0x00000200
#define DIDOI_ASPECTACCEL       0x00000300
#define DIDOI_ASPECTFORCE       0x00000400
#define DIDOI_ASPECTMASK        0x00000F00

#define DIDF_ABSAXIS            0x00000001
#define DIDF_RELAXIS            0x00000002

#define DIPH_DEVICE             0
#define DIPH_BYOFFSET           1
#define DIPH_BYID               2
#define DIPH_BYUSAGE            3

#define DIGDD_PEEK          0x00000001

#define DISEQUENCE_COMPARE(dwSequence1, cmp, dwSequence2) \
                        ((int)((dwSequence1) - (dwSequence2)) cmp 0)

#define DISCL_EXCLUSIVE     0x00000001
#define DISCL_NONEXCLUSIVE  0x00000002
#define DISCL_FOREGROUND    0x00000004
#define DISCL_BACKGROUND    0x00000008
#define DISCL_NOWINKEY      0x00000010

#define DIFEF_DEFAULT                   0x00000000
#define DIFEF_INCLUDENONSTANDARD        0x00000001
#define DIFEF_MODIFYIFNEEDED            0x00000010

#define DIENUM_STOP             0
#define DIENUM_CONTINUE         1

#define DIEDFL_ALLDEVICES       0x00000000
#define DIEDFL_ATTACHEDONLY     0x00000001
#define DIEDFL_FORCEFEEDBACK    0x00000100
#define DIEDFL_INCLUDEALIASES   0x00010000
#define DIEDFL_INCLUDEPHANTOMS  0x00020000
#define DIEDFL_INCLUDEHIDDEN    0x00040000

// ----------------------------------------------------------------------
// return codes (SDK definitions; values in the comments)

#define DI_OK                           S_OK                    /* 0x00000000 */
#define DI_NOTATTACHED                  S_FALSE                 /* 0x00000001 */
#define DI_BUFFEROVERFLOW               S_FALSE                 /* 0x00000001 */
#define DI_PROPNOEFFECT                 S_FALSE                 /* 0x00000001 */
#define DI_NOEFFECT                     S_FALSE                 /* 0x00000001 */
#define DI_POLLEDDEVICE                 ((HRESULT)0x00000002L)
#define DI_DOWNLOADSKIPPED              ((HRESULT)0x00000003L)
#define DI_EFFECTRESTARTED              ((HRESULT)0x00000004L)
#define DI_TRUNCATED                    ((HRESULT)0x00000008L)
#define DI_TRUNCATEDANDRESTARTED        ((HRESULT)0x0000000CL)
#define DI_WRITEPROTECT                 ((HRESULT)0x00000013L)

#define DIERR_OLDDIRECTINPUTVERSION     MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_OLD_WIN_VERSION)      /* 0x8007047E */
#define DIERR_BETADIRECTINPUTVERSION    MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_RMODE_APP)            /* 0x80070481 */
#define DIERR_BADDRIVERVER              MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_BAD_DRIVER_LEVEL)     /* 0x80070077 */
#define DIERR_DEVICENOTREG              REGDB_E_CLASSNOTREG                                                     /* 0x80040154 */
#define DIERR_NOTFOUND                  MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_FILE_NOT_FOUND)       /* 0x80070002 */
#define DIERR_OBJECTNOTFOUND            MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_FILE_NOT_FOUND)       /* 0x80070002 */
#define DIERR_INVALIDPARAM              E_INVALIDARG                                                            /* 0x80070057 */
#define DIERR_NOINTERFACE               E_NOINTERFACE                                                           /* 0x80004002 */
#define DIERR_GENERIC                   E_FAIL                                                                  /* 0x80004005 */
#define DIERR_OUTOFMEMORY               E_OUTOFMEMORY                                                           /* 0x8007000E */
#define DIERR_UNSUPPORTED               E_NOTIMPL                                                               /* 0x80004001 */
#define DIERR_NOTINITIALIZED            MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_NOT_READY)            /* 0x80070015 */
#define DIERR_ALREADYINITIALIZED        MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_ALREADY_INITIALIZED)  /* 0x800704DF */
#define DIERR_NOAGGREGATION             CLASS_E_NOAGGREGATION                                                   /* 0x80040110 */
#define DIERR_OTHERAPPHASPRIO           E_ACCESSDENIED                                                          /* 0x80070005 */
#define DIERR_INPUTLOST                 MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_READ_FAULT)           /* 0x8007001E */
#define DIERR_ACQUIRED                  MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_BUSY)                 /* 0x800700AA */
#define DIERR_NOTACQUIRED               MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_INVALID_ACCESS)       /* 0x8007000C */
#define DIERR_READONLY                  E_ACCESSDENIED
#define DIERR_HANDLEEXISTS              E_ACCESSDENIED
#if defined(__wasm64__)  // MSVC x64: 0x8004xxxxL does not fit long, so its type is the 32-bit unsigned long; LP64 would make it a positive 64-bit long
#define DIERR_INSUFFICIENTPRIVS         0x80040200U
#define DIERR_DEVICEFULL                0x80040201U
#define DIERR_MOREDATA                  0x80040202U
#define DIERR_NOTDOWNLOADED             0x80040203U
#define DIERR_HASEFFECTS                0x80040204U
#define DIERR_NOTEXCLUSIVEACQUIRED      0x80040205U
#define DIERR_INCOMPLETEEFFECT          0x80040206U
#define DIERR_NOTBUFFERED               0x80040207U
#define DIERR_EFFECTPLAYING             0x80040208U
#define DIERR_UNPLUGGED                 0x80040209U
#define DIERR_REPORTFULL                0x8004020AU
#define DIERR_MAPFILEFAIL               0x8004020BU
#else
#define DIERR_INSUFFICIENTPRIVS         0x80040200L
#define DIERR_DEVICEFULL                0x80040201L
#define DIERR_MOREDATA                  0x80040202L
#define DIERR_NOTDOWNLOADED             0x80040203L
#define DIERR_HASEFFECTS                0x80040204L
#define DIERR_NOTEXCLUSIVEACQUIRED      0x80040205L
#define DIERR_INCOMPLETEEFFECT          0x80040206L
#define DIERR_NOTBUFFERED               0x80040207L
#define DIERR_EFFECTPLAYING             0x80040208L
#define DIERR_UNPLUGGED                 0x80040209L
#define DIERR_REPORTFULL                0x8004020AL
#define DIERR_MAPFILEFAIL               0x8004020BL
#endif

// ----------------------------------------------------------------------
// structures (SDK layouts, DIRECTINPUT_VERSION 0x0800, ILP32)

typedef struct DIENVELOPE {
    DWORD dwSize;
    DWORD dwAttackLevel;
    DWORD dwAttackTime;
    DWORD dwFadeLevel;
    DWORD dwFadeTime;
} DIENVELOPE, *LPDIENVELOPE;
typedef const DIENVELOPE *LPCDIENVELOPE;

typedef struct DIEFFECT {
    DWORD dwSize;
    DWORD dwFlags;
    DWORD dwDuration;
    DWORD dwSamplePeriod;
    DWORD dwGain;
    DWORD dwTriggerButton;
    DWORD dwTriggerRepeatInterval;
    DWORD cAxes;
    LPDWORD rgdwAxes;
    LPLONG rglDirection;
    LPDIENVELOPE lpEnvelope;
    DWORD cbTypeSpecificParams;
    LPVOID lpvTypeSpecificParams;
    DWORD  dwStartDelay;
} DIEFFECT, *LPDIEFFECT;
typedef DIEFFECT DIEFFECT_DX6;
typedef const DIEFFECT *LPCDIEFFECT;

typedef struct DIFILEEFFECT {
    DWORD       dwSize;
    GUID        GuidEffect;
    LPCDIEFFECT lpDiEffect;
    CHAR        szFriendlyName[MAX_PATH];
} DIFILEEFFECT, *LPDIFILEEFFECT;
typedef const DIFILEEFFECT *LPCDIFILEEFFECT;
typedef BOOL (FAR PASCAL * LPDIENUMEFFECTSINFILECALLBACK)(LPCDIFILEEFFECT , LPVOID);

typedef struct DIDEVCAPS_DX3 {
    DWORD   dwSize;
    DWORD   dwFlags;
    DWORD   dwDevType;
    DWORD   dwAxes;
    DWORD   dwButtons;
    DWORD   dwPOVs;
} DIDEVCAPS_DX3, *LPDIDEVCAPS_DX3;

typedef struct DIDEVCAPS {
    DWORD   dwSize;
    DWORD   dwFlags;
    DWORD   dwDevType;
    DWORD   dwAxes;
    DWORD   dwButtons;
    DWORD   dwPOVs;
    DWORD   dwFFSamplePeriod;
    DWORD   dwFFMinTimeResolution;
    DWORD   dwFirmwareRevision;
    DWORD   dwHardwareRevision;
    DWORD   dwFFDriverVersion;
} DIDEVCAPS, *LPDIDEVCAPS;

typedef struct _DIOBJECTDATAFORMAT {
    const GUID *pguid;
    DWORD   dwOfs;
    DWORD   dwType;
    DWORD   dwFlags;
} DIOBJECTDATAFORMAT, *LPDIOBJECTDATAFORMAT;
typedef const DIOBJECTDATAFORMAT *LPCDIOBJECTDATAFORMAT;

typedef struct _DIDATAFORMAT {
    DWORD   dwSize;
    DWORD   dwObjSize;
    DWORD   dwFlags;
    DWORD   dwDataSize;
    DWORD   dwNumObjs;
    LPDIOBJECTDATAFORMAT rgodf;
} DIDATAFORMAT, *LPDIDATAFORMAT;
typedef const DIDATAFORMAT *LPCDIDATAFORMAT;

EXTERN_C const DIDATAFORMAT c_dfDIMouse;
EXTERN_C const DIDATAFORMAT c_dfDIMouse2;
EXTERN_C const DIDATAFORMAT c_dfDIKeyboard;
EXTERN_C const DIDATAFORMAT c_dfDIJoystick;
EXTERN_C const DIDATAFORMAT c_dfDIJoystick2;

typedef struct DIPROPHEADER {
    DWORD   dwSize;
    DWORD   dwHeaderSize;
    DWORD   dwObj;
    DWORD   dwHow;
} DIPROPHEADER, *LPDIPROPHEADER;
typedef const DIPROPHEADER *LPCDIPROPHEADER;

typedef struct DIPROPDWORD {
    DIPROPHEADER diph;
    DWORD   dwData;
} DIPROPDWORD, *LPDIPROPDWORD;
typedef const DIPROPDWORD *LPCDIPROPDWORD;

typedef struct DIPROPRANGE {
    DIPROPHEADER diph;
    LONG    lMin;
    LONG    lMax;
} DIPROPRANGE, *LPDIPROPRANGE;
typedef const DIPROPRANGE *LPCDIPROPRANGE;

#define DIPROPRANGE_NOMIN       ((LONG)0x80000000)
#define DIPROPRANGE_NOMAX       ((LONG)0x7FFFFFFF)
#define DIPROPAXISMODE_ABS      0
#define DIPROPAXISMODE_REL      1

// See the header comment: one GUID object per predefined property number.
EXTERN_C const GUID swg_dinput_predefined_properties[32];
#define MAKEDIPROP(prop)    (swg_dinput_predefined_properties[prop])

#define DIPROP_BUFFERSIZE       MAKEDIPROP(1)
#define DIPROP_AXISMODE         MAKEDIPROP(2)
#define DIPROP_GRANULARITY      MAKEDIPROP(3)
#define DIPROP_RANGE            MAKEDIPROP(4)
#define DIPROP_DEADZONE         MAKEDIPROP(5)
#define DIPROP_SATURATION       MAKEDIPROP(6)

typedef struct DIDEVICEOBJECTDATA_DX3 {
    DWORD       dwOfs;
    DWORD       dwData;
    DWORD       dwTimeStamp;
    DWORD       dwSequence;
} DIDEVICEOBJECTDATA_DX3, *LPDIDEVICEOBJECTDATA_DX3;
typedef const DIDEVICEOBJECTDATA_DX3 *LPCDIDEVICEOBJECTDATA_DX;

typedef struct DIDEVICEOBJECTDATA {
    DWORD       dwOfs;
    DWORD       dwData;
    DWORD       dwTimeStamp;
    DWORD       dwSequence;
    UINT_PTR    uAppData;
} DIDEVICEOBJECTDATA, *LPDIDEVICEOBJECTDATA;
typedef const DIDEVICEOBJECTDATA *LPCDIDEVICEOBJECTDATA;

typedef struct DIDEVICEINSTANCEA {
    DWORD   dwSize;
    GUID    guidInstance;
    GUID    guidProduct;
    DWORD   dwDevType;
    CHAR    tszInstanceName[MAX_PATH];
    CHAR    tszProductName[MAX_PATH];
    GUID    guidFFDriver;
    WORD    wUsagePage;
    WORD    wUsage;
} DIDEVICEINSTANCEA, *LPDIDEVICEINSTANCEA;
typedef const DIDEVICEINSTANCEA *LPCDIDEVICEINSTANCEA;
// !UNICODE build, as the native client
typedef DIDEVICEINSTANCEA DIDEVICEINSTANCE;
typedef LPDIDEVICEINSTANCEA LPDIDEVICEINSTANCE;
typedef LPCDIDEVICEINSTANCEA LPCDIDEVICEINSTANCE;

typedef BOOL (FAR PASCAL * LPDIENUMDEVICESCALLBACKA)(LPCDIDEVICEINSTANCEA, LPVOID);
#define LPDIENUMDEVICESCALLBACK LPDIENUMDEVICESCALLBACKA

typedef struct _DIMOUSESTATE {
    LONG    lX;
    LONG    lY;
    LONG    lZ;
    BYTE    rgbButtons[4];
} DIMOUSESTATE, *LPDIMOUSESTATE;

typedef struct _DIMOUSESTATE2 {
    LONG    lX;
    LONG    lY;
    LONG    lZ;
    BYTE    rgbButtons[8];
} DIMOUSESTATE2, *LPDIMOUSESTATE2;

// FIELD_OFFSET in the SDK; offsetof is the same value and an integral
// constant expression (the client uses these as case labels).
#define DIMOFS_X        offsetof(DIMOUSESTATE, lX)
#define DIMOFS_Y        offsetof(DIMOUSESTATE, lY)
#define DIMOFS_Z        offsetof(DIMOUSESTATE, lZ)
#define DIMOFS_BUTTON0 (offsetof(DIMOUSESTATE, rgbButtons) + 0)
#define DIMOFS_BUTTON1 (offsetof(DIMOUSESTATE, rgbButtons) + 1)
#define DIMOFS_BUTTON2 (offsetof(DIMOUSESTATE, rgbButtons) + 2)
#define DIMOFS_BUTTON3 (offsetof(DIMOUSESTATE, rgbButtons) + 3)
#define DIMOFS_BUTTON4 (offsetof(DIMOUSESTATE2, rgbButtons) + 4)
#define DIMOFS_BUTTON5 (offsetof(DIMOUSESTATE2, rgbButtons) + 5)
#define DIMOFS_BUTTON6 (offsetof(DIMOUSESTATE2, rgbButtons) + 6)
#define DIMOFS_BUTTON7 (offsetof(DIMOUSESTATE2, rgbButtons) + 7)

typedef struct DIJOYSTATE {
    LONG    lX;
    LONG    lY;
    LONG    lZ;
    LONG    lRx;
    LONG    lRy;
    LONG    lRz;
    LONG    rglSlider[2];
    DWORD   rgdwPOV[4];
    BYTE    rgbButtons[32];
} DIJOYSTATE, *LPDIJOYSTATE;

typedef struct DIJOYSTATE2 {
    LONG    lX;
    LONG    lY;
    LONG    lZ;
    LONG    lRx;
    LONG    lRy;
    LONG    lRz;
    LONG    rglSlider[2];
    DWORD   rgdwPOV[4];
    BYTE    rgbButtons[128];
    LONG    lVX;
    LONG    lVY;
    LONG    lVZ;
    LONG    lVRx;
    LONG    lVRy;
    LONG    lVRz;
    LONG    rglVSlider[2];
    LONG    lAX;
    LONG    lAY;
    LONG    lAZ;
    LONG    lARx;
    LONG    lARy;
    LONG    lARz;
    LONG    rglASlider[2];
    LONG    lFX;
    LONG    lFY;
    LONG    lFZ;
    LONG    lFRx;
    LONG    lFRy;
    LONG    lFRz;
    LONG    rglFSlider[2];
} DIJOYSTATE2, *LPDIJOYSTATE2;

#define DIJOFS_X            offsetof(DIJOYSTATE, lX)
#define DIJOFS_Y            offsetof(DIJOYSTATE, lY)
#define DIJOFS_Z            offsetof(DIJOYSTATE, lZ)
#define DIJOFS_RX           offsetof(DIJOYSTATE, lRx)
#define DIJOFS_RY           offsetof(DIJOYSTATE, lRy)
#define DIJOFS_RZ           offsetof(DIJOYSTATE, lRz)
#define DIJOFS_SLIDER(n)   (offsetof(DIJOYSTATE, rglSlider) + (n) * sizeof(LONG))
#define DIJOFS_POV(n)      (offsetof(DIJOYSTATE, rgdwPOV) + (n) * sizeof(DWORD))
#define DIJOFS_BUTTON(n)   (offsetof(DIJOYSTATE, rgbButtons) + (n))
#define DIJOFS_BUTTON0     DIJOFS_BUTTON(0)
#define DIJOFS_BUTTON1     DIJOFS_BUTTON(1)
#define DIJOFS_BUTTON2     DIJOFS_BUTTON(2)
#define DIJOFS_BUTTON3     DIJOFS_BUTTON(3)
#define DIJOFS_BUTTON4     DIJOFS_BUTTON(4)
#define DIJOFS_BUTTON5     DIJOFS_BUTTON(5)
#define DIJOFS_BUTTON6     DIJOFS_BUTTON(6)
#define DIJOFS_BUTTON7     DIJOFS_BUTTON(7)
#define DIJOFS_BUTTON8     DIJOFS_BUTTON(8)
#define DIJOFS_BUTTON9     DIJOFS_BUTTON(9)
#define DIJOFS_BUTTON10     DIJOFS_BUTTON(10)
#define DIJOFS_BUTTON11     DIJOFS_BUTTON(11)
#define DIJOFS_BUTTON12     DIJOFS_BUTTON(12)
#define DIJOFS_BUTTON13     DIJOFS_BUTTON(13)
#define DIJOFS_BUTTON14     DIJOFS_BUTTON(14)
#define DIJOFS_BUTTON15     DIJOFS_BUTTON(15)
#define DIJOFS_BUTTON16     DIJOFS_BUTTON(16)
#define DIJOFS_BUTTON17     DIJOFS_BUTTON(17)
#define DIJOFS_BUTTON18     DIJOFS_BUTTON(18)
#define DIJOFS_BUTTON19     DIJOFS_BUTTON(19)
#define DIJOFS_BUTTON20     DIJOFS_BUTTON(20)
#define DIJOFS_BUTTON21     DIJOFS_BUTTON(21)
#define DIJOFS_BUTTON22     DIJOFS_BUTTON(22)
#define DIJOFS_BUTTON23     DIJOFS_BUTTON(23)
#define DIJOFS_BUTTON24     DIJOFS_BUTTON(24)
#define DIJOFS_BUTTON25     DIJOFS_BUTTON(25)
#define DIJOFS_BUTTON26     DIJOFS_BUTTON(26)
#define DIJOFS_BUTTON27     DIJOFS_BUTTON(27)
#define DIJOFS_BUTTON28     DIJOFS_BUTTON(28)
#define DIJOFS_BUTTON29     DIJOFS_BUTTON(29)
#define DIJOFS_BUTTON30     DIJOFS_BUTTON(30)
#define DIJOFS_BUTTON31     DIJOFS_BUTTON(31)

// ----------------------------------------------------------------------
// keyboard scan codes (DIK_*), verbatim names and values from the SDK

#define DIK_ESCAPE           0x01
#define DIK_1                0x02
#define DIK_2                0x03
#define DIK_3                0x04
#define DIK_4                0x05
#define DIK_5                0x06
#define DIK_6                0x07
#define DIK_7                0x08
#define DIK_8                0x09
#define DIK_9                0x0A
#define DIK_0                0x0B
#define DIK_MINUS            0x0C
#define DIK_EQUALS           0x0D
#define DIK_BACK             0x0E
#define DIK_TAB              0x0F
#define DIK_Q                0x10
#define DIK_W                0x11
#define DIK_E                0x12
#define DIK_R                0x13
#define DIK_T                0x14
#define DIK_Y                0x15
#define DIK_U                0x16
#define DIK_I                0x17
#define DIK_O                0x18
#define DIK_P                0x19
#define DIK_LBRACKET         0x1A
#define DIK_RBRACKET         0x1B
#define DIK_RETURN           0x1C
#define DIK_LCONTROL         0x1D
#define DIK_A                0x1E
#define DIK_S                0x1F
#define DIK_D                0x20
#define DIK_F                0x21
#define DIK_G                0x22
#define DIK_H                0x23
#define DIK_J                0x24
#define DIK_K                0x25
#define DIK_L                0x26
#define DIK_SEMICOLON        0x27
#define DIK_APOSTROPHE       0x28
#define DIK_GRAVE            0x29
#define DIK_LSHIFT           0x2A
#define DIK_BACKSLASH        0x2B
#define DIK_Z                0x2C
#define DIK_X                0x2D
#define DIK_C                0x2E
#define DIK_V                0x2F
#define DIK_B                0x30
#define DIK_N                0x31
#define DIK_M                0x32
#define DIK_COMMA            0x33
#define DIK_PERIOD           0x34
#define DIK_SLASH            0x35
#define DIK_RSHIFT           0x36
#define DIK_MULTIPLY         0x37
#define DIK_LMENU            0x38
#define DIK_SPACE            0x39
#define DIK_CAPITAL          0x3A
#define DIK_F1               0x3B
#define DIK_F2               0x3C
#define DIK_F3               0x3D
#define DIK_F4               0x3E
#define DIK_F5               0x3F
#define DIK_F6               0x40
#define DIK_F7               0x41
#define DIK_F8               0x42
#define DIK_F9               0x43
#define DIK_F10              0x44
#define DIK_NUMLOCK          0x45
#define DIK_SCROLL           0x46
#define DIK_NUMPAD7          0x47
#define DIK_NUMPAD8          0x48
#define DIK_NUMPAD9          0x49
#define DIK_SUBTRACT         0x4A
#define DIK_NUMPAD4          0x4B
#define DIK_NUMPAD5          0x4C
#define DIK_NUMPAD6          0x4D
#define DIK_ADD              0x4E
#define DIK_NUMPAD1          0x4F
#define DIK_NUMPAD2          0x50
#define DIK_NUMPAD3          0x51
#define DIK_NUMPAD0          0x52
#define DIK_DECIMAL          0x53
#define DIK_OEM_102          0x56
#define DIK_F11              0x57
#define DIK_F12              0x58
#define DIK_F13              0x64
#define DIK_F14              0x65
#define DIK_F15              0x66
#define DIK_KANA             0x70
#define DIK_ABNT_C1          0x73
#define DIK_CONVERT          0x79
#define DIK_NOCONVERT        0x7B
#define DIK_YEN              0x7D
#define DIK_ABNT_C2          0x7E
#define DIK_NUMPADEQUALS     0x8D
#define DIK_PREVTRACK        0x90
#define DIK_AT               0x91
#define DIK_COLON            0x92
#define DIK_UNDERLINE        0x93
#define DIK_KANJI            0x94
#define DIK_STOP             0x95
#define DIK_AX               0x96
#define DIK_UNLABELED        0x97
#define DIK_NEXTTRACK        0x99
#define DIK_NUMPADENTER      0x9C
#define DIK_RCONTROL         0x9D
#define DIK_MUTE             0xA0
#define DIK_CALCULATOR       0xA1
#define DIK_PLAYPAUSE        0xA2
#define DIK_MEDIASTOP        0xA4
#define DIK_VOLUMEDOWN       0xAE
#define DIK_VOLUMEUP         0xB0
#define DIK_WEBHOME          0xB2
#define DIK_NUMPADCOMMA      0xB3
#define DIK_DIVIDE           0xB5
#define DIK_SYSRQ            0xB7
#define DIK_RMENU            0xB8
#define DIK_PAUSE            0xC5
#define DIK_HOME             0xC7
#define DIK_UP               0xC8
#define DIK_PRIOR            0xC9
#define DIK_LEFT             0xCB
#define DIK_RIGHT            0xCD
#define DIK_END              0xCF
#define DIK_DOWN             0xD0
#define DIK_NEXT             0xD1
#define DIK_INSERT           0xD2
#define DIK_DELETE           0xD3
#define DIK_LWIN             0xDB
#define DIK_RWIN             0xDC
#define DIK_APPS             0xDD
#define DIK_POWER            0xDE
#define DIK_SLEEP            0xDF
#define DIK_WAKE             0xE3
#define DIK_WEBSEARCH        0xE5
#define DIK_WEBFAVORITES     0xE6
#define DIK_WEBREFRESH       0xE7
#define DIK_WEBSTOP          0xE8
#define DIK_WEBFORWARD       0xE9
#define DIK_WEBBACK          0xEA
#define DIK_MYCOMPUTER       0xEB
#define DIK_MAIL             0xEC
#define DIK_MEDIASELECT      0xED
#define DIK_BACKSPACE        DIK_BACK
#define DIK_NUMPADSTAR       DIK_MULTIPLY
#define DIK_LALT             DIK_LMENU
#define DIK_CAPSLOCK         DIK_CAPITAL
#define DIK_NUMPADMINUS      DIK_SUBTRACT
#define DIK_NUMPADPLUS       DIK_ADD
#define DIK_NUMPADPERIOD     DIK_DECIMAL
#define DIK_NUMPADSLASH      DIK_DIVIDE
#define DIK_RALT             DIK_RMENU
#define DIK_UPARROW          DIK_UP
#define DIK_PGUP             DIK_PRIOR
#define DIK_LEFTARROW        DIK_LEFT
#define DIK_RIGHTARROW       DIK_RIGHT
#define DIK_DOWNARROW        DIK_DOWN
#define DIK_PGDN             DIK_NEXT
#define DIK_CIRCUMFLEX       DIK_PREVTRACK

#define DIK_BACKSPACE       DIK_BACK
#define DIK_NUMPADSTAR      DIK_MULTIPLY
#define DIK_LALT            DIK_LMENU
#define DIK_CAPSLOCK        DIK_CAPITAL
#define DIK_NUMPADMINUS     DIK_SUBTRACT
#define DIK_NUMPADPLUS      DIK_ADD
#define DIK_NUMPADPERIOD    DIK_DECIMAL
#define DIK_NUMPADSLASH     DIK_DIVIDE
#define DIK_RALT            DIK_RMENU
#define DIK_UPARROW         DIK_UP
#define DIK_PGUP            DIK_PRIOR
#define DIK_LEFTARROW       DIK_LEFT
#define DIK_RIGHTARROW      DIK_RIGHT
#define DIK_DOWNARROW       DIK_DOWN
#define DIK_PGDN            DIK_NEXT
#define DIK_CIRCUMFLEX      DIK_PREVTRACK

// ----------------------------------------------------------------------
// interfaces (subset, SDK vtable order)

struct IDirectInputEffect : public IUnknown
{
    // IDirectInputEffect: Initialize, GetEffectGuid, GetParameters, SetParameters precede Start
    virtual HRESULT STDMETHODCALLTYPE Start(DWORD dwIterations, DWORD dwFlags) = 0;
    virtual HRESULT STDMETHODCALLTYPE Stop() = 0;
    virtual HRESULT STDMETHODCALLTYPE GetEffectStatus(LPDWORD pdwFlags) = 0;
};
typedef struct IDirectInputEffect *LPDIRECTINPUTEFFECT;

struct IDirectInputDevice8A : public IUnknown
{
    virtual HRESULT STDMETHODCALLTYPE GetCapabilities(LPDIDEVCAPS lpDIDevCaps) = 0;
    virtual HRESULT STDMETHODCALLTYPE GetProperty(REFGUID rguidProp, LPDIPROPHEADER pdiph) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetProperty(REFGUID rguidProp, LPCDIPROPHEADER pdiph) = 0;
    virtual HRESULT STDMETHODCALLTYPE Acquire() = 0;
    virtual HRESULT STDMETHODCALLTYPE Unacquire() = 0;
    virtual HRESULT STDMETHODCALLTYPE GetDeviceData(DWORD cbObjectData, LPDIDEVICEOBJECTDATA rgdod, LPDWORD pdwInOut, DWORD dwFlags) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetDataFormat(LPCDIDATAFORMAT lpdf) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetCooperativeLevel(HWND hwnd, DWORD dwFlags) = 0;
    virtual HRESULT STDMETHODCALLTYPE CreateEffect(REFGUID rguid, LPCDIEFFECT lpeff, LPDIRECTINPUTEFFECT *ppdeff, LPUNKNOWN punkOuter) = 0;
    virtual HRESULT STDMETHODCALLTYPE Poll() = 0;
    virtual HRESULT STDMETHODCALLTYPE EnumEffectsInFile(LPCSTR lpszFileName, LPDIENUMEFFECTSINFILECALLBACK pec, LPVOID pvRef, DWORD dwFlags) = 0;
    // not called by the client; provided for game controllers (immediate data, c_dfDIJoystick / c_dfDIJoystick2)
    virtual HRESULT STDMETHODCALLTYPE GetDeviceState(DWORD cbData, LPVOID lpvData) = 0;
};
typedef struct IDirectInputDevice8A *LPDIRECTINPUTDEVICE8A;
#define IDirectInputDevice8 IDirectInputDevice8A
#define LPDIRECTINPUTDEVICE8 LPDIRECTINPUTDEVICE8A

struct IDirectInput8A : public IUnknown
{
    virtual HRESULT STDMETHODCALLTYPE CreateDevice(REFGUID rguid, LPDIRECTINPUTDEVICE8A *lplpDirectInputDevice, LPUNKNOWN pUnkOuter) = 0;
    virtual HRESULT STDMETHODCALLTYPE EnumDevices(DWORD dwDevType, LPDIENUMDEVICESCALLBACKA lpCallback, LPVOID pvRef, DWORD dwFlags) = 0;
};
typedef struct IDirectInput8A *LPDIRECTINPUT8A;
#define IDirectInput8 IDirectInput8A
#define LPDIRECTINPUT8 LPDIRECTINPUT8A
#define IID_IDirectInput8 IID_IDirectInput8A

EXTERN_C HRESULT WINAPI DirectInput8Create(HINSTANCE hinst, DWORD dwVersion, REFIID riidltf, LPVOID *ppvOut, LPUNKNOWN punkOuter);

// ----------------------------------------------------------------------
// layout checks against the Win32 SDK (ILP32), or the x64 SDK (LLP64) under wasm64

#if defined(__wasm64__)
static_assert(sizeof(DIDEVICEOBJECTDATA) == 24 && sizeof(DIDEVICEOBJECTDATA_DX3) == 16, "DIDEVICEOBJECTDATA (x64)");
#else
static_assert(sizeof(DIDEVICEOBJECTDATA) == 20 && sizeof(DIDEVICEOBJECTDATA_DX3) == 16, "DIDEVICEOBJECTDATA");
#endif
static_assert(sizeof(DIPROPHEADER) == 16 && sizeof(DIPROPDWORD) == 20 && sizeof(DIPROPRANGE) == 24, "DIPROP*");
static_assert(sizeof(DIDEVCAPS) == 44 && sizeof(DIDEVCAPS_DX3) == 24, "DIDEVCAPS");
static_assert(sizeof(DIDEVICEINSTANCEA) == 580, "DIDEVICEINSTANCEA");
#if defined(__wasm64__)
static_assert(sizeof(DIDATAFORMAT) == 32 && sizeof(DIOBJECTDATAFORMAT) == 24, "DIDATAFORMAT (x64)");
static_assert(sizeof(DIEFFECT) == 80 && sizeof(DIENVELOPE) == 20 && sizeof(DIFILEEFFECT) == 296, "DIEFFECT (x64)");
#else
static_assert(sizeof(DIDATAFORMAT) == 24 && sizeof(DIOBJECTDATAFORMAT) == 16, "DIDATAFORMAT");
static_assert(sizeof(DIEFFECT) == 56 && sizeof(DIENVELOPE) == 20 && sizeof(DIFILEEFFECT) == 284, "DIEFFECT");
#endif
static_assert(sizeof(DIMOUSESTATE) == 16 && sizeof(DIMOUSESTATE2) == 20 && sizeof(DIJOYSTATE) == 80 && sizeof(DIJOYSTATE2) == 272, "state structs");
static_assert(DIMOFS_BUTTON0 == 12 && DIMOFS_BUTTON7 == 19 && DIJOFS_BUTTON0 == 48 && DIJOFS_POV(3) == 44 && DIJOFS_SLIDER(1) == 28, "offsets");

#endif /* __DINPUT_INCLUDED__ */
