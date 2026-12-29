// ======================================================================
//
// VxcRequests.h  (wasm64 port, SDK burn-down: our own header)
//
// Requests: what the wrapper fills in before vx_issue_request.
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

#ifndef INCLUDED_SwgSdkReplacement_VxcRequests_H
#define INCLUDED_SwgSdkReplacement_VxcRequests_H

#include "Vxc.h"

typedef struct vx_req_account_login vx_req_account_login_t;
typedef struct vx_req_account_logout vx_req_account_logout_t;
typedef struct vx_req_aux_global_monitor_keyboard_mouse vx_req_aux_global_monitor_keyboard_mouse_t;
typedef struct vx_req_connector_create vx_req_connector_create_t;
typedef struct vx_req_connector_initiate_shutdown vx_req_connector_initiate_shutdown_t;
typedef struct vx_req_session_create vx_req_session_create_t;
typedef struct vx_req_session_terminate vx_req_session_terminate_t;
typedef struct vx_req_sessiongroup_add_session vx_req_sessiongroup_add_session_t;
typedef struct vx_req_sessiongroup_create vx_req_sessiongroup_create_t;
typedef struct vx_req_sessiongroup_remove_session vx_req_sessiongroup_remove_session_t;
typedef struct vx_req_sessiongroup_terminate vx_req_sessiongroup_terminate_t;

typedef enum vx_password_hash_algorithm_t : int
{
	password_hash_algorithm_cleartext = 0
} vx_password_hash_algorithm_t;

struct vx_req_account_channel_add_moderator
{
	vx_req_base_t base;
	char *channel_uri;
	char *moderator_uri;
};

struct vx_req_account_channel_get_moderators
{
	vx_req_base_t base;
	char *channel_uri;
};

struct vx_req_account_channel_remove_moderator
{
	vx_req_base_t base;
	char *channel_uri;
	char *moderator_uri;
};

struct vx_req_account_channel_update
{
	vx_req_base_t base;
	char *channel_uri;
};

struct vx_req_account_login
{
	vx_req_base_t base;
	char *acct_name;
	char *acct_password;
	vx_session_answer_mode answer_mode;
	vx_buddy_management_mode buddy_management_mode;
	VX_HANDLE connector_handle;
	int enable_buddies_and_presence;
	vx_text_mode enable_text;
	int participant_property_frequency;
};

struct vx_req_account_logout
{
	vx_req_base_t base;
	VX_HANDLE account_handle;
};

struct vx_req_aux_capture_audio_start
{
	vx_req_base_t base;
};

struct vx_req_aux_capture_audio_stop
{
	vx_req_base_t base;
};

struct vx_req_aux_diagnostic_state_dump
{
	vx_req_base_t base;
	vx_diagnostic_dump_level level;
};

struct vx_req_aux_get_capture_devices
{
	vx_req_base_t base;
};

struct vx_req_aux_get_render_devices
{
	vx_req_base_t base;
};

struct vx_req_aux_global_monitor_keyboard_mouse
{
	vx_req_base_t base;
};

struct vx_req_aux_play_audio_buffer
{
	vx_req_base_t base;
};

struct vx_req_aux_render_audio_stop
{
	vx_req_base_t base;
};

struct vx_req_aux_set_capture_device
{
	vx_req_base_t base;
	char *capture_device_specifier;
};

struct vx_req_aux_set_mic_level
{
	vx_req_base_t base;
	int level;
};

struct vx_req_aux_set_render_device
{
	vx_req_base_t base;
	char *render_device_specifier;
};

struct vx_req_aux_set_speaker_level
{
	vx_req_base_t base;
	int level;
};

struct vx_req_aux_start_buffer_capture
{
	vx_req_base_t base;
};

struct vx_req_channel_ban_user
{
	vx_req_base_t base;
	char *channel_uri;
	char *participant_uri;
	int set_banned;
};

