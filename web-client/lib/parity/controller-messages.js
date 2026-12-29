// Byte-accurate SWG ObjControllerMessage envelope and MessageQueue* payload codecs.
// Ground truth: GameControllerMessage.h/.def, ObjectChannelMessages.h/.cpp,
// and native MessageQueue*Archive / pack / unpack definitions.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const OBJ_CONTROLLER_MESSAGE_OPCODE = opcode('ObjControllerMessage');

// GameControllerMessageFlags from GameControllerMessage.h.
export const CM_FLAGS = Object.freeze({
  NONE: 0x00000000,
  SEND: 0x00000001,
  RELIABLE: 0x00000002,
  SOURCE_REMOTE_SERVER: 0x00000004,
  DEST_AUTH_CLIENT: 0x00000008,
  DEST_PROXY_CLIENT: 0x00000010,
  DEST_AUTH_SERVER: 0x00000020,
  DEST_PROXY_SERVER: 0x00000040,
  DEST_SERVER: 0x00000080,
  SOURCE_REMOTE_CLIENT: 0x00000100,
  DEST_ALL_CLIENT: 0x00000018,
  DEST_ALL_SERVER: 0x00000060,
  DEST_ALL: 0x00000078,
  SOURCE_REMOTE: 0x00000104,
  DESTINATIONS: 0x000000f8,
});

