# Find the interfaces a mod needs

Open **Explore mod interfaces** in [Creator tools](#tools). Browse 500 mod types, 64 interfaces and 86 operator decisions. Start with a goal to find the required files and scripts, or open an interface to see the examples that use it. Browsing leaves your profile and galaxy unchanged.

## Follow a decision

1. Choose **Browse all 86 decisions**. Search for `M431` or `outpost_motion_cannon.lead` and open **Deflection gunnery**.
2. Read the answer about leading a turning TIE. The cue disappears when contact is lost or the older motion sample reaches the approved age. A bolt already in flight keeps its original velocity.
3. Read **Server behavior**, **Safeguards and recovery** and **What the host supplies**. The [Motion guide](Motion.md) explains the `freshMs` limit. Expand **server methods and design notes** for the exact Java names and original requirement.
4. Follow the lead interface, `galaxy.trajectory/1`, to inspect the underlying contact rules. Use Back to return. Choose **Open extension editor** to work on this decision. Review the [extension guide](Extensions.md) before preparing a galaxy release.

**Check in the real game** gives an observation to seek with an actual player. For M431, watch the cue and the airborne bolt separately after contact is lost. The guide records no pass or deployment.

## Start with a painting

1. In **Mod types**, search for `M001` and open **Personal gallery portraits**.
2. Read **Compatibility** before picking the image. The example uses a shared Tatooine texture, so every frame using that texture changes in your view.
3. Follow **Gallery artwork** to inspect the inputs, checks, combination rules, loading behavior and limits of `web.painting/1`.
4. Choose **Open Painting Studio** to work on a picture. Use Back to return to your filtered results.

## Narrow the list

Search matches words across names, IDs, descriptions and linked interface names. It also covers the original question, answer, safeguards, host requirements, server methods and proposed live check. Each word must match. The two tabs show how many results are available in each list. A method search can lead to both the example and the interface responsible for its decision.

| Filter | What it selects |
| --- | --- |
| Topic | A broad area or an individual topic within it. |
| Authority | Personal changes to an existing presentation, or work requiring a galaxy operator. Choose shared content, game rules or world deployment for a narrower operator view. |
| Integration | Client, Files or Scripts for the underlying interfaces. An example using both scripts and files appears under Scripts. An extension also needs operator setup. |
| Decision | All 86 decisions, one extension guide, a problem area, or examples without a separate review. |

On **Interfaces**, the topic, scope and decision filters examine linked examples. The count on an interface opens its full set of related mod types. **Linked decisions** narrows that set to reviewed examples. Check the lead interface on each decision to see which one owns the behavior. Choose **Remove filter** to browse outside the set or **Reset** to clear all filters on the active tab.

For configuration details, choose the relevant guide for [motion](Motion.md), [geography](Geography.md), [personal records](Personal.md), [social systems](Social.md) or [transactions](Ledger.md).

## Open the implemented action

Each interface opens with the behavior implemented here, its limits and a concrete check to perform with a real character. Use the broader operation and mod examples to plan further work. The **Limits in this build** section takes precedence over the design goals.

Select **Client** for personal settings. The [client editor](Client-adapters.md) applies the limits of the selected target. Select **Files** for a release builder or **Scripts** for a server action. Use **Add to galaxy project** to open [Galaxy definitions](Definitions.md) for that exact operation. Read the linked guide before changing an installed object.

A mod type can need several actions. Its linked interfaces describe the scope. Counting those links cannot establish that the complete mod is implemented or playable.

## Read a proposed operation

Newer editions include a creator reference under **Interfaces**. Search for `enableHudFeatures`, `HUD_FEATURE_REPEATED` or words from the example about compass bearings in the Dune Sea. Each leads to the ground HUD interface. Older guide files without operation details still show their original requirements and related mod types.

The **Proposed operation** describes a design. Its name cannot be run as a command. The table pairs each field with its proposed type. Read **What would change** to identify the effect another mod might also control. The proposed stop reason and remedy illustrate a possible validation rule. **What to verify in game** describes the observation a player would need to make during live play. It records no test result.

### Find a field by meaning or source

On the **Interfaces** tab, search for `competing version pins` to find the typography pilot. In **Proposed inputs**, the **Meaning** column explains why `requires` pins an exact HUD version. On a narrow screen each explanation sits below the field and type. Older guide files keep their two-column table when the explanations are missing or out of order.

In guides with source information, the line below a field names the person or system responsible for its effective value. A creator can request an option that a maintainer must bind to the installed engine. A player makes personal choices. A galaxy operator approves policies. The running game resolves live facts and an observation records what happened. A design check describes a requirement, even if the engine does not implement that operation yet.

Try searching for `galaxy operator fare`. Follow the transit interface and read the fare check. The proposed route may refer to a policy. Only the galaxy can authorize the rate and compute the actual charge.

Choose **Open typography editor** in the ground HUD pilot panel to use the local authoring tool. Its route is `#typography`. Applying a saved setting requires a compatible build.

## Read the limits

The [author guide](Interfaces.md) documents release formats. Verify the selected build supports each required feature. An extension decision specifies the behavior and the checks that protect it. Use the placement report to identify the actual host, selectors, required client and server sources, and any external provider still selected in a saved plan.

Use **What could conflict?** to see which changes compete for the same resource or state. A shared interface is a reason to compare requirements. It does not establish an actual conflict between installed mods.

## Try the HUD typography pilot

Open **Modding tools → HUD typography** or append `#typography` to the Outpost address. Choose a HUD release that provides `vitals`, such as **Numeric Vitals 1.0.0**. The typography project pins that exact version. Both projects must be available to use the settings. The illustration is a cover. The game chooses the installed font and measures each readout.

1. Choose **Larger** or **Largest**. Select **Step down** to allow a smaller size when space is limited, or **Keep the original** to return directly to the original display.
2. Enter your creator credit, terms and project details. Use **Open JSON** to edit a project or a standalone manifest. A credited copy includes the original terms in its release notes. Maintainers can add a release to an existing project while retaining the previous releases. To start from a specific catalog release, use `#typography/<id>/<version>`.
3. To import an opened project unchanged on a local gateway, choose **Review original for import**. To share your edits, **Export project JSON** includes history, credit and terms. **Export manifest** provides only the release settings and dependency. Check permission for each project before sharing.
4. With a local gateway you can save to the catalog. A compatible build also offers profile review when the pins resolve. If you cancel a prompt to replace an unsaved review, the existing draft stays intact and the newly saved project opens. In review, choose which project controls `ground.self.vitals.text` if the requested settings conflict. Saving to the catalog alone leaves the game unchanged.

### Recover edits in this tab

Outpost keeps unfinished typography edits in the current tab, including separate copy and version drafts. Open **HUD typography** to find links to other drafts. Download a project before closing or reloading the tab. The address alone cannot restore edits on another device.

If a release disappears or changes, reopen its draft and choose **Move edits to a credited copy**. This carries over the settings, description, release notes, version and cover. Review the new ID, add your credit and set the terms. Outpost includes the original attribution and terms in the copy’s release notes. If you have already edited the copy, export it first to protect that work.

If the pinned HUD is missing, restore its exact version or choose another release with vitals. Different versions of one HUD can block review even when a text size has already been selected. Match the HUD version across independent mods and collections. **Discard draft** removes the edits and undo history for this address after confirmation.

When you leave the editor during a save, check the local catalog before trying again. Returning to a draft does not cancel an earlier save. A late response leaves the reopened editor’s unsaved changes intact.

## Return to a view

Append `#interfaces`, `#interfaces/M001` or `#interfaces/web.hud/1` to the Outpost address. Use `#interfaces?problem=decision` for all decisions, `#interfaces/M431` for the worked example or `#extensions/M431` for its editor. A saved `problem=gap` list from the preceding edition opens those same reviewed rows. Older editions of the data can still show an open question without a decision.

**Copy link** on a detail page copies its address without the list filters. Loopback addresses open on the same computer while its Outpost gateway is running.

The browser and extension editor share the index loaded from `resources/interfaces.json` in this Outpost installation. The browser stops its download after 20 seconds or above 2 MiB of decoded data. It keeps one page of results in the document at a time and builds the input table only when you open an interface.

Search terms, filters and page number stay in the URL fragment. Anyone who receives a copied list URL can read its search terms.
