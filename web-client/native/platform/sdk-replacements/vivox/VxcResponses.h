// ======================================================================
//
// VxcResponses.h  (wasm64 port, SDK burn-down: our own header)
//
// Responses: what vx_get_message returns for a request (msg_response).
//
// Part of our replacement for the Vivox SDK headers (external/3rd/library/vivox/include). Their only users are
// the SOE wrapper vivoxSharedWrapper (Vivox.h, Vivox.inl), its browser layer VivoxUnavailable.cpp and, through
// Vivox.h, clientUserInterface's CuiVoiceChatManager/CuiVoiceChatEventHandler. All of them define
// VIVOX_TYPES_ONLY: the wrapper loads vivoxsdk.dll at run time and calls it through pointers, so only types are
// needed. In the browser (as in the native x64 client, which cannot load the shipped 32-bit vivoxsdk.dll) that
// load fails, no request is ever created and no message is ever received, so none of these types is filled in.
//
// Declared: exactly the types, members and enumerators the compiled wrapper code names (clang AST usage census of
// the three translation units, 21 Dec 2026), plus the leading base member every request, response and event
// carries. Enumerator values are the SDK's own wire values. Member order is ours. C++ only.
//
// ======================================================================

#ifndef INCLUDED_SwgSdkReplacement_VxcResponses_H
#define INCLUDED_SwgSdkReplacement_VxcResponses_H

#include "VxcRequests.h"

struct vx_resp_account_channel_get_moderators
{
	vx_resp_base_t base;
	vx_participant_t **participants;
	int participants_size;
};

struct vx_resp_account_login
{
	vx_resp_base_t base;
	VX_HANDLE account_handle;
	char *display_name;
	char *uri;
};

struct vx_resp_aux_diagnostic_state_dump
{
	vx_resp_base_t base;
	int state_connector_count;
	vx_state_connector_t **state_connectors;
};

struct vx_resp_aux_get_capture_devices
{
	vx_resp_base_t base;
	vx_device_t **capture_devices;
	int count;
	vx_device_t *current_capture_device;
};

struct vx_resp_aux_get_render_devices
{
	vx_resp_base_t base;
	int count;
	vx_device_t *current_render_device;
	vx_device_t **render_devices;
};

struct vx_resp_aux_set_capture_device
{
	vx_resp_base_t base;
};

struct vx_resp_aux_set_render_device
{
	vx_resp_base_t base;
};

struct vx_resp_connector_create
{
	vx_resp_base_t base;
	VX_HANDLE connector_handle;
	char *version_id;
};


#endif