// Exact GameControllerMessage enum values extracted from GameControllerMessage.def.
export const CM_CODES = Object.freeze({
  CM_nothing: 0,
  CM_cameraYaw: 1,
  CM_cameraPitch: 2,
  CM_movePlayer: 3,
  CM_toggleLight: 4,
  CM_uiChatCollapse: 5,
  CM_uiChatIconify: 6,
  CM_uiChatMaximize: 7,
  CM_uiChatTabEdit: 8,
  CM_uiChatTabKill: 9,
  CM_uiChatTabNew: 10,
  CM_uiChatTabNext: 11,
  CM_uiChatTabPrev: 12,
  CM_uiCombatAim: 13,
  CM_uiCombatAttack: 14,
  CM_uiCombatTarget: 15,
  CM_uiPosture0: 16,
  CM_uiPosture1: 17,
  CM_uiPosture2: 18,
  CM_uiAttitude0: 19,
  CM_uiAttitude1: 20,
  CM_uiAttitude2: 21,
  CM_uiAttitude3: 22,
  CM_uiAttitude4: 23,
  CM_uiConversationResponse0: 24,
  CM_uiConversationResponse1: 25,
  CM_uiConversationResponse2: 26,
  CM_uiConversationResponse3: 27,
  CM_uiConversationResponse4: 28,
  CM_uiConversationResponse5: 29,
  CM_uiConversationStart: 30,
  CM_uiConversationStop: 31,
  CM_uiDebugPrint: 32,
  CM_uiGameMenuActivate: 33,
  CM_uiInventoryClose: 34,
  CM_uiInventoryIconify: 35,
  CM_uiInventoryMaximize: 36,
  CM_uiMfdIconify: 37,
  CM_uiMfdMaximize: 38,
  CM_uiMfdNext: 39,
  CM_uiMfdPrev: 40,
  CM_uiMissionBrowser: 41,
  CM_uiMissionCreation: 42,
  CM_uiPointerToggleDown: 43,
  CM_uiPointerToggleUp: 44,
  CM_uiRadarIconify: 45,
  CM_uiRadarMaximize: 46,
  CM_uiRadarRangeDecrease: 47,
  CM_uiRadarRangeIncrease: 48,
  CM_uiRadarUpdate: 49,
  CM_uiSkills: 50,
  CM_uiDataStorage: 51,
  CM_uiStartChat: 52,
  CM_uiTargetsClearAll: 53,
  CM_uiTargetsClearSelected: 54,
  CM_uiTargetsIconify: 55,
  CM_uiTargetsNext: 56,
  CM_uiTargetsPeaceAttackToggle: 57,
  CM_uiTargetsPrev: 58,
  CM_uiToggleChatBubblesMinimized: 59,
  CM_uiToggleHud: 60,
  CM_uiToolbarPaneNext: 61,
  CM_uiToolbarPanePrev: 62,
  CM_uiToolbarSlot0: 63,
  CM_uiToolbarSlot1: 64,
  CM_uiToolbarSlot2: 65,
  CM_uiToolbarSlot3: 66,
  CM_uiToolbarSlot4: 67,
  CM_uiToolbarSlot5: 68,
  CM_uiToolbarSlot6: 69,
  CM_uiToolbarSlot7: 70,
  CM_uiToolbarSlot8: 71,
  CM_uiToolbarSlot9: 72,
  CM_uiToolbarSlot10: 73,
  CM_uiToolbarSlot11: 74,
  CM_uiPersistentMessageBrowser: 75,
  CM_uiChatRoomBrowser: 76,
  CM_uiWorkspaceFrameClose: 77,
  CM_uiWorkspaceFrameIconify: 78,
  CM_uiWorkspaceFrameMaximize: 79,
  CM_uiWorkspaceFrameNext: 80,
  CM_uiWorkspaceFramePrev: 81,
  CM_left: 82,
  CM_right: 83,
  CM_up: 84,
  CM_down: 85,
  CM_buttonDeprecated: 86,
  CM_yaw: 87,
  CM_pitch: 88,
  CM_roll: 89,
  CM_cameraYawMouse: 90,
  CM_cameraPitchMouse: 91,
  CM_cameraZoom: 92,
  CM_cameraLock: 93,
  CM_cameraReset: 94,
  CM_exit: 95,
  CM_cockpitCamera: 96,
  CM_chaseCamera: 97,
  CM_objectCamera: 98,
  CM_spinCamera: 99,
  CM_flybyCamera: 100,
  CM_trackCamera: 101,
  CM_increase: 102,
  CM_decrease: 103,
  CM_fullSpeed: 104,
  CM_fullStop: 105,
  CM_alt: 106,
  CM_shift: 107,
  CM_fireGun: 108,
  CM_toggleGun: 109,
  CM_cameraResetCursor: 110,
  CM_cycleTargets: 111,
  CM_netSpawn: 112,
  CM_netUpdateTransform: 113,
  CM_netFrag: 114,
  CM_netDeath: 115,
  CM_netShoot: 116,
  CM_netMove: 117,
  CM_netChat: 118,
  CM_netDisconnect: 119,
  CM_headCamera: 120,
  CM_toggleShipState: 121,
  CM_SetTransform: 122,
  CM_idle: 123,
  CM_walk: 124,
  CM_freeCamera: 125,
  CM_wear: 126,
  CM_setTransform: 127,
  CM_run: 128,
  CM_animationStateIdle: 129,
  CM_animationStateWalk: 130,
  CM_animationStateRun: 131,
  CM_setMemberData: 132,
  CM_applyDelta: 133,
  CM_swoopCamera: 134,
  CM_setYaw: 135,
  CM_turn: 136,
  CM_environmentPause: 137,
  CM_terrainShowLodBorderChunks: 138,
  CM_terrainFreeze: 139,
  CM_toggleEnvironment: 140,
  CM_toggleOcclusion: 141,
  CM_umbraExportFalse: 142,
  CM_umbraExportTrue: 143,
  CM_terrainToggleHeightBias: 144,
  CM_terrainShowLod: 145,
  CM_terrainMultithreaded: 146,
  CM_fillMode: 147,
  CM_buildingIncreaseDesiredLevel: 148,
  CM_buildingDecreaseDesiredLevel: 149,
  CM_pause: 150,
  CM_panorama: 151,
  CM_screenShot360: 152,
  CM_toggleRunOn: 153,
  CM_toggleRunOff: 154,
  CM_moveLongitudinal: 155,
  CM_moveLateral: 156,
  CM_toggleStrafe: 157,
  CM_cameraPivotYaw: 158,
  CM_cameraPivotPitch: 159,
  CM_cameraPivotTranslateX: 160,
  CM_cameraPivotTranslateY: 161,
  CM_cameraPivotZoom: 162,
  CM_cameraTranslateX: 163,
  CM_cameraTranslateY: 164,
  CM_cameraTranslateZ: 165,
  CM_freeChaseCamera: 166,
  CM_mouseWheel: 167,
  CM_cameraSmarts: 168,
  CM_cameraSmartsAbove4Meters: 169,
  CM_cameraSwoopIn: 170,
  CM_cameraDoorway: 171,
  CM_emote1: 172,
  CM_emote2: 173,
  CM_emote3: 174,
  CM_emote4: 175,
  CM_emote5: 176,
  CM_emote6: 177,
  CM_emote7: 178,
  CM_emote8: 179,
  CM_emote9: 180,
  CM_emote10: 181,
  CM_cycleRunAnimation: 182,
  CM_cycleRunAnimationBackward: 183,
  CM_cycleWalkAnimation: 184,
  CM_cycleWalkAnimationBackward: 185,
  CM_animationStateRun2: 186,
  CM_animationStateRun3: 187,
  CM_animationStateRun4: 188,
  CM_animationStateRun5: 189,
  CM_animationStateRun6: 190,
  CM_animationStateRun7: 191,
  CM_animationStateRun8: 192,
  CM_animationStateRun9: 193,
  CM_animationStateRun10: 194,
  CM_animationStateWalk2: 195,
  CM_animationStateWalk3: 196,
  CM_animationStateWalk4: 197,
  CM_animationStateWalk5: 198,
  CM_animationStateWalk6: 199,
  CM_animationStateWalk7: 200,
  CM_animationStateWalk8: 201,
  CM_animationStateWalk9: 202,
  CM_animationStateWalk10: 203,
  CM_combatAction: 204,
  CM_combatDamage: 205,
  CM_combatDamageList: 206,
  CM_warpPlayerToFreeCamera: 207,
  CM_resourceAdd: 208,
  CM_activateInstallation: 209,
  CM_resourcePoolAddHarvester: 210,
  CM_resourceSetInstalledEfficiency: 211,
  CM_installationHarvest: 212,
  CM_resourcePoolCollectResource: 213,
  CM_resourceFinishHarvest: 214,
  CM_deactivateInstallation: 215,
  CM_resourcePoolRemoveHarvester: 216,
  CM_resourcePoolDepleted: 217,
  CM_resourceTypeDepleted: 218,
  CM_resourceSpawnPool: 219,
  CM_resourceEmptyHopper: 220,
  CM_npcConversationStart: 221,
  CM_npcConversationStop: 222,
  CM_npcConversationMessage: 223,
  CM_npcConversationResponses: 224,
  CM_npcConversationSelect: 225,
  CM_transferItem: 226,
  CM_opponentInfo: 227,
  CM_debugPortalCamera: 228,
  CM_clientResourceHarvesterActivate: 229,
  CM_clientResourceHarvesterDeactivate: 230,
  CM_clientResourceHarvesterListen: 231,
  CM_clientResourceHarvesterStopListening: 232,
  CM_clientResourceHarvesterGetResourceData: 233,
  CM_clientResourceHarvesterResourceData: 234,
  CM_clientResourceHarvesterResourceSelect: 235,
  CM_clientResourceHarvesterSurvey: 236,
  CM_clientResourceHarvesterEmptyHopper: 237,
  CM_clientResourceHarvesterEmptyHopperResponse: 238,
  CM_clientObjectMenuRequest: 239,
  CM_clientObjectMenuSelect: 240,
  CM_netUpdateTransformWithParent: 241,
  CM_animationAction: 242,
  CM_spatialChatSend: 243,
  CM_spatialChatReceive: 244,
  CM_missionListRequest: 245,
  CM_missionListResponse: 246,
  CM_missionDetailsRequest: 247,
  CM_missionDetailsResponse: 248,
  CM_missionAcceptRequest: 249,
  CM_missionAcceptResponse: 250,
  CM_missionRemoveRequest: 251,
  CM_missionRemoveResponse: 252,
  CM_missionPostRequest: 253,
  CM_missionPostResponse: 254,
  CM_missionCreateRequest: 255,
  CM_missionCreateResponse: 256,
  CM_serverMissionAssign: 257,
  CM_draftSchematicsMessage: 258,
  CM_draftSlotsMessage: 259,
  CM_schematicAttribsMessage: 260,
  CM_ingredientsHopperMessage: 261,
  CM_experimentMessage: 262,
  CM_fillSchematicSlotMessage: 263,
  CM_emptySchematicSlotMessage: 264,
  CM_nextCraftingStage: 265,
  CM_createPrototype: 266,
  CM_createManfSchematic: 267,
  CM_craftingResult: 268,
  CM_nextStageReady: 269,
  CM_selectDraftSchematic: 270,
  CM_requestCraftingSession: 271,
  CM_cancelCraftingSession: 272,
  CM_restartCraftingSession: 273,
  CM_schematicCustomizationsMessage: 274,
  CM_experimentResult: 275,
  CM_getTokenForObject: 276,
  CM_secureTrade: 277,
  CM_commandQueueEnqueue: 278,
  CM_commandQueueRemove: 279,
  CM_commandQueueEnqueueFwd: 280,
  CM_commandQueueAlterWaitTimerFwd: 281,
  CM_commandQueueForceExecuteCommandFwd: 282,
  CM_pvpMessage: 283,
  CM_getWaypointForObject: 284,
  CM_uiPersistentMessageComposer: 285,
  CM_uiChatRooms: 286,
  CM_uiSkillCommands: 287,
  CM_uiCharacterSheet: 288,
  CM_cameraPathNormal: 289,
  CM_cameraPathAddWaypoint: 290,
  CM_cameraPathPlayback: 291,
  CM_cameraPathDeleteLastWaypoint: 292,
  CM_scriptTrigger: 293,
  CM_clientLookAtTarget: 294,
  CM_combatAimToClient: 295,
  CM_vtuneResume: 296,
  CM_vtunePause: 297,
  CM_vtuneCounter: 298,
  CM_synchronizeScriptVars: 299,
  CM_clientMoodChange: 300,
  CM_transferObjectToCell: 301,
  CM_socialReceive: 302,
  CM_socialSend: 303,
  CM_uiChatTab: 304,
  CM_setPosture: 305,
  CM_uiClientSocial: 306,
  CM_uiClientMood: 307,
  CM_combatSpam: 308,
  CM_uiCycleTargetInward: 309,
  CM_uiCycleTargetOutward: 310,
  CM_uiCycleTargetNext: 311,
  CM_uiCycleTargetPrev: 312,
  CM_attachScript: 313,
  CM_detachScript: 314,
  CM_sitOnObject: 315,
  CM_uiCombatQueueCollapse: 316,
  CM_uiCombatQueueExpand: 317,
  CM_teleport: 318,
  CM_teleportAck: 319,
  CM_weaponRangesMessage: 320,
  CM_uiMissionDetails: 321,
  CM_missionAbort: 322,
  CM_setBuildingCityId: 323,
  CM_clientCommandParser: 324,
  CM_debugKeyContext1: 325,
  CM_objectMenuRequest: 326,
  CM_objectMenuResponse: 327,
  CM_setState: 328,
  CM_setAttribute: 329,
  CM_setMaxAttribute: 330,
  CM_setMentalState: 331,
  CM_setMentalStateToward: 332,
  CM_setCover: 333,
  CM_setMentalStateTowardClampBehavior: 334,
  CM_setMaxMentalState: 335,
  CM_setMentalStateDecay: 336,
  CM_setLocomotion: 337,
  CM_setAutoAttack: 338,
  CM_setOwnerId: 339,
  CM_setMaxHitPoints: 340,
  CM_setVisible: 341,
  CM_setInvulnerable: 342,
  CM_setCombatAttitude: 343,
  CM_addPlayerToSpawnQueue: 344,
  CM_removePlayerFromSpawnQueue: 345,
  CM_setCustomizationData: 346,
  CM_groupSetName: 347,
  CM_groupAddMember: 348,
  CM_groupRemoveMember: 349,
  CM_groupDisband: 350,
  CM_setGroupInviter: 351,
  CM_setPerformanceType: 352,
  CM_setPerformanceListenTarget: 353,
  CM_setPerformanceWatchTarget: 354,
  CM_uiSurvey: 355,
  CM_setPerformanceStartTime: 356,
  CM_forwardNpcConversationMessage: 357,
  CM_musicFlourish: 358,
  CM_commandQueueAdd: 359,
  CM_addNpcConversationResponse: 360,
  CM_removeNpcConversationResponse: 361,
  CM_sendNpcConversationResponses: 362,
  CM_playerResponseToNpcConversation: 363,
  CM_scriptTransferMoney: 364,
  CM_groupMakeLeader: 365,
  CM_persistObject: 366,
  CM_setCacheVersion: 367,
  CM_setObjectName: 368,
  CM_setObjectNameStringId: 369,
  CM_teleportObject: 370,
  CM_updatePositionOnPlanetServer: 371,
  CM_setPlayerControlled: 372,
  CM_customize: 373,
  CM_permanentlyDestroy: 374,
  CM_transferAuthority: 375,
  CM_addLocationTarget: 376,
  CM_removeLocationTarget: 377,
  CM_addLocationExitTarget: 378,
  CM_removeLocationExitTarget: 379,
  CM_setBuildingIsPublic: 380,
  CM_setInCombat: 381,
  CM_addAim: 382,
  CM_clearAims: 383,
  CM_alterHitPoints: 384,
  CM_addResource: 385,
  CM_setCombatTarget: 386,
  CM_removeCombatTarget: 387,
  CM_setCraftedId: 388,
  CM_startCraftingSession: 389,
  CM_stopCraftingSession: 390,
  CM_addIngredientToHopper: 391,
  CM_removeIngredientFromHopper: 392,
  CM_addObjectToOutputSlot: 393,
  CM_setCraftingManufactureSchematic: 394,
  CM_clearCraftingManufactureSchematic: 395,
  CM_setCraftingPrototype: 396,
  CM_clearCraftingPrototype: 397,
  CM_setVisibleComponents: 398,
  CM_setIsShield: 399,
  CM_resourcePoolDeductResource: 400,
  CM_debugKeyContext2: 401,
  CM_setAmmo: 402,
  CM_addAllowed: 403,
  CM_removeAllowed: 404,
  CM_addBanned: 405,
  CM_removeBanned: 406,
  CM_setDefaultWeapon: 407,
  CM_setModValue: 408,
  CM_grantCommand: 409,
  CM_grantExperiencePoints: 410,
  CM_grantSkill: 411,
  CM_revokeCommand: 412,
  CM_revokeSkill: 413,
  CM_alterAttribute: 414,
  CM_addAttributeModifier: 415,
  CM_removeAttributeModifiers: 416,
  CM_removeAllAttributeModifiers: 417,
  CM_applyDamageToArmor: 418,
  CM_setCombatTargets: 419,
  CM_setCurrentWeapon: 420,
  CM_setGroup: 421,
  CM_setMood: 422,
  CM_setIncapacitated: 423,
  CM_setSayMode: 424,
  CM_setAnimationMood: 425,
  CM_setScaleFactor: 426,
  CM_setShockWounds: 427,
  CM_setLookAtTarget: 428,
  CM_setMovementStationary: 429,
  CM_setMovementWalk: 430,
  CM_setMovementRun: 431,
  CM_setSlopeModAngle: 432,
  CM_setSlopeModPercent: 433,
  CM_setWaterModPercent: 434,
  CM_setMovementPercent: 435,
  CM_setTurnPercent: 436,
  CM_setAccelPercent: 437,
  CM_planetAddTravelPoint: 438,
  CM_planetRemoveTravelPoint: 439,
  CM_planetTravelPointNamesRequest: 440,
  CM_planetTravelPointNamesResponse: 441,
  CM_factoryAddObject: 442,
  CM_addSchematic: 443,
  CM_manufactureInstallationCreateObject: 444,
  CM_showFlyText: 445,
  CM_nextCraftingStageResult: 446,
  CM_draftSlotsQueryResponse: 447,
  CM_setBattlefieldParticipant: 448,
  CM_clearBattlefieldParticipants: 449,
  CM_craftingSessionEnded: 450,
  CM_setIntDynamicVariable: 451,
  CM_setIntArrayDynamicVariable: 452,
  CM_setFloatDynamicVariable: 453,
  CM_setFloatArrayDynamicVariable: 454,
  CM_setStringDynamicVariable: 455,
  CM_setStringArrayDynamicVariable: 456,
  CM_setObjIdDynamicVariable: 457,
  CM_setObjIdArrayDynamicVariable: 458,
  CM_setLocationDynamicVariable: 459,
  CM_setStringIdDynamicVariable: 460,
  CM_setStringIdArrayDynamicVariable: 461,
  CM_copyDynamicVariable: 462,
  CM_copyDynamicVariableToSubList: 463,
  CM_addNestedObjVarList: 464,
  CM_removeObjVarItem: 465,
  CM_eraseObjVarListEntries: 466,
  CM_setObjVarItemVar: 467,
  CM_guildCreate: 468,
  CM_guildRemoveMember: 469,
  CM_guildSetMemberProfessionInfo: 470,
  CM_guildRemoveEnemy: 471,
  CM_guildSetEnemy: 472,
  CM_guildDisband: 473,
  CM_guildSetLeader: 474,
  CM_biographyRetrieved: 475,
  CM_setLocationArrayDynamicVariable: 476,
  CM_guildSetName: 477,
  CM_guildSetAbbrev: 478,
  CM_replaceMe1: 479,
  CM_replaceMe2: 480,
  CM_replaceMe3: 481,
  CM_replaceMe4: 482,
  CM_replaceMe5: 483,
  CM_replaceMe6: 484,
  CM_replaceMe7: 485,
  CM_replaceMe8: 486,
  CM_characterMatchRetrieved: 487,
  CM_initDecay: 488,
  CM_setDecay: 489,
  CM_setVolume: 490,
  CM_setMasterId: 491,
  CM_setCreatorId: 492,
  CM_setCreatorName: 493,
  CM_setCreatorXp: 494,
  CM_setCreatorXpType: 495,
  CM_setCraftedType: 496,
  CM_radarZoom: 497,
  CM_autoRun: 498,
  CM_radarMap: 499,
  CM_setForcePower: 500,
  CM_setMaxForcePower: 501,
  CM_setWeather: 502,
  CM_addJedi: 503,
  CM_removeJedi: 504,
  CM_updateJedi: 505,
  CM_requestJediBounty: 506,
  CM_removeJediBounty: 507,
  CM_startingLocations: 508,
  CM_startingLocationSelectionResult: 509,
  CM_synchronizeScriptVarDeltas: 510,
  CM_mouseWalkStart: 511,
  CM_mouseWalk: 512,
  CM_cancelAutoRun: 513,
  CM_directDamage: 514,
  CM_setMovementScale: 515,
  CM_setAccelScale: 516,
  CM_disconnect: 517,
  CM_teleportNextFrame: 518,
  CM_resourceWeights: 519,
  CM_serverAddPlanetMapLocation: 520,
  CM_serverRemovePlanetMapLocation: 521,
  CM_setCondition: 522,
  CM_clearCondition: 523,
  CM_setHouse: 524,
  CM_setGroupMemberDifficulty: 525,
  CM_setDifficulty: 526,
  CM_grantOfflineXp: 527,
  CM_cityCreate: 528,
  CM_citySetName: 529,
  CM_cityRemove: 530,
  CM_citySetCitizen: 531,
  CM_cityRemoveCitizen: 532,
  CM_citySetStructure: 533,
  CM_cityRemoveStructure: 534,
  CM_setForceRegenRate: 535,
  CM_updateJediLocation: 536,
  CM_setJediOffline: 537,
  CM_creatureSetBaseWalkSpeed: 538,
  CM_creatureSetBaseRunSpeed: 539,
  CM_emergencyDismountForRider: 540,
  CM_detachRiderForMount: 541,
  CM_setDecayTime: 542,
  CM_clearDecayTime: 543,
  CM_citySetCityHall: 544,
  CM_citySetLocation: 545,
  CM_citySetRadius: 546,
  CM_citySetLeader: 547,
  CM_citySetIncomeTax: 548,
  CM_citySetPropertyTax: 549,
  CM_citySetSalesTax: 550,
  CM_citySetTravelInfo: 551,
  CM_citySetCloneInfo: 552,
  CM_modData: 553,
  CM_cancelMod: 554,
  CM_objectMenuDirty: 555,
  CM_attributesDirty: 556,
  CM_setTransformDynamicVariable: 557,
  CM_setTransformArrayDynamicVariable: 558,
  CM_setVectorDynamicVariable: 559,
  CM_setVectorArrayDynamicVariable: 560,
  CM_aiSetMovement: 561,
  CM_aiSetMovementWalk: 562,
  CM_updateJediBounties: 563,
  CM_setAppearanceFromObjectTemplate: 564,
  CM_aiSetMovementRun: 565,
  CM_applyWound: 566,
  CM_setWound: 567,
  CM_imageDesignerChange: 568,
  CM_imageDesignerCancel: 569,
  CM_imageDesignerStart: 570,
  CM_setJediState: 571,
  CM_updateJediState: 572,
  CM_makeDead: 573,
  CM_updateJediSpentJediSkillPoints: 574,
  CM_updateJediScriptData: 575,
  CM_removeJediScriptData: 576,
  CM_removeAllJediBounties: 577,
  CM_updateJediFaction: 578,
  CM_setCurrentQuest: 579,
  CM_setRegenRate: 580,
  CM_updateObserversCount: 581,
  CM_hideFromClient: 582,
  CM_setHibernationDelay: 583,
  CM_setAttackableOverride: 584,
  CM_modifyCurrentGcwPoints: 585,
  CM_modifyCurrentGcwRating: 586,
  CM_modifyCurrentPvpKills: 587,
  CM_modifyLifetimeGcwPoints: 588,
  CM_modifyMaxGcwImperialRating: 589,
  CM_modifyMaxGcwRebelRating: 590,
  CM_modifyLifetimePvpKills: 591,
  CM_modifyNextGcwRatingCalcTime: 592,
  CM_cancelMessageTo: 593,
  CM_clearSessionActivity: 594,
  CM_addSessionActivity: 595,
  CM_addPassiveReveal: 596,
  CM_removePassiveReveal: 597,
  CM_removeAllPassiveReveal: 598,
  CM_modifyHologramType: 599,
  CM_modifyVisibleOnMapAndRadar: 600,
  CM_setCoverVisibility: 601,
  CM_buffBuilderChange: 602,
  CM_buffBuilderCancel: 603,
  CM_buffBuilderStart: 604,
  CM_incubatorStart: 605,
  CM_incubatorCommit: 606,
  CM_incubatorCancel: 607,
  CM_modifyCollectionSlotValue: 608,
  CM_removeCollection: 609,
  CM_adjustLotCount: 610,
  CM_squelch: 611,
  CM_unsquelch: 612,
  CM_setPriviledgedTitle: 613,
  CM_collectionRequestServerFirst: 614,
  CM_collectionRevokeServerFirst: 615,
  CM_addHateOverTime: 616,
  CM_setConnectedCharacterLfgData: 617,
  CM_removeConnectedCharacterData: 618,
  CM_setConnectedCharacterGroupData: 619,
  CM_setConnectedCharacterPlanetData: 620,
  CM_setConnectedCharacterBiographyData: 621,
  CM_removeConnectedCharacterBiographyData: 622,
  CM_setGroupMemberProfession: 623,
  CM_setConnectedCharacterLevelData: 624,
  CM_setConnectedCharacterProfessionData: 625,
  CM_setConnectedCharacterAnonymousData: 626,
  CM_setConnectedCharacterInterestsData: 627,
  CM_setConnectedCharacterRegionData: 628,
  CM_setGroupPickupTimer: 629,
  CM_setGroupPickupLocation: 630,
  CM_setConnectedCharacterDisplayLocationInSearchResultsData: 631,
  CM_setConnectedCharacterPlayerCityData: 632,
  CM_addUniverseEvent: 633,
  CM_removeUniverseEvent: 634,
  CM_setConnectedCharacterSearchableByCtsSourceGalaxyData: 635,
  CM_forceHateTarget: 636,
  CM_addUserToAccessList: 637,
  CM_removeUserFromAccessList: 638,
  CM_clearUserAccessList: 639,
  CM_guildUpdateGuildWarKillTrackingData: 640,
  CM_guildSetGuildElectionEndTime: 641,
  CM_guildAddMemberRank: 642,
  CM_guildRemoveMemberRank: 643,
  CM_guildAddCreatorMember: 644,
  CM_guildAddSponsorMember: 645,
  CM_guildSetMemberPermission: 646,
  CM_guildSetMemberTitle: 647,
  CM_guildSetMemberAllegiance: 648,
  CM_guildSetMemberPermissionAndAllegiance: 649,
  CM_guildSetMemberNameAndPermission: 650,
  CM_citySetCreationTime: 651,
  CM_adjustGcwImperialScore: 652,
  CM_adjustGcwRebelScore: 653,
  CM_citySetCitizenProfessionInfo: 654,
  CM_citySetCitizenAddRank: 655,
  CM_citySetCitizenRemoveRank: 656,
  CM_citySetCitizenTitle: 657,
  CM_adjustPgcRating: 658,
  CM_adjustPgcRatingData: 659,
  CM_setPgcRatingData: 660,
  CM_fixPgcChroniclerName: 661,
  CM_citySetFaction: 662,
  CM_guildSetGuildFaction: 663,
  CM_guildSetGuildGcwDefenderRegion: 664,
  CM_citySetGcwDefenderRegion: 665,
  CM_formDataForEdit: 1000,
  CM_shipDynamicsYaw: 1001,
  CM_shipDynamicsPitch: 1002,
  CM_shipDynamicsRoll: 1003,
  CM_shipFireWeaponAll: 1004,
  CM_shipFireWeapon0: 1005,
  CM_shipFireWeapon1: 1006,
  CM_shipFireWeapon2: 1007,
  CM_shipFireWeapon3: 1008,
  CM_shipFireWeapon4: 1009,
  CM_shipFireWeapon5: 1010,
  CM_shipFireWeapon6: 1011,
  CM_shipFireWeapon7: 1012,
  CM_shipDamageMessage: 1013,
  CM_serverAsteroidDebugData: 1014,
  CM_commPlayer: 1015,
  CM_lightningHitShip: 1016,
  CM_environmentHitShip: 1017,
  CM_clientLookAtTargetComponent: 1018,
  CM_uiCycleComponentTargetForward: 1019,
  CM_uiCycleComponentTargetBackward: 1020,
  CM_updateShipOnCollision: 1021,
  CM_aboutToHyperspace: 1022,
  CM_playerTransitioningOut: 1023,
  CM_playerTransitioningIn: 1024,
  CM_uiPlayEffect: 1025,
  CM_shipThrottleChangeStart: 1026,
  CM_shipThrottleChange: 1027,
  CM_shipThrottleSetSlider: 1028,
  CM_yawButton: 1029,
  CM_pitchButton: 1030,
  CM_rollButton: 1031,
  CM_shipThrottleSetAxis: 1032,
  CM_spaceTargetClosestShip: 1033,
  CM_spaceTargetClosestCapShip: 1034,
  CM_spaceTargetUnderReticle: 1035,
  CM_spaceTargetNextFriendly: 1036,
  CM_spaceTargetPreviousFriendly: 1037,
  CM_spaceTargetNextEnemy: 1038,
  CM_spaceTargetPreviousEnemy: 1039,
  CM_setGroupShipForMember: 1040,
  CM_setGroupShipFormationSlotForMember: 1041,
  CM_addIgnoreIntersect: 1042,
  CM_removeIgnoreIntersect: 1043,
  CM_spaceTargetNextOnScreenUnderVariableReticle: 1044,
  CM_spaceTargetPreviousOnScreenUnderVariableReticle: 1045,
  CM_spaceTargetClosestPlayerShip: 1046,
  CM_spaceTargetClosestNPCShip: 1047,
  CM_joystickPovDirection: 1048,
  CM_joystickPovCenter: 1049,
  CM_addGroupPOBShipAndOwner: 1050,
  CM_removeGroupPOBShip: 1051,
  CM_spaceTerminalRequest: 1052,
  CM_spaceTerminalResponse: 1053,
  CM_setThrottlePosition: 1054,
  CM_spaceTargetLastEnemyThatShotPlayer: 1055,
  CM_spaceTargetClosestEnemy: 1056,
  CM_spaceTargetClosestEnemyPlayer: 1057,
  CM_spaceTargetClosestFriend: 1058,
  CM_spaceTargetClosestFriendPlayer: 1059,
  CM_spaceTargetNextFriendlyPlayer: 1060,
  CM_spaceTargetPreviousFriendlyPlayer: 1061,
  CM_spaceTargetNextEnemyPlayer: 1062,
  CM_spaceTargetPreviousEnemyPlayer: 1063,
  CM_spaceTargetGroupLeader: 1064,
  CM_spaceTargetNextGroupMember: 1065,
  CM_spaceTargetPreviousGroupMember: 1066,
  CM_swapRollYawAxes: 1067,
  CM_rearView: 1068,
  CM_hyperspaceOrientShipToPointAndLockPlayerInput: 1069,
  CM_lockPlayerShipInputOnClient: 1070,
  CM_unlockPlayerShipInputOnClient: 1071,
  CM_spaceTargetNext: 1072,
  CM_spaceTargetPrevious: 1073,
  CM_setSpecialAbility: 1074,
  CM_spaceShipHit: 1075,
  CM_shipThrottleDeltaAxis: 1076,
  CM_shipThrottleDeltaSlider: 1077,
  CM_droidCommandProgramming: 1078,
  CM_inviteOtherGroupMembersToLaunchIntoSpace: 1079,
  CM_askGroupMemberToLaunchIntoSpace: 1080,
  CM_groupMemberInvitationToLaunchIntoSpaceResponse: 1081,
  CM_relayGroupMemberInvitationToLaunchAnswer: 1082,
  CM_groupMakeLootMaster: 1083,
  CM_groupSetLootRule: 1084,
  CM_groupOpenLotteryWindowOnClient: 1085,
  CM_groupCloseLotteryWindowOnClient: 1086,
  CM_groupLotteryWindowHeartbeat: 1087,
  CM_groupLotteryWindowCloseResults: 1088,
  CM_questTaskCounterData: 1089,
  CM_pushCreature: 1090,
  CM_setBioLink: 1091,
  CM_questTaskTimerData: 1092,
  CM_slowDownEffect: 1093,
  CM_removeSlowDownEffect: 1094,
  CM_removeSlowDownEffectProxy: 1095,
  CM_commandTimer: 1096,
  CM_addHate: 1097,
  CM_setHate: 1098,
  CM_removeHateTarget: 1099,
  CM_clearHateList: 1100,
  CM_changeRoleIconChoice: 1101,
  CM_aiSetCreatureName: 1102,
  CM_aiCreatureState: 1103,
  CM_aiSetHomeLocation: 1104,
  CM_setLevel: 1105,
  CM_recalculateLevel: 1106,
  CM_aiSetFrozen: 1107,
  CM_aiSetRetreating: 1108,
  CM_aiSetLogging: 1109,
  CM_aiEquipPrimaryWeapon: 1110,
  CM_aiEquipSecondaryWeapon: 1111,
  CM_aiUnEquipWeapons: 1112,
  CM_aiMarkCombatStartLocation: 1113,
  CM_showCombatText: 1114,
  CM_setCurrentWorkingSkill: 1115,
  CM_setProfessionTemplate: 1116,
  CM_resetHateTimer: 1117,
  CM_autoExpireHateListTargetEnabled: 1118,
  CM_shipStopFiring: 1200,
  CM_cyberneticsOpen: 1201,
  CM_cyberneticsChangeRequest: 1202,
  CM_cyberneticsChangeRequestToNPC: 1203,
  CM_spaceMiningSaleOpen: 1204,
  CM_detachAllRidersForMount: 1205,
  CM_spaceMiningSaleSellResource: 1206,
  CM_requestActivateQuest: 1207,
  CM_requestCompleteQuest: 1208,
  CM_removeAllAllowed: 1209,
  CM_removeAllBanned: 1210,
  CM_staticLootItemData: 1211,
  CM_showLootBox: 1212,
  CM_questTaskLocationData: 1213,
  CM_forceActivateQuest: 1214,
  CM_jump: 1215,
  CM_primaryAttack: 1216,
  CM_secondaryAttack: 1217,
  CM_primaryAction: 1218,
  CM_primaryActionAndAttack: 1219,
  CM_setIntendedTarget: 1220,
  CM_clientIntendedTarget: 1221,
  CM_toggleAutoAim: 1222,
  CM_toggleRepeatPrimaryAttack: 1223,
  CM_setIntendedAndSummonRadialMenu: 1224,
  CM_customizeFinished: 1225,
  CM_openCustomizationWindow: 1226,
  CM_incrementKillMeter: 1227,
  CM_untargetOnly: 1228,
  CM_petToolbarSlot0: 1229,
  CM_petToolbarSlot1: 1230,
  CM_petToolbarSlot2: 1231,
  CM_petToolbarSlot3: 1232,
  CM_petToolbarSlot4: 1233,
  CM_petToolbarSlot5: 1234,
  CM_petToolbarSlot6: 1235,
  CM_petToolbarSlot7: 1236,
  CM_petToolbarSlot8: 1237,
  CM_removeAllAttributeAndSkillmodModifiers: 1238,
  CM_addBuff: 1239,
  CM_removeBuff: 1240,
  CM_clientMinigameOpen: 1241,
  CM_clientMinigameClose: 1242,
  CM_clientMinigameResult: 1243,
  CM_createSaga: 1244,
  CM_openRatingWindow: 1245,
  CM_ratingFinished: 1246,
  CM_abandonPlayerQuest: 1247,
  CM_openRecipe: 1248,
  CM_addObjectEffect: 1249,
  CM_removeObjectEffect: 1250,
  CM_removeAllObjectEffect: 1251,
  CM_COUNT: 1252,
});

