// ======================================================================
//
// VxcEvents.h  (wasm64 port, SDK burn-down: our own header)
//
// Events: what vx_get_message returns unprompted (msg_event).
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

#ifndef INCLUDED_SwgSdkReplacement_VxcEvents_H
#define INCLUDED_SwgSdkReplacement_VxcEvents_H

#include "Vxc.h"

struct vx_evt_account_login_state_change
{
	vx_evt_base_t base;
	vx_login_state_change_state state;
	int status_code;
	char *status_string;
};

struct vx_evt_aux_audio_properties
{
	vx_evt_base_t base;
	double mic_energy;
	int mic_is_active;
	int mic_volume;
	int speaker_volume;
};

struct vx_evt_idle_state_changed
{
	vx_evt_base_t base;
	int is_idle;
};

struct vx_evt_keyboard_mouse
{
	vx_evt_base_t base;
};

struct vx_evt_media_stream_updated
{
	vx_evt_base_t base;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
	vx_session_media_state state;
	int status_code;
	char *status_string;
};

struct vx_evt_message
{
	vx_evt_base_t base;
	char *message_body;
	char *message_header;
	char *participant_displayname;
	char *participant_uri;
	VX_HANDLE session_handle;
};

struct vx_evt_participant_added
{
	vx_evt_base_t base;
	char *account_name;
	char *display_name;
	char *participant_uri;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
};

struct vx_evt_participant_removed
{
	vx_evt_base_t base;
	char *account_name;
	char *participant_uri;
	vx_participant_removed_reason reason;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
};

struct vx_evt_participant_updated
{
	vx_evt_base_t base;
	double energy;
	int is_moderator_muted;
	int is_speaking;
	char *participant_uri;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
	vx_participant_type type;
	int volume;
};

struct vx_evt_server_app_data
{
	vx_evt_base_t base;
	char *content;
	char *content_type;
};

struct vx_evt_session_added
{
	vx_evt_base_t base;
	char *channel_name;
	char *displayname;
	int is_channel;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
	char *uri;
};

struct vx_evt_session_notification
{
	vx_evt_base_t base;
	vx_notification_type notification_type;
	char *participant_uri;
	VX_HANDLE session_handle;
};

struct vx_evt_session_removed
{
	vx_evt_base_t base;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
};

struct vx_evt_session_updated
{
	vx_evt_base_t base;
	int is_focused;
	int is_muted;
	int session_font_id;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
	int transmit_enabled;
	char *uri;
	int volume;
};

struct vx_evt_sessiongroup_added
{
	vx_evt_base_t base;
	VX_HANDLE sessiongroup_handle;
};

struct vx_evt_sessiongroup_removed
{
	vx_evt_base_t base;
	VX_HANDLE sessiongroup_handle;
};

struct vx_evt_text_stream_updated
{
	vx_evt_base_t base;
	int enabled;
	int incoming;
	VX_HANDLE session_handle;
	vx_session_text_state state;
	int status_code;
	char *status_string;
};

struct vx_evt_user_app_data
{
	vx_evt_base_t base;
	char *content;
	char *content_type;
	char *from_uri;
};

struct vx_evt_voice_service_connection_state_changed
{
	vx_evt_base_t base;
	int connected;
	char *data_directory;
	char *platform;
	char *version;
};


#endif
