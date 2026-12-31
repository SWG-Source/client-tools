# Play with mods

JAFFM Outpost is the Web Client’s mod library and workshop. A profile records what you want to play with. A collection gives you a starting set and lets you choose extras. Every choice names a specific release.

## Open Mods

Build the Web Client from this checkout and keep your patched SWG installation in a separate folder. You need an account on your galaxy. The [build guide](../../native/README.md) describes the tools and the Windows, Linux and WSL2 setup.

With the required tools installed, run this from the repository root to compile Solo and Multi.

```sh
python3 web-client/tools/build_web.py --multi
```

Use `python` in place of `python3` on Windows. Omit `--multi` for Solo alone. From `web-client/` run `npm run web` for Solo or `npm run web:multi` for Multi. The Windows start shortcuts work too.

Open the gateway address in Chrome or Edge. On the start page, choose your patched game folder and wait for **Game files ready**. Open **Mods**. The usual address is `http://127.0.0.1:8787/outpost/`.

If you opened a public catalog, you can browse, edit files and download a collection there. To play it, open the downloaded file in **Mods** on your own Web Client. Both catalogs need the same releases. The public site has no access to your local profiles or game.

Once Mods opens, choose **Registries** to connect to [SWG Source](Registries.md) or add your galaxy’s publisher. You can also start with the bundled collections. Connecting does not install a file or change a profile.

## Keep track of a listing

On a hosted catalog, **Save** adds a bookmark to **Library → Saved**. **Follow** tracks changes in **Library → Following**. Use either or both. Under **Updates**, choose **Refresh catalog** to check for changes, then **Mark as read** after reviewing a notice. In **New mods**, **Mark all as seen** clears the new listing count without clearing follow notices.

These choices stay in this browser for this site and port. Clearing site data removes them. If browser storage is unavailable, changes last until you reload the tab. Your Web Client profiles are separate.

## Get the files for your galaxy

Personal HUD changes work with your existing game files. A new ship such as Razor Crest POB needs matching files on the server and every player's computer. Open **Galaxies** and choose **Files and setup** for the ship.

- **Playing on Old Flurry Live?** Choose **Get client files**. Use the official launcher to update a separate installation, then select that folder on the Web Client start page. Ask the operator whether the ship is available.
- **Playing on a home server?** Get the exact client release from its operator. Under **Check your files**, compare the downloaded TRE and the selected game folder against the operator's `client.json`. The folder check is available in local **Mods**.
- **Hosting at home?** [Build both halves](Galaxy-files.md) from the same inputs. Keep the operator package private and use the matching player files even when playing on the server machine.

## Try Field Kit

1. Open **Collections** and choose **Field Kit**. Numeric Vitals is included.
2. Choose **Radar Compass** for a camera heading or **Precision Target** for a more precise ground range. You can use both.
3. Choose **New profile** to keep your current setup intact. Select **Review new profile**.
4. Review the changes. Select **Save and apply on next gateway restart**. **Save profile** alone keeps the setup for later.
5. Log out of the game and close every game view. Stop the gateway with Ctrl+C in its terminal or the Windows stop shortcut, then start the same mode again. Reload the start page and sign in to your galaxy.

On the ground, check current and maximum health and action. Look for your heading next to the radar range. Select a nearby target to see its distance. Precision Target uses the health information your character can already see. A readout may shorten in a narrow window.

Your Web Client confirms the requested features before the library records the setup as active. The gateway keeps one setup for its lifetime. Multi shares it across its game views. Solo and Multi remember separate launch choices. The native Windows executable and installed game archives stay unchanged.

## Compare and share a collection

On a host with [private HUD captures](Hosting.md#show-hud-captures-locally), choose a readout under **Preview the mods** and select **Enlarge**. Each pair compares separate in-game captures of one component. Check the box beside the comparison to include that extra. The list and count update immediately. The shots do not show your current selection running together.

In Field Kit, **Include all** selects both extras and **Clear extras** leaves Numeric Vitals. Choose **View selection** to check the exact versions. **Copy link with my choices** keeps the revision and selected extras, even if you chose none. Saving the listing alone bookmarks the collection.

Links to `127.0.0.1` work only on the same computer. To move the selection to another computer, choose **Download collection JSON** on a hosted catalog or **Save collection file** in the Web Client. Open it under **Mods → Collections → Open a collection**. The file carries the recipe and choices. The recipient needs the referenced releases and any artwork.

## Change your mind

- **Before a restart** open **Library** and choose **Cancel pending change**.
- **After a restart** use **Restore on next restart** for the previous setup, or **Restore original settings on next restart** to play without mods. End all game sessions and restart the gateway.
- **After changing the game folder or build** review the profile again before applying it. When a required release is missing, restore its catalog or choose original settings.
- **If two mods want the same frame or color** pick the one to use in review. Separate HUD features combine automatically. A collection keeps its exact releases until you choose another revision.

## Find new releases

**New mods** lists projects and collections you have yet to acknowledge. **Check for updates** compares pinned releases and the Web Client version against your catalog. No update applies itself. Review the changes, keep a copy of your old profile if you like, then apply the new choice.

The included catalog travels with the source. For live updates, configure a trusted [signed catalog](Hosting.md). A configured gateway can refresh its list from the start page every six hours. A Web Client update requires building the new source yourself.

If the gateway reports a damaged catalog, open **Updates** and choose **Preview catalog repair**. Check the publisher, catalog version and any affected profiles or launches. Select **Use this verified catalog** to replace the damaged copy or **Cancel repair** to keep it. A verified replacement cannot reconstruct lost catalog history.

On participating catalogs, **Trending** shows which mods, collections and galaxy projects drew attention over the last seven UTC days. Open a listing to rate or endorse it. See [Community rankings](Community.md) for how downloads count and how to change your vote.

## Make or share something

- Use **Tools** to [frame your own painting](Paintings.md), build a HUD, [edit a texture](Textures.md) or assemble a collection.
- Share a setup to pass on exact choices. Recipients need the matching projects. New codes check each project manifest. Legacy codes compare only the project IDs and versions. Review any proposed groups before importing a large setup. A setup does not carry private artwork. A painting project export does contain compressed art. Only distribute work you have permission to share.
- Open a project, collection or shared setup from the library. Check the author, terms and included changes before saving. Keep backups of original files outside the game folder.

## Where files live

JAFFM Outpost stores local profiles, imports, update history and launch choices in `~/.swg-web-client/outpost/library.sqlite` by default. To choose another location, set `SWG_OUTPOST_HOME` to a private absolute directory outside your game, build and source folders before starting the gateway. Use the same directory for both modes to share profiles. Stop both gateways before backing up that directory.

The public catalog plus your imports can occupy up to 2 MiB of compact JSON. Keep original artwork and editable recipes separately. Use **Library** to export unused imports before removing them. Active, pending and previous setups, saved profiles and other releases can still refer to an import. Resolve those references before removing it.

See [Author interfaces](Interfaces.md) for supported mod types and [Creator toolbox](Toolbox.md) for release packaging.