// Reverse lookup map (integer code -> exact CM_* name). Excludes CM_COUNT sentinel.
export const CM_NAMES = Object.freeze(
  Object.fromEntries(
    Object.entries(CM_CODES)
      .filter(([name]) => name !== 'CM_COUNT')
      .map(([name, code]) => [code, name]),
  ),
);

export const COMBAT_SPAM_DATA_TYPE = Object.freeze({
  ATTACK_DATA_WEAPON_OBJECT: 0,
  ATTACK_DATA_WEAPON_NAME: 1,
  MESSAGE_DATA: 2,
});

export const SECURE_TRADE_MESSAGE_ID = Object.freeze({
  TMI_RequestTrade: 0,
  TMI_TradeRequested: 1,
  TMI_AcceptTrade: 2,
  TMI_DeniedTrade: 3,
  TMI_DeniedPlayerBusy: 4,
  TMI_DeniedPlayerUnreachable: 5,
  TMI_RequestTradeReversed: 6,
  TMI_LastTradeMessageId: 7,
});

export const SOCIAL_FLAGS = Object.freeze({
  F_animationOk: 0x01,
  F_textOk: 0x02,
});

export const OBJECT_MENU_FLAGS = Object.freeze({
  F_enabled: 0x01,
  F_serverNotify: 0x02,
  F_outOfRange: 0x04,
});