struct vx_req_channel_kick_user
{
	vx_req_base_t base;
	char *channel_uri;
	char *participant_uri;
};

struct vx_req_channel_mute_all_users
{
	vx_req_base_t base;
	char *channel_uri;
	int set_muted;
};

struct vx_req_channel_mute_user
{
	vx_req_base_t base;
	char *channel_uri;
	char *participant_uri;
	int set_muted;
};

struct vx_req_connector_create
{
	vx_req_base_t base;
	char *acct_mgmt_server;
	char *client_name;
	char *log_filename_prefix;
	char *log_filename_suffix;
	char *log_folder;
	int log_level;
	int maximum_port;
	int minimum_port;
	vx_connector_mode mode;
};

struct vx_req_connector_initiate_shutdown
{
	vx_req_base_t base;
	char *client_name;
	VX_HANDLE connector_handle;
};

struct vx_req_connector_mute_local_mic
{
	vx_req_base_t base;
	VX_HANDLE connector_handle;
	int mute_level;
};

struct vx_req_connector_mute_local_speaker
{
	vx_req_base_t base;
	VX_HANDLE connector_handle;
	int mute_level;
};

struct vx_req_connector_set_local_mic_volume
{
	vx_req_base_t base;
	VX_HANDLE connector_handle;
	int volume;
};

struct vx_req_connector_set_local_speaker_volume
{
	vx_req_base_t base;
	VX_HANDLE connector_handle;
	int volume;
};

struct vx_req_session_create
{
	vx_req_base_t base;
	VX_HANDLE account_handle;
	int connect_audio;
	int connect_text;
	char *name;
	char *password;
	vx_password_hash_algorithm_t password_hash_algorithm;
	char *uri;
};

struct vx_req_session_media_disconnect
{
	vx_req_base_t base;
};

struct vx_req_session_mute_local_speaker
{
	vx_req_base_t base;
};

struct vx_req_session_send_message
{
	vx_req_base_t base;
	char *message_body;
	char *message_header;
	VX_HANDLE session_handle;
};

struct vx_req_session_send_notification
{
	vx_req_base_t base;
	vx_notification_type notification_type;
	VX_HANDLE session_handle;
};

struct vx_req_session_set_3d_position
{
	vx_req_base_t base;
	double listener_at_orientation[3];
	double listener_left_orientation[3];
	double listener_position[3];
	double listener_up_orientation[3];
	double listener_velocity[3];
	VX_HANDLE session_handle;
	double speaker_at_orientation[3];
	double speaker_left_orientation[3];
	double speaker_position[3];
	double speaker_up_orientation[3];
	double speaker_velocity[3];
};

struct vx_req_session_set_local_speaker_volume
{
	vx_req_base_t base;
};

struct vx_req_session_set_participant_mute_for_me
{
	vx_req_base_t base;
	int mute;
	char *participant_uri;
	VX_HANDLE session_handle;
};

struct vx_req_session_set_participant_volume_for_me
{
	vx_req_base_t base;
	char *participant_uri;
	VX_HANDLE session_handle;
	int volume;
};

struct vx_req_session_terminate
{
	vx_req_base_t base;
};

struct vx_req_sessiongroup_add_session
{
	vx_req_base_t base;
	int connect_audio;
	int connect_text;
	char *name;
	char *password;
	vx_password_hash_algorithm_t password_hash_algorithm;
	VX_HANDLE sessiongroup_handle;
	char *uri;
};

struct vx_req_sessiongroup_create
{
	vx_req_base_t base;
};

struct vx_req_sessiongroup_remove_session
{
	vx_req_base_t base;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
};

struct vx_req_sessiongroup_set_tx_session
{
	vx_req_base_t base;
	VX_HANDLE session_handle;
	VX_HANDLE sessiongroup_handle;
};

struct vx_req_sessiongroup_terminate
{
	vx_req_base_t base;
};


#endif
