# Community rankings

Open **Trending** on a participating catalog at `/outpost/#trending`. Choose a listing to see its totals and leave feedback. With a [configured feed](Hosting.md#connect-a-local-web-client), **View hosted listing** opens the hosted catalog. The local Web Client sends no profiles, game activity or local import IDs to the community service.

## What counts

| Action | Effect on the listing |
| --- | --- |
| Choose 1–5 stars | Your browser has one rating across all versions. Choose a different star to update the average, or use **Clear rating**. |
| Choose **Endorse** | Add one recommendation. Choose **Endorsed** again to remove it. |
| Download a project or collection | The host counts one completed JSON transfer per browser, listing and UTC day, even if you request several versions. |
| Download a [hosted player TRE](Hosting.md#offer-player-files-for-your-galaxy) | One completed archive transfer counts per browser, listing and UTC day. The file list, setup notes, license and credits add no downloads. |
| Follow a source, launcher or release link | An outbound click counts separately, at most once per browser, listing and UTC day. Downloads at other sites stay outside these totals. |

A project file contains its history through the selected version. A collection file records the chosen revision and extras. The host counts a transfer when it finishes sending a successful response to the browser or proxy. You may still cancel the save dialog. Totals cannot establish how many people saved, installed or played with a mod. Browsing pages, checking updates and exporting local drafts add no downloads.

## How Trending works

Trending covers **today and the previous six UTC days**. Each counted download adds one point, each active rating adds two regardless of stars, and each active endorsement adds three. A rating or endorsement keeps its first date even if you change, clear and restore it. External visits earn no points.

Only positive scores appear. Ties favor more all-time downloads, then the listing key in alphabetical order. Card totals cover all time. Choose **Refresh** to get the latest rankings. A new community starts with an empty chart.

## Enable community features

Catalog operators can enable feedback for the bundled catalog or a [signed catalog](Hosting.md#serve-the-reviewed-snapshot). Neither needs a game server. Run Node.js 24 or newer from `web-client/` as the service user. Set `OUTPOST_COMMUNITY` to an absolute path for a new private directory outside the checkout and web roots.

```sh
umask 077
mkdir -m 700 "${OUTPOST_COMMUNITY:?Set an absolute directory path}"
```

The service user must own the directory. For an existing dedicated directory, use `chmod 700 "$OUTPOST_COMMUNITY"`. The host creates `community.sqlite` with mode 0600. Use an ordinary file without hard links or symlinks. On Windows, restrict the directory and files to the service account.

```sh
node outpost/host/serve.mjs --port 8790 \
  --community "$OUTPOST_COMMUNITY/community.sqlite" \
  --origin https://mods.example.org
```

Replace the example origin with the exact public HTTPS scheme, host and any nonstandard port. Omit the trailing slash and path. Configure the [HTTPS proxy](Hosting.md#publish-over-https) on the same machine. For a same-machine catalog, use `--origin http://127.0.0.1:8790` with the actual listening port. Each database belongs to one exact origin. Use a separate file for a different origin.

For signed updates, add `--catalog` and `--public-key` to the same command. To return to read-only hosting, restart without `--community` and `--origin`. Keep `--player-files` to offer [uncounted player downloads](Hosting.md#offer-player-files-for-your-galaxy), or omit it to withdraw the package. Preserve the private database to resume later.

## Keep feedback private

When the hosted page requests community state, the host can issue a first-party, HttpOnly, SameSite=Strict cookie lasting up to 365 days. HTTPS uses a Secure `__Host-Outpost` cookie. Loopback HTTP uses a port-specific cookie name. Clearing or losing the cookie prevents that browser from editing its previous choices. Remove feedback before clearing cookies if you want it withdrawn.

The public sees aggregates. Each browser also sees its own choices. SQLite holds a site secret, pseudonymous reactions with original UTC dates, daily totals and tags for repeat transfers and visits. A new transfer or visit clears tags from earlier UTC days. The community database stores no IP addresses or game account data. Minimize proxy logs and keep the database, journals and backups private.

For a backup, stop the host cleanly, copy the private database directory to protected storage and restart. Restore while stopped, with the same origin, ownership and permissions. Monitor available disk space for the database and journal. The database limit is 65,536 pages.

## Resolve a failed request

The UI uses `GET /outpost/community/state` for the browser session and `POST /outpost/community/action` or `POST /outpost/community/download` for selections. These routes require same-origin requests from the catalog. Opening an endpoint directly in the address bar is rejected. Keep these responses out of shared caches.

- **403** — Open the catalog at its configured origin, allow first-party cookies and reload. Check the proxy's host, origin, cookie and `X-Outpost-Token` headers.
- **413 or 415** — POST bodies must be uncompressed UTF-8 JSON up to 8 KiB with `Content-Type: application/json`.
- **429** — Wait one minute. Each process allows 3,000 community requests and 900 writes per minute, with up to 120 requests per browser.
- **503** — Check database ownership, free space and service logs. Browsing remains separate from the feedback service.