export const BUFF_BUILDER_ORIGIN = Object.freeze({
  O_BUFFER: 0,
  O_RECIPIENT: 1,
  O_SERVER: 2,
  O_UNKNOWN: 3,
});

export const COMMAND_TIMER_FLAGS = Object.freeze({
  F_warmup: 0,
  F_execute: 1,
  F_cooldown: 2,
  F_failed: 3,
  F_failedRetry: 4,
  F_cooldown2: 5,
  F_MAX: 6,
});

const COMMAND_TIMER_VALID_MASK = (1 << COMMAND_TIMER_FLAGS.F_MAX) - 1;

const COMMAND_TIMER_FLAG_NAMES = Object.freeze([
  'warmup',
  'execute',
  'cooldown',
  'failed',
  'failedRetry',
  'cooldown2',
]);

const MAX_LIST_LEN = 1024;
const NULL_COOLDOWN_GROUP = -1;

// ---------------------------------------------------------------------------
// Low-level Archive read/write helpers (matching Archive.h / *Archive.cpp)

function toReader(readerOrBuf) {
  if (readerOrBuf instanceof Reader) return readerOrBuf;
  try {
    return new Reader(asBytes(readerOrBuf));
  } catch {
    throw new LoginError('protocol');
  }
}

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function isWellFormedString(s) {
  return typeof s.isWellFormed === 'function' ? s.isWellFormed() : !LONE_SURROGATE_RE.test(s);
}

