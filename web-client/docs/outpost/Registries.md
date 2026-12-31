# Choose a mod registry

A registry is the list of projects, collections and galaxy features a publisher has reviewed. The creator keeps the files on GitHub. Your Web Client checks the publisher’s signature and verifies each file before opening it. Connecting leaves your selected profile, game files and launch settings alone.

## Connect to SWG Source

1. Open **Mods** on the Web Client start page, then **Registries**.
2. Choose **Connect** beside **SWG Source**. This Web Client includes the publisher’s public key. Expand **Publisher details** to compare its fingerprint with a copy you trust.
3. Check for **Verified** and the catalog number. Select a project name to see its listing, or choose **Review** to check the exact file against your library.
4. Open **New mods** for listings you have not seen. Open **Updates** to compare versions used in saved profiles. Decide which changes to save.

The client starts with bundled listings. Once connected, the start page checks the primary registry when the previous check was more than six hours ago. **Pause checks** keeps the last verified catalog. **Check now** still works. **Resume checks** checks immediately and restores periodic checks. A gateway operator can configure a different primary registry.

## Choose a file

**Review** opens the verified project or collection in this tab. Look for missing projects, version conflicts, credit, terms and optional extras. If all exact releases are already available, open the listing. If an additional publisher offers a new project, review it before importing. An import and a launch are separate choices.

**Download JSON** saves the exact reviewed bytes. To inspect a saved copy later, choose **Open a file**. Use **Source and checksum** to see the GitHub revision, file path and SHA-256. If a collection needs a missing dependency, review that project first. Never substitute a newer version without checking the collection.

A verified file can still conflict with another mod. Follow [Galaxy files](Galaxy-files.md) for features that need a server change or a matching player download. An old ZIP, RAR, installer or arbitrary loose asset cannot be opened as an Outpost project.

## Add a galaxy or community publisher

1. Obtain the publisher’s small registry JSON file. Ask for its public key fingerprint through a separate, trusted channel. The fingerprint covers the Ed25519 public key in SPKI DER format.
2. Choose **Add registry**, select the file, and compare the name, GitHub repository and every digit of the fingerprint. Cancel if you cannot confirm the identity.
3. Confirm the match and choose **Trust and add**. The client checks the publisher and lists its reviewed files separately. **Check now** refreshes this publisher manually.
4. To unsubscribe, choose **Remove** beside that publisher. Your imports and profiles stay in your library. Re-adding a removed registry requires a fresh trust decision.

A player connection file may point to a public raw GitHub catalog. Other addresses require [operator configuration](Hosting.md). The local gateway requests only the catalog, the optional file index and files you select. These requests have no player name, credentials or installed-mod list. GitHub and other hosts can see normal network information such as your IP address.

## When something changes

| What you see | What to do |
| --- | --- |
| Bundled | Connect when you want signed updates. You can browse and use the included listings without connecting. |
| Offline | Keep using your last verified catalog. Check the publisher address and retry. A lower catalog number or changed release history is rejected. |
| File index warning | The signed files may still be updating. Retry later. Only a catalog and index verified together can authorize a download. |
| Existing project ID | Compare the credits and release history. Resolve local import conflicts before trying again. |
| Changed public key | Contact the publisher. Verify the replacement through a separate trusted channel before changing any trust settings. |

If a saved additional catalog is unreadable, use **Repair catalog** to request a fresh copy from the same publisher. For the primary catalog, use **Review repair** to check the effects on saved setups before accepting. **Clear unused copies** removes saved data and release history for inactive publishers. Keep those copies if you expect to restore a missing configuration.

See [Verified files](Verified-files.md) for download checks and [hosting](Hosting.md) for publisher options. Creators can [submit a project or collection](https://github.com/SWG-Source/mods/blob/outpost-registry/docs/Submissions.md) for review.
