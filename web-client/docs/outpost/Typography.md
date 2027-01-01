# Larger health and action text

The native pilot for `web.typography/1` has one target, `ground.self.vitals.text`. It can enlarge the player's own health and action readouts together. It needs the existing `web.hud/1` vitals feature. Target health, the radar compass, chat, tooltips and other players' displays keep their ordinary styles.

## Launch contract

For each module instance, stage the combined HUD mask first. Require a successful `_swg_hud_set_v1(mask)` with the vitals bit (`1`) set. When the player selected typography, call `_swg_typography_set_v1(step, overflow)` once before `main`. Both arguments are unsigned 32-bit integers on either Wasm pointer width.

| Argument | Accepted values |
| --- | --- |
| `step` | `1` for larger, `2` for largest |
| `overflow` | `0` for stock, `1` for step-down |

Only a return value of `1` accepts the request. Missing vitals, unknown values, repeated calls and calls after `WasmHud::seal()` return `0`. A rejected call leaves the prior request intact. Omit the setter entirely for an unchanged HUD. To remove the preference, launch a fresh instance without the typography request.

`_swg_typography_status_v1()` reports the latest native decision independently of the HUD binding status.

| Result | Meaning |
| --- | --- |
| `0` | No request |
| `1` | Accepted and waiting for a usable pair, including a new binding or an update with either bar unavailable |
| `2` | Both readouts used the requested step |
| `3` | Both were placed with the original vitals layout |
| `4` | Both were placed with the smaller enlargement after stepping down |
| `5` | The pair cannot be placed clear of clipping, overlap and neighboring text even at stock size. Keep the launch pending until the layout recovers |
| `-1` | The self page could not bind both roles or lost one of its labels |

Read the status as a report from the last binding or meter update. Hiding or deactivating the ground status page withdraws both replacements and clears a previous placement. A paused client may send no updates. A successful setter alone provides no evidence of a rendered frame.

An ordinary profile keeps its generation-only acknowledgement. A `web.profile.vitals/1` acknowledgement adds exactly one numeric `typography` field for the first accepted placement in that view (2, 3 or 4). The gateway retains the distinct reported startup choices in memory for the current setup. It stores no window identifiers or meter readings. The library shows that history separately from saved selections.

Each view samples its own native status while the module is running and can briefly explain a fallback or unavailable layout. Later decisions stay local and never rewrite the accepted setup. A new size can take effect again after a resize.

## How fit works

The [ground status page](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiStatusGround.cpp) passes its own visible Health and Action readings consecutively in one update. The [native adapter](../../native/platform/engine/client/library/clientUserInterface/src/shared/core/WasmHud.cpp) stages Health, evaluates both at Action and publishes the selected size after applying it to both labels. Keep that ordering when changing the mediator.

* The baseline is the installed face behind the HUD's logical `bold_13`. Steps select the first and second larger installed sizes with increasing line heights in that same family, up to 20 points. The adapter uses existing font resources. Authors supply neither a font file nor an arbitrary size.
* The original vitals formatter decides the exact text and compact H/A layout at the baseline size. An enlargement must fit those same strings, including any existing maximum and percentage. Missing glyphs disqualify the candidate.
* On each meter update, the adapter checks the measured sizes against the current width, page and ancestor bounds, the other readout and visible text within the status page. An update can restore a larger size after the window grows or a value shortens.
* Stock keeps the original vitals layout when the requested size fails. Step-down tries the smaller approved step first when available. The ordinary HUD's own fit and visibility rules still apply at stock size. If the pair cannot be placed safely even at that size, both replacements withdraw together. Any original skin labels hidden by them return to the owning page.

## Release checks

Verify the actual build exports both functions and offers the matched HUD feature before advertising support. In a live ground session, compare the displayed numbers at stock and both steps, narrow and widen the status page, and check a changing value, compact bars, hiding and restoring the HUD, switching scenes and a rebuilt self page. Confirm both labels move through the same size decision and retain their text. Check nearby labels, the intended target and the radar separately. Record the exact build, installed font family, locale and visible results. Font availability and usable space vary with the installation and skin.