function readWide(r) {
  const s = r.wide();
  if (!isWellFormedString(s)) throw new LoginError('protocol');
  return s;
}

function readBool(r) {
  const b = r.byte();
  if (b > 1) throw new LoginError('protocol');
  return b === 1;
}

function readVec3(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function readQuat(r) {
  return { x: r.float(), y: r.float(), z: r.float(), w: r.float() };
}

function readTransform(r) {
  return { quaternion: readQuat(r), position: readVec3(r) };
}

function readStringId(r) {
  const table = r.text();
  const tableIndex = r.u32();
  const text = r.text();
  return { table, tableIndex, text };
}

function readLocation(r) {
  return {
    coordinates: readVec3(r),
    cell: r.id(),
    sceneIdCrc: r.u32(),
  };
}

function checkInt(n, min = -2147483648, max = 2147483647) {
  if (!Number.isInteger(n) || n < min || n > max) throw new LoginError('invalidMessage');
  return n;
}

function checkFloat(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isFinite(Math.fround(n))) {
    throw new LoginError('invalidMessage');
  }
  return n;
}

function checkId(v) {
  let big;
  if (typeof v === 'bigint') {
    big = v;
  } else if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new LoginError('invalidMessage');
    big = BigInt(v);
  } else if (typeof v === 'string' && /^-?\d{1,20}$/.test(v)) {
    big = BigInt(v);
  } else {
    throw new LoginError('invalidMessage');
  }
  if (big < -9223372036854775808n || big > 9223372036854775807n) {
    throw new LoginError('invalidMessage');
  }
  return big;
}

function checkString(s) {
  if (typeof s !== 'string') throw new LoginError('invalidMessage');
  return s;
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalidMessage');
  }
  return msg;
}

class Writer {
  parts = [];
  u8(n) {
    checkInt(n, 0, 255);
    this.parts.push(encU8(n));
    return this;
  }
  bool(v) {
    if (typeof v !== 'boolean') throw new LoginError('invalidMessage');
    this.parts.push(encU8(v ? 1 : 0));
    return this;
  }
  u16(n) {
    checkInt(n, 0, 65535);
    this.parts.push(encU16LE(n));
    return this;
  }
  u32(n) {
    checkInt(n, 0, 0xffffffff);
    this.parts.push(encU32LE(n));
    return this;
  }
  i32(n) {
    checkInt(n, -2147483648, 2147483647);
    this.parts.push(encI32LE(n));
    return this;
  }
  f32(n) {
    checkFloat(n);
    if (!Number.isFinite(Math.fround(n))) throw new LoginError('invalidMessage');
    this.parts.push(encF32LE(n));
    return this;
  }
  id(v) {
    this.parts.push(encI64LE(checkId(v)));
    return this;
  }
  text(s) {
    checkString(s);
    if (!isWellFormedString(s)) throw new LoginError('invalidMessage');
    const buf = writeUtf8(s);
    if (buf.length < 65535) {
      this.u16(buf.length);
    } else {
      this.u16(65535);
      this.u32(buf.length);
    }
    this.parts.push(buf);
    return this;
  }
  wide(s) {
    checkString(s);
    if (!isWellFormedString(s)) throw new LoginError('invalidMessage');
    const buf = writeUtf16LE(s);
    this.u32(s.length);
    this.parts.push(buf);
    return this;
  }
  vec3(v) {
    if (!v || typeof v !== 'object') throw new LoginError('invalidMessage');
    return this.f32(v.x).f32(v.y).f32(v.z);
  }
  quat(q) {
    if (!q || typeof q !== 'object') throw new LoginError('invalidMessage');
    return this.f32(q.x).f32(q.y).f32(q.z).f32(q.w);
  }
  transform(t) {
    if (!t || typeof t !== 'object') throw new LoginError('invalidMessage');
    return this.quat(t.quaternion).vec3(t.position);
  }
  stringId(sid) {
    if (sid !== undefined && sid !== null && (typeof sid !== 'object' || Array.isArray(sid))) {
      throw new LoginError('invalidMessage');
    }
    const s = sid ?? { table: '', tableIndex: 0, text: '' };
    return this.text(s.table ?? '').u32(s.tableIndex ?? 0).text(s.text ?? '');
  }
  location(loc) {
    if (!loc || typeof loc !== 'object') throw new LoginError('invalidMessage');
    return this.vec3(loc.coordinates).id(loc.cell).u32(loc.sceneIdCrc);
  }
  build() {
    return concatBytes(this.parts);
  }
}

function resolveCode(code) {
  if (typeof code === 'number' && Number.isInteger(code)) return code;
  if (typeof code === 'string' && Object.hasOwn(CM_CODES, code)) return CM_CODES[code];
  throw new LoginError('protocol');
}

// ---------------------------------------------------------------------------
// Individual MessageQueue* payload codecs (22 layouts, 27 CM_* codes)

// CM_netUpdateTransform (113) - MessageQueueDataTransform.cpp
export function decodeDataTransform(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    syncStamp: r.u32(),
    sequenceNumber: r.int(),
    transform: readTransform(r),
    speed: r.float(),
    lookAtYaw: r.float(),
    useLookAtYaw: readBool(r),
  };
}
export function encodeDataTransform(msg) {
  requireObject(msg);
  return new Writer()
    .u32(msg.syncStamp)
    .i32(msg.sequenceNumber)
    .transform(msg.transform)
    .f32(msg.speed)
    .f32(msg.lookAtYaw)
    .bool(msg.useLookAtYaw)
    .build();
}

// CM_netUpdateTransformWithParent (241) - MessageQueueDataTransformWithParent.cpp
export function decodeDataTransformWithParent(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    syncStamp: r.u32(),
    sequenceNumber: r.int(),
    parent: r.id(),
    transform: readTransform(r),
    speed: r.float(),
    lookAtYaw: r.float(),
    useLookAtYaw: readBool(r),
  };
}
export function encodeDataTransformWithParent(msg) {
  requireObject(msg);
  return new Writer()
    .u32(msg.syncStamp)
    .i32(msg.sequenceNumber)
    .id(msg.parent)
    .transform(msg.transform)
    .f32(msg.speed)
    .f32(msg.lookAtYaw)
    .bool(msg.useLookAtYaw)
    .build();
}

// CM_clientResourceHarvesterEmptyHopper (237) - MessageQueueResourceEmptyHopperArchive.cpp
export function decodeResourceEmptyHopper(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    playerId: r.id(),
    harvesterId: r.id(),
    resourceId: r.id(),
    amount: r.int(),
    discard: readBool(r),
    sequenceId: r.byte(),
  };
}
export function encodeResourceEmptyHopper(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.playerId)
    .id(msg.harvesterId)
    .id(msg.resourceId)
    .i32(msg.amount)
    .bool(msg.discard)
    .u8(msg.sequenceId)
    .build();
}

// CM_spatialChatSend (243) / CM_spatialChatReceive (244) - MessageQueueSpatialChatArchive.cpp
export function decodeSpatialChat(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    sourceId: r.id(),
    targetId: r.id(),
    text: readWide(r),
    flags: r.u32(),
    volume: r.u16(),
    chatType: r.u16(),
    moodType: r.u16(),
    language: r.byte(),
    outOfBand: readWide(r),
    sourceName: readWide(r),
  };
}
export function encodeSpatialChat(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.sourceId)
    .id(msg.targetId)
    .wide(msg.text)
    .u32(msg.flags)
    .u16(msg.volume)
    .u16(msg.chatType)
    .u16(msg.moodType)
    .u8(msg.language)
    .wide(msg.outOfBand ?? '')
    .wide(msg.sourceName ?? '')
    .build();
}

// CM_missionListRequest (245) - MessageQueueMissionListRequest.cpp
export function decodeMissionListRequest(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    flags: r.byte(),
    sequenceId: r.byte(),
    terminalId: r.id(),
  };
}
export function encodeMissionListRequest(msg) {
  requireObject(msg);
  return new Writer()
    .u8(msg.flags)
    .u8(msg.sequenceId)
    .id(msg.terminalId)
    .build();
}

// CM_missionDetailsRequest (247) - MessageQueueMissionDetailsRequest.cpp
export function decodeMissionDetailsRequest(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    missionData: r.id(),
    terminalId: r.id(),
    sequenceId: r.byte(),
  };
}
export function encodeMissionDetailsRequest(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.missionData)
    .id(msg.terminalId)
    .u8(msg.sequenceId)
    .build();
}

// CM_secureTrade (277) - MessageQueueSecureTrade.cpp
export function decodeSecureTrade(readerOrBuf) {
  const r = toReader(readerOrBuf);
  const tradeMessageId = r.int();
  if (tradeMessageId < 0 || tradeMessageId >= 7) throw new LoginError('protocol');
  return {
    tradeMessageId,
    initiator: r.id(),
    recipient: r.id(),
  };
}
export function encodeSecureTrade(msg) {
  requireObject(msg);
  checkInt(msg.tradeMessageId, 0, 6);
  return new Writer()
    .i32(msg.tradeMessageId)
    .id(msg.initiator)
    .id(msg.recipient)
    .build();
}

// CM_commandQueueEnqueue (278) - MessageQueueCommandQueueEnqueue.cpp
export function decodeCommandQueueEnqueue(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    sequenceId: r.u32(),
    commandHash: r.u32(),
    targetId: r.id(),
    params: readWide(r),
  };
}
export function encodeCommandQueueEnqueue(msg) {
  requireObject(msg);
  return new Writer()
    .u32(msg.sequenceId)
    .u32(msg.commandHash)
    .id(msg.targetId)
    .wide(msg.params ?? '')
    .build();
}

// CM_commandQueueRemove (279) - MessageQueueCommandQueueRemove.cpp
export function decodeCommandQueueRemove(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    sequenceId: r.u32(),
    waitTime: r.float(),
    status: r.int(),
    statusDetail: r.int(),
  };
}
export function encodeCommandQueueRemove(msg) {
  requireObject(msg);
  return new Writer()
    .u32(msg.sequenceId)
    .f32(msg.waitTime)
    .i32(msg.status)
    .i32(msg.statusDetail)
    .build();
}

// CM_socialReceive (302) - MessageQueueSocialArchive.cpp
export function decodeSocial(readerOrBuf) {
  const r = toReader(readerOrBuf);
  const sourceId = r.id();
  const targetId = r.id();
  const socialType = r.u32();
  const flags = r.byte();
  return {
    sourceId,
    targetId,
    socialType,
    flags,
    animationOk: (flags & SOCIAL_FLAGS.F_animationOk) !== 0,
    textOk: (flags & SOCIAL_FLAGS.F_textOk) !== 0,
  };
}
export function encodeSocial(msg) {
  requireObject(msg);
  const flags =
    typeof msg.flags === 'number'
      ? msg.flags
      : (msg.animationOk ? SOCIAL_FLAGS.F_animationOk : 0) |
        (msg.textOk ? SOCIAL_FLAGS.F_textOk : 0);
  return new Writer()
    .id(msg.sourceId)
    .id(msg.targetId)
    .u32(msg.socialType)
    .u8(flags)
    .build();
}

// CM_setPosture (305) - MessageQueuePosture.cpp
export function decodePosture(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    posture: r.byte(),
    isClientImmediate: readBool(r),
  };
}
export function encodePosture(msg) {
  requireObject(msg);
  return new Writer()
    .u8(msg.posture)
    .bool(Boolean(msg.isClientImmediate))
    .build();
}

// CM_combatSpam (308) - MessageQueueCombatSpamArchive.cpp
export function decodeCombatSpam(readerOrBuf) {
  const r = toReader(readerOrBuf);
  const dataType = r.byte();
  if (dataType > COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA) {
    throw new LoginError('protocol');
  }
  const out = {
    dataType,
    attacker: r.id(),
    attackerPosition: readVec3(r),
    defender: r.id(),
    defenderPosition: readVec3(r),
    weapon: '0',
    weaponName: null,
    attackName: null,
    success: false,
    armor: '0',
    rawDamage: 0,
    damageType: 0,
    elementalDamage: 0,
    elementalDamageType: 0,
    bleedDamage: 0,
    critDamage: 0,
    blockedDamage: 0,
    finalDamage: 0,
    hitLocation: 0,
    crushing: false,
    strikethrough: false,
    strikethroughAmount: 0,
    evadeResult: false,
    evadeAmount: 0,
    blockResult: false,
    block: 0,
    dodge: false,
    parry: false,
    spamMessage: '',
    critical: false,
    glancing: false,
    proc: false,
    spamType: 0,
  };
  if (dataType === COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA) {
    out.spamMessage = readWide(r);
  } else {
    if (dataType === COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_OBJECT) {
      out.weapon = r.id();
    } else {
      out.weaponName = readStringId(r);
    }
    out.attackName = readStringId(r);
    out.success = readBool(r);
    if (out.success) {
      out.armor = r.id();
      out.rawDamage = r.int();
      out.damageType = r.int();
      out.elementalDamage = r.int();
      out.elementalDamageType = r.int();
      out.bleedDamage = r.int();
      out.critDamage = r.int();
      out.blockedDamage = r.int();
      out.finalDamage = r.int();
      out.hitLocation = r.int();
      out.crushing = readBool(r);
      out.strikethrough = readBool(r);
      out.strikethroughAmount = r.float();
      out.evadeResult = readBool(r);
      out.evadeAmount = r.float();
      out.blockResult = readBool(r);
      out.block = r.int();
    } else {
      out.dodge = readBool(r);
      out.parry = readBool(r);
    }
  }
  out.critical = readBool(r);
  out.glancing = readBool(r);
  out.proc = readBool(r);
  out.spamType = r.int();
  return out;
}
export function encodeCombatSpam(msg) {
  requireObject(msg);
  if (msg.spamMessage !== undefined && typeof msg.spamMessage !== 'string') {
    throw new LoginError('invalidMessage');
  }
  const spamMessage = msg.spamMessage ?? '';
  const dataType =
    typeof msg.dataType === 'number'
      ? msg.dataType
      : spamMessage.length > 0
        ? COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA
        : checkId(msg.weapon ?? 0) !== 0n
          ? COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_OBJECT
          : COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_NAME;
  if (!Number.isInteger(dataType) || dataType < 0 || dataType > COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA) {
    throw new LoginError('invalidMessage');
  }
  const w = new Writer()
    .u8(dataType)
    .id(msg.attacker)
    .vec3(msg.attackerPosition)
    .id(msg.defender)
    .vec3(msg.defenderPosition);
  if (dataType === COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA) {
    w.wide(spamMessage);
  } else {
    if (dataType === COMBAT_SPAM_DATA_TYPE.ATTACK_DATA_WEAPON_OBJECT) {
      w.id(msg.weapon);
    } else {
      w.stringId(msg.weaponName);
    }
    w.stringId(msg.attackName).bool(Boolean(msg.success));
    if (msg.success) {
      w.id(msg.armor ?? 0)
        .i32(msg.rawDamage ?? 0)
        .i32(msg.damageType ?? 0)
        .i32(msg.elementalDamage ?? 0)
        .i32(msg.elementalDamageType ?? 0)
        .i32(msg.bleedDamage ?? 0)
        .i32(msg.critDamage ?? 0)
        .i32(msg.blockedDamage ?? 0)
        .i32(msg.finalDamage ?? 0)
        .i32(msg.hitLocation ?? 0)
        .bool(Boolean(msg.crushing))
        .bool(Boolean(msg.strikethrough))
        .f32(msg.strikethroughAmount ?? 0)
        .bool(Boolean(msg.evadeResult))
        .f32(msg.evadeAmount ?? 0)
        .bool(Boolean(msg.blockResult))
        .i32(msg.block ?? 0);
    } else {
      w.bool(Boolean(msg.dodge)).bool(Boolean(msg.parry));
    }
  }
  return w
    .bool(Boolean(msg.critical))
    .bool(Boolean(msg.glancing))
    .bool(Boolean(msg.proc))
    .i32(msg.spamType ?? 0)
    .build();
}

// CM_sitOnObject (315) - MessageQueueSitOnObjectArchive.cpp
export function decodeSitOnObject(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    chairCellId: r.id(),
    chairPosition: readVec3(r),
  };
}
export function encodeSitOnObject(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.chairCellId)
    .vec3(msg.chairPosition)
    .build();
}

// CM_teleportAck (319) - MessageQueueTeleportAck.cpp
export function decodeTeleportAck(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return { sequenceId: r.int() };
}
export function encodeTeleportAck(msg) {
  requireObject(msg);
  return new Writer().i32(msg.sequenceId).build();
}

// CM_objectMenuRequest (326) / CM_objectMenuResponse (327) - MessageQueueObjectMenuRequest.cpp
export function decodeObjectMenuRequest(readerOrBuf) {
  const r = toReader(readerOrBuf);
  const targetId = r.id();
  const requestorId = r.id();
  const count = r.int();
  if (count < 0 || count > MAX_LIST_LEN) throw new LoginError('protocol');
  const entries = [];
  for (let i = 0; i < count; i++) {
    entries.push({
      id: r.byte(),
      parent: r.byte(),
      menuItemType: r.u16(),
      flags: r.byte(),
      label: readWide(r),
    });
  }
  const sequence = r.byte();
  return { targetId, requestorId, entries, sequence };
}
export function encodeObjectMenuRequest(msg) {
  requireObject(msg);
  if (!Array.isArray(msg.entries) || msg.entries.length > MAX_LIST_LEN) {
    throw new LoginError('invalidMessage');
  }
  const w = new Writer()
    .id(msg.targetId)
    .id(msg.requestorId)
    .i32(msg.entries.length);
  for (let i = 0; i < msg.entries.length; i += 1) {
    if (!Object.hasOwn(msg.entries, i)) throw new LoginError('invalidMessage');
    const entry = msg.entries[i];
    requireObject(entry);
    w.u8(entry.id)
      .u8(entry.parent)
      .u16(entry.menuItemType)
      .u8(entry.flags)
      .wide(entry.label ?? '');
  }
  return w.u8(msg.sequence).build();
}

// CM_showFlyText (445) - MessageQueueShowFlyTextArchive.cpp (flags is uint32)
export function decodeShowFlyText(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    emitterId: r.id(),
    outputTextId: readStringId(r),
    outputTextOOB: readWide(r),
    scale: r.float(),
    r: r.byte(),
    g: r.byte(),
    b: r.byte(),
    flags: r.u32(),
  };
}
export function encodeShowFlyText(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.emitterId)
    .stringId(msg.outputTextId)
    .wide(msg.outputTextOOB ?? '')
    .f32(msg.scale)
    .u8(msg.r)
    .u8(msg.g)
    .u8(msg.b)
    .u32(msg.flags)
    .build();
}

// CM_buffBuilderChange (602) / CM_buffBuilderCancel (603) - BuffBuilderChangeMessage.cpp
export function decodeBuffBuilderChange(readerOrBuf) {
  const r = toReader(readerOrBuf);
  const bufferId = r.id();
  const recipientId = r.id();
  const startingTime = r.int();
  const bufferRequiredCredits = r.int();
  const accepted = readBool(r);
  const origin = r.int();
  if (origin < 0 || origin > 3) throw new LoginError('protocol');
  const count = r.int();
  if (count < 0 || count > MAX_LIST_LEN) throw new LoginError('protocol');
  const components = [];
  for (let i = 0; i < count; i++) {
    components.push({
      name: r.text(),
      count: r.int(),
      expertiseModifier: r.int(),
    });
  }
  return {
    bufferId,
    recipientId,
    startingTime,
    bufferRequiredCredits,
    accepted,
    origin,
    components,
  };
}
export function encodeBuffBuilderChange(msg) {
  requireObject(msg);
  const components = msg.components ?? [];
  if (!Array.isArray(components) || components.length > MAX_LIST_LEN) {
    throw new LoginError('invalidMessage');
  }
  checkInt(msg.origin, 0, 3);
  const w = new Writer()
    .id(msg.bufferId)
    .id(msg.recipientId)
    .i32(msg.startingTime)
    .i32(msg.bufferRequiredCredits)
    .bool(Boolean(msg.accepted))
    .i32(msg.origin)
    .i32(components.length);
  for (let i = 0; i < components.length; i += 1) {
    if (!Object.hasOwn(components, i)) throw new LoginError('invalidMessage');
    const c = components[i];
    requireObject(c);
    w.text(c.name).i32(c.count).i32(c.expertiseModifier);
  }
  return w.build();
}

// CM_buffBuilderStart (604) - BuffBuilderStartMessage.cpp
export function decodeBuffBuilderStart(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    bufferId: r.id(),
    recipientId: r.id(),
  };
}
export function encodeBuffBuilderStart(msg) {
  requireObject(msg);
  return new Writer().id(msg.bufferId).id(msg.recipientId).build();
}

// CM_questTaskCounterData (1089) - MessageQueueQuestTaskCounterMessage.cpp
export function decodeQuestTaskCounterData(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    questName: r.text(),
    taskId: r.int(),
    sourceName: readWide(r),
    counter: r.int(),
    counterMax: r.int(),
  };
}
export function encodeQuestTaskCounterData(msg) {
  requireObject(msg);
  return new Writer()
    .text(msg.questName)
    .i32(msg.taskId)
    .wide(msg.sourceName ?? '')
    .i32(msg.counter)
    .i32(msg.counterMax)
    .build();
}

// CM_pushCreature (1090) - MessageQueuePushCreature.cpp
export function decodePushCreature(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    attacker: r.id(),
    defender: r.id(),
    attackerPos: readVec3(r),
    defenderPos: readVec3(r),
    distance: r.float(),
  };
}
export function encodePushCreature(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.attacker)
    .id(msg.defender)
    .vec3(msg.attackerPos)
    .vec3(msg.defenderPos)
    .f32(msg.distance)
    .build();
}

// CM_questTaskTimerData (1092) - MessageQueueQuestTaskTimerMessage.cpp
export function decodeQuestTaskTimerData(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    questName: r.text(),
    taskId: r.int(),
    sourceName: readWide(r),
    timerLength: r.int(),
  };
}
export function encodeQuestTaskTimerData(msg) {
  requireObject(msg);
  return new Writer()
    .text(msg.questName)
    .i32(msg.taskId)
    .wide(msg.sourceName ?? '')
    .i32(msg.timerLength)
    .build();
}

// CM_commandTimer (1096) - SetupSwgSharedNetworkMessages.cpp (pack/unpackCommandTimerMessage)
export function decodeCommandTimer(readerOrBuf) {
  const r = toReader(readerOrBuf);
  const flags = r.byte();
  if ((flags & ~COMMAND_TIMER_VALID_MASK) !== 0) throw new LoginError('protocol');
  const sequenceId = r.u32();
  const commandNameCrc = r.u32();
  const cooldownGroup =
    flags & (1 << COMMAND_TIMER_FLAGS.F_cooldown) ? r.int() : NULL_COOLDOWN_GROUP;
  const cooldownGroup2 =
    flags & (1 << COMMAND_TIMER_FLAGS.F_cooldown2) ? r.int() : NULL_COOLDOWN_GROUP;
  const times = {};
  for (let i = 0; i < COMMAND_TIMER_FLAGS.F_MAX; i++) {
    if (flags & (1 << i)) {
      times[COMMAND_TIMER_FLAG_NAMES[i]] = {
        current: r.float(),
        max: r.float(),
      };
    }
  }
  return { flags, sequenceId, commandNameCrc, cooldownGroup, cooldownGroup2, times };
}
export function encodeCommandTimer(msg) {
  requireObject(msg);
  if (msg.times !== undefined && (!msg.times || typeof msg.times !== 'object' || Array.isArray(msg.times))) {
    throw new LoginError('invalidMessage');
  }
  const times = msg.times ?? {};
  let flags = typeof msg.flags === 'number' ? msg.flags : 0;
  if (typeof msg.flags !== 'number') {
    for (let i = 0; i < COMMAND_TIMER_FLAGS.F_MAX; i++) {
      const key = COMMAND_TIMER_FLAG_NAMES[i];
      if (Object.hasOwn(times, key) && times[key] !== undefined) flags |= 1 << i;
    }
  }
  if (!Number.isInteger(flags) || flags < 0 || (flags & ~COMMAND_TIMER_VALID_MASK) !== 0) {
    throw new LoginError('invalidMessage');
  }
  const w = new Writer()
    .u8(flags)
    .u32(msg.sequenceId)
    .u32(msg.commandNameCrc);
  if (flags & (1 << COMMAND_TIMER_FLAGS.F_cooldown)) {
    w.i32(msg.cooldownGroup ?? NULL_COOLDOWN_GROUP);
  }
  if (flags & (1 << COMMAND_TIMER_FLAGS.F_cooldown2)) {
    w.i32(msg.cooldownGroup2 ?? NULL_COOLDOWN_GROUP);
  }
  for (let i = 0; i < COMMAND_TIMER_FLAGS.F_MAX; i++) {
    if (flags & (1 << i)) {
      const key = COMMAND_TIMER_FLAG_NAMES[i];
      const pair = Object.hasOwn(times, key) ? times[key] : undefined;
      if (!pair || typeof pair !== 'object') throw new LoginError('invalidMessage');
      w.f32(pair.current).f32(pair.max);
    }
  }
  return w.build();
}

// CM_showCombatText (1114) - MessageQueueShowCombatTextArchive.cpp (flags is uint8)
export function decodeShowCombatText(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    defenderId: r.id(),
    attackerId: r.id(),
    outputTextId: readStringId(r),
    outputTextOOB: readWide(r),
    scale: r.float(),
    r: r.byte(),
    g: r.byte(),
    b: r.byte(),
    flags: r.byte(),
  };
}
export function encodeShowCombatText(msg) {
  requireObject(msg);
  return new Writer()
    .id(msg.defenderId)
    .id(msg.attackerId)
    .stringId(msg.outputTextId)
    .wide(msg.outputTextOOB ?? '')
    .f32(msg.scale)
    .u8(msg.r)
    .u8(msg.g)
    .u8(msg.b)
    .u8(msg.flags)
    .build();
}

// CM_questTaskLocationData (1213) - MessageQueueQuestTaskLocationMessage.cpp
export function decodeQuestTaskLocationData(readerOrBuf) {
  const r = toReader(readerOrBuf);
  return {
    questName: r.text(),
    taskId: r.int(),
    location: readLocation(r),
  };
}
export function encodeQuestTaskLocationData(msg) {
  requireObject(msg);
  return new Writer()
    .text(msg.questName)
    .i32(msg.taskId)
    .location(msg.location)
    .build();
}

// ---------------------------------------------------------------------------
// Dispatch registry

const CODECS = new Map([
  [CM_CODES.CM_netUpdateTransform, { decode: decodeDataTransform, encode: encodeDataTransform }],
  [CM_CODES.CM_clientResourceHarvesterEmptyHopper, { decode: decodeResourceEmptyHopper, encode: encodeResourceEmptyHopper }],
  [CM_CODES.CM_netUpdateTransformWithParent, { decode: decodeDataTransformWithParent, encode: encodeDataTransformWithParent }],
  [CM_CODES.CM_spatialChatSend, { decode: decodeSpatialChat, encode: encodeSpatialChat }],
  [CM_CODES.CM_spatialChatReceive, { decode: decodeSpatialChat, encode: encodeSpatialChat }],
  [CM_CODES.CM_missionListRequest, { decode: decodeMissionListRequest, encode: encodeMissionListRequest }],
  [CM_CODES.CM_missionDetailsRequest, { decode: decodeMissionDetailsRequest, encode: encodeMissionDetailsRequest }],
  [CM_CODES.CM_secureTrade, { decode: decodeSecureTrade, encode: encodeSecureTrade }],
  [CM_CODES.CM_commandQueueEnqueue, { decode: decodeCommandQueueEnqueue, encode: encodeCommandQueueEnqueue }],
  [CM_CODES.CM_commandQueueRemove, { decode: decodeCommandQueueRemove, encode: encodeCommandQueueRemove }],
  [CM_CODES.CM_socialReceive, { decode: decodeSocial, encode: encodeSocial }],
  [CM_CODES.CM_setPosture, { decode: decodePosture, encode: encodePosture }],
  [CM_CODES.CM_combatSpam, { decode: decodeCombatSpam, encode: encodeCombatSpam }],
  [CM_CODES.CM_sitOnObject, { decode: decodeSitOnObject, encode: encodeSitOnObject }],
  [CM_CODES.CM_teleportAck, { decode: decodeTeleportAck, encode: encodeTeleportAck }],
  [CM_CODES.CM_objectMenuRequest, { decode: decodeObjectMenuRequest, encode: encodeObjectMenuRequest }],
  [CM_CODES.CM_objectMenuResponse, { decode: decodeObjectMenuRequest, encode: encodeObjectMenuRequest }],
  [CM_CODES.CM_showFlyText, { decode: decodeShowFlyText, encode: encodeShowFlyText }],
  [CM_CODES.CM_buffBuilderChange, { decode: decodeBuffBuilderChange, encode: encodeBuffBuilderChange }],
  [CM_CODES.CM_buffBuilderCancel, { decode: decodeBuffBuilderChange, encode: encodeBuffBuilderChange }],
  [CM_CODES.CM_buffBuilderStart, { decode: decodeBuffBuilderStart, encode: encodeBuffBuilderStart }],
  [CM_CODES.CM_questTaskCounterData, { decode: decodeQuestTaskCounterData, encode: encodeQuestTaskCounterData }],
  [CM_CODES.CM_pushCreature, { decode: decodePushCreature, encode: encodePushCreature }],
  [CM_CODES.CM_questTaskTimerData, { decode: decodeQuestTaskTimerData, encode: encodeQuestTaskTimerData }],
  [CM_CODES.CM_commandTimer, { decode: decodeCommandTimer, encode: encodeCommandTimer }],
  [CM_CODES.CM_showCombatText, { decode: decodeShowCombatText, encode: encodeShowCombatText }],
  [CM_CODES.CM_questTaskLocationData, { decode: decodeQuestTaskLocationData, encode: encodeQuestTaskLocationData }],
]);

export const SUPPORTED_CM_CODES = Object.freeze([...CODECS.keys()]);

export function hasControllerCodec(code) {
  try {
    return CODECS.has(resolveCode(code));
  } catch {
    return false;
  }
}

export function parseControllerPayload(code, readerOrBuf) {
  const numericCode = resolveCode(code);
  const codec = CODECS.get(numericCode);
  const r = toReader(readerOrBuf);
  if (!codec) {
    return { decoded: false, payload: null, raw: r.take(r.packet.length - r.pos) };
  }
  const start = r.pos;
  const payload = codec.decode(r);
  if (r.pos !== r.packet.length) throw new LoginError('protocol');
  return { decoded: true, payload, raw: r.packet.subarray(start, r.pos) };
}

export function encodeControllerPayload(code, payload) {
  const numericCode = resolveCode(code);
  const codec = CODECS.get(numericCode);
  if (!codec) throw new LoginError('invalidMessage');
  return codec.encode(payload);
}

// ---------------------------------------------------------------------------
// ObjControllerMessage envelope (ObjectChannelMessages.h/.cpp)

export function parseObjControllerMessage(packet) {
  const r = toReader(packet);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== 5 || cmd !== OBJ_CONTROLLER_MESSAGE_OPCODE) {
    throw new LoginError('protocol');
  }
  const flags = r.u32();
  const code = r.int();
  const target = r.id();
  const value = r.float();
  const { decoded, payload, raw } = parseControllerPayload(code, r);
  return {
    flags,
    code,
    name: Object.hasOwn(CM_NAMES, code) ? CM_NAMES[code] : null,
    target,
    value,
    decoded,
    payload,
    rawPayload: raw,
  };
}

export function encodeObjControllerMessage(msg) {
  requireObject(msg);
  const {
    flags = CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_SERVER,
    code,
    target,
    value = 0,
    payload,
    rawPayload,
  } = msg;
  const numericCode = resolveCode(code);
  let body;
  if (rawPayload !== undefined) {
    try {
      body = asBytes(rawPayload);
    } catch {
      throw new LoginError('invalidMessage');
    }
  } else if (payload !== undefined) {
    body = encodeControllerPayload(numericCode, payload);
  } else {
    body = new Uint8Array(0);
  }
  const header = new Writer()
    .u16(5)
    .u32(OBJ_CONTROLLER_MESSAGE_OPCODE)
    .u32(flags)
    .i32(numericCode)
    .id(target)
    .f32(value)
    .build();
  return concatBytes([header, body]);
}
