# Host a JAFFM Outpost catalog

Run the commands from `web-client/` with Node.js 24 or newer. The read-only catalog needs only Node and the checkout. [Community feedback and rankings](Community.md) optionally use a private SQLite file. Both modes work without game files, a game server, a player account or a cloud service.

Use a dedicated OS account on the host. Give it read access to the UI and, for signed updates, the catalog and public key. Keep the signing key on a separate machine.

Use a separate local host for [model comparisons](Previews.md), the [Razor Crest gallery](Galaxy-files.md#explore-the-ship-in-3d) and [HUD captures](Hosting.md#show-hud-captures-locally). They can share one private catalog. The ship viewer uses the Web Client’s pinned Three.js dependency. Never add `--local-previews`, `--local-ship` or `--local-captures` to a proxied or public instance.

For a ready-to-use catalog, open [Mod registries](Registries.md). For a publisher workflow that pins creator exports to exact GitHub commits, follow [Publish a reviewed registry](https://github.com/SWG-Source/mods/blob/outpost-registry/docs/Publishing.md).

## Browse the bundled catalog

```sh
node outpost/host/serve.mjs
```

Open `http://127.0.0.1:8790/outpost/`. To choose another port, pass `--port 8791`. The service always binds to IPv4 loopback. Keep the Web Client gateway on its own port, normally 8787.

| Public route | What the host supplies |
| --- | --- |
| `/outpost/` and its UI assets, plus `/dds.js` | Catalog browser and local editing tools |
| `/outpost/api/state` | The public catalog, release information and an empty library with launch disabled |
| `/outpost/v1/catalog.json` | Signed update envelope, available only when both startup files are supplied |
| `/outpost/v1/files.json` | Optional signed file index supplied with `--files`, verified against the same key and catalog |

The default service accepts GET and HEAD. Neither mode accepts profile writes, mod uploads or signing operations over HTTP. Drafts, [bookmarks and follows](Getting-started.md#keep-track-of-a-listing) stay in the browser. Applying a profile requires the local Web Client.

## Show HUD captures locally

Use separate in-game screenshots with the original HUD and the exact release enabled. Keep the framing comparable. Crop out chat, names and other private details. If the mod was part of a collection, identify that setup in the caption. A collection page can show each component without implying they were all active together.

Set `CAPTURES` to an absolute directory outside the source tree and web roots on a POSIX system. The host account must own the directory (mode `0700`) and each regular file (mode `0600`). Avoid links. Keep full screenshots elsewhere.

1. Save a UTF-8 `captures.json` up to 64 KiB with exactly two fields, `format` set to the number `1` and `items` set to an array of 1 to 36 entries.
2. Give each entry exactly five fields. Copy `project`, `version` and `feature` from the HUD project's ID, manifest version and one of its `web.hud/1` features. For example, Field Kit includes `numeric-vitals` version `1.0.0` with feature `vitals`. Use each combination once.
3. For `source`, name the capture source in up to 120 characters. For `description`, explain the visible difference in up to 320 characters. Both need nonempty, single-line plain text without angle brackets, control or formatting characters, or surrounding whitespace.
4. For the first entry, provide `1-cover.webp` for the scene and `1-original.webp` and `1-enabled.webp` for the paired readout crops. Number subsequent sets from 2 in array order. Use still WebP files up to 2 MiB each and 36 MiB combined.

```sh
node outpost/host/serve.mjs --local-captures "$CAPTURES"
```

Open `http://127.0.0.1:8790/outpost/` directly. Check **In the game** on the project page and **See the included mods** on a collection that pins the same version. Only matching releases show the comparison. Restart the host and reload the page after changing the media. Never forward this port. If you also enable community features, use the exact loopback origin including the port.

## Optional community features

To offer ratings, endorsements, download counts and Trending, follow [Enable community features](Community.md#enable-community-features). Add both `--community` and `--origin` to the bundled or signed host command. Only the three community routes below use browser sessions. Signed updates remain independent of feedback.

## Offer player files for your galaxy

After [preparing both halves](Galaxy-files.md), verify the release in game and confirm redistribution rights for every file. The catalog host serves anyone who can reach it. Keep the operator's `host/` tree private. Give the service account read access only to the player files in a separate directory named `client` outside the checkout and web roots.

Set `OUTPOST_PLAYERS` to the absolute path of that `client` directory. For read-only downloads, start the host with the player directory alone.

```sh
node outpost/host/serve.mjs --port 8790 --player-files "$OUTPOST_PLAYERS"
```

This mode needs no community database or session. Downloads use `GET /outpost/player/<descriptor-sha256>/<part>`. The five part names are `archive`, `descriptor`, `readme`, `license` and `notice`. No activity is counted. A request for an earlier release returns 404 so the player can reload the listing and check the new version.

To count downloads and accept feedback, use the private database directory and exact public origin from [community setup](Community.md#enable-community-features).

```sh
node outpost/host/serve.mjs --port 8790 \
  --community "$OUTPOST_COMMUNITY/community.sqlite" \
  --origin https://mods.example.org \
  --player-files "$OUTPOST_PLAYERS"
```

Both modes validate one Razor Crest package at startup against the catalog's kit revision, the 34 client resources, their digests and the original notices. The host offers only the TRE, `client.json`, setup notes, license and credits. With community features enabled, these use the community download route exclusively. Only a completed TRE transfer counts toward downloads. The launcher links for Old Flurry Live remain separate.

You can add `--catalog` and `--public-key` for signed updates. The catalog signature covers neither the operator's TRE nor its file list. Share the SHA-256 of `client.json` independently with players. For an update, prepare a new matched release and restart the service with its new directory. Restart without `--player-files` to withdraw the package.

## Sign a first release

On the signing machine, set `OUTPOST_KEYS` and `OUTPOST_RELEASES` to two new directories outside the checkout and all served folders. The following examples use a POSIX shell. On Windows, restrict access to the key directory to the signing user with filesystem permissions.

```sh
umask 077
mkdir -m 700 "${OUTPOST_KEYS:?Set OUTPOST_KEYS}" "${OUTPOST_RELEASES:?Set OUTPOST_RELEASES}" &&
node outpost/host/sign.mjs keygen \
  --private-key "$OUTPOST_KEYS/signing.pem" \
  --public-key "$OUTPOST_RELEASES/public.pem"
```

Key generation writes an unencrypted Ed25519 PKCS#8 private PEM and an SPKI public PEM. It prints the SHA-256 fingerprint of the public key's SPKI DER bytes as lowercase hex. Record the fingerprint independently. Share only the public PEM with readers and the host. A fingerprint of the PEM text will differ.

The signing commands create new output files exclusively with mode 0600 on POSIX. Choose a fresh output name each time. Keep the private key owner-only, with no hard links or symlinks. The tools reject generated files inside the source tree. Never put the signing key in a web root, shared release directory, repository, environment variable or command argument. Pass only its file path.

Inspect the bundled catalog and review all credits, permissions, release notes, links and exact pins before signing. For the bundled first release, preserve the unsigned file alongside the signed result.

```sh
node outpost/studio/mod.mjs inspect public/outpost/catalog.json
cp public/outpost/catalog.json "$OUTPOST_RELEASES/catalog-1.json"
node outpost/host/sign.mjs sign \
  --catalog "$OUTPOST_RELEASES/catalog-1.json" \
  --private-key "$OUTPOST_KEYS/signing.pem" \
  --out "$OUTPOST_RELEASES/signed-1.json"
```

For a customized first release, prepare an unsigned candidate based on the bundled catalog with the [creator tools](Toolbox.md). Use that candidate for `--catalog`. The signer always checks compatibility with the bundled catalog. For subsequent releases, supply `--previous` as well to protect published history. Use the actual sequence in your archived filenames.

The signed file is one UTF-8 JSON object with exactly `catalog` and `signature`. Ed25519 signs the UTF-8 bytes of `stable(catalog)` from `public/outpost/model.mjs`. It sorts object keys recursively, preserves array order and emits compact JSON. The signature uses padded standard Base64. The entire envelope must fit within 2 MiB. The signer verifies its result before writing it.

## Serve the reviewed snapshot

Transfer only the signed file and public PEM to an external directory readable by the service account. On the host, set `OUTPOST_PUBLIC` to that directory. Start the service under the account that will keep it running.

```sh
node outpost/host/serve.mjs --port 8790 \
  --catalog "$OUTPOST_PUBLIC/signed-1.json" \
  --public-key "$OUTPOST_PUBLIC/public.pem"
```

Compare the startup fingerprint and sequence with the signing record. A missing file, invalid schema, bad signature or incompatible change from the bundled catalog stops startup before the port opens. If the host has a newer baseline, build and sign a compatible release against that checkout and the last published catalog. The process reads and verifies the catalog once. Replacing files on disk leaves the running snapshot unchanged. A supervisor should use the checkout's `web-client/` working directory and the same explicit arguments on restart.

## Publish over HTTPS

Point a dedicated DNS name at a reverse proxy on the same machine. Use a valid TLS certificate for that name, configure renewal and open TCP 443. Open TCP 80 only if needed for certificate issuance or HTTPS redirects. Keep 8790 and the game gateway private. The proxy needs no file server, authentication headers or access to the signing key.

In an existing Nginx HTTPS configuration, adapt this server block to your name and certificate locations. The TLS files belong to the proxy. Keep the first location only for a community-enabled host. The order matters because the broader catalog rule also matches these paths.

```nginx
server {
    listen 443 ssl;
    server_name mods.example.org;
    ssl_certificate     certs/catalog-chain.pem;
    ssl_certificate_key certs/catalog-tls-key.pem;
    proxy_cache off;
    proxy_pass_request_headers off;
    gzip off;

    location ~ ^/outpost/community/(state|action|download)$ {
        client_max_body_size 8k;
        proxy_pass http://127.0.0.1:8790;
        proxy_buffering off;
        proxy_set_header Host $http_host;
        proxy_set_header Origin $http_origin;
        proxy_set_header Cookie $http_cookie;
        proxy_set_header Content-Type $content_type;
        proxy_set_header Content-Encoding $http_content_encoding;
        proxy_set_header X-Outpost-Token $http_x_outpost_token;
        proxy_set_header Sec-Fetch-Site $http_sec_fetch_site;
        proxy_set_header Sec-Fetch-Mode $http_sec_fetch_mode;
    }
    location ~ ^/outpost/community(/|$) { return 404; }

    location ~ ^/(outpost(/.*)?|dds[.]js)$ {
        proxy_pass http://127.0.0.1:8790;
    }
    location / { return 404; }
}
```

Preserve the full request path, response security headers and community `Set-Cookie` responses. Forward the original host, including any nonstandard port, and the browser's own origin. Never invent an origin or forward browser cookies to the public catalog, update feed or game gateway. Exclude session headers, request bodies and community responses from logs and shared caches.

The gateway requests an uncompressed response with HTTP status 200 and a ten-second deadline. It rejects redirects, compressed responses and files over 2 MiB. Check that the downloadable envelope matches the signed release bytes before announcing it. Publish the public PEM and fingerprint through a channel readers already trust. A key obtained only from the same feed cannot independently establish its identity.

## Connect a local Web Client

Players can use **Mods → Registries** for the built-in publisher and public GitHub connections. For an operator-managed primary catalog, use the settings below. Explicit gateway settings take precedence over the built-in publisher. Keep separate library directories for primary publishers with different keys.

On the player's machine, place the trusted public PEM in a local file. Set `OUTPOST_PUBLIC` here to the directory containing that **public** file. To compare its fingerprint with the publisher's record, run this command from `web-client/`.

```sh
node --input-type=module -e 'import {readPublicKey, fingerprint} from "./outpost/host/sign.mjs"; console.log(fingerprint(readPublicKey(process.argv[1])))' "$OUTPOST_PUBLIC/public.pem"
```

If the fingerprints match, set both variables in the environment used to launch the local gateway, then start it normally.

```sh
export SWG_OUTPOST_CATALOG_URL='https://mods.example.org/outpost/v1/catalog.json'
export SWG_OUTPOST_PUBLIC_KEY="$OUTPOST_PUBLIC/public.pem"
```

If the publisher offers [verified downloads](Verified-files.md), add `--files PATH_TO_SIGNED_INDEX` to the standalone host command and set `SWG_OUTPOST_FILE_INDEX_URL` on the player gateway to the index URL on the same origin. Keep this setting unset for a catalog without a file index.

To provide additional publishers, set `SWG_OUTPOST_REGISTRIES` to a local JSON file containing an array of up to eight trusted connection documents. Each contains `format` set to `outpost-registry/1`, `id`, `name`, `catalog`, `publicKey` in SPKI PEM format, and optionally `files` and `community`. Use distinct IDs and keys. Keep the two signed JSON files in the same URL directory. Confirm each public key independently before enabling it. Additional catalogs stay separate and refresh only on request. Restart the gateway after changing its settings.

For a catalog on the same machine, the local URL is `http://127.0.0.1:8790/outpost/v1/catalog.json`. Remote catalogs require HTTPS. Open Updates in local JAFFM Outpost to check the feed. A published version is an offer. Players review their own pins and build Web Client source locally.

With the standard `/outpost/v1/catalog.json` path, the local manager can link to [Trending](Community.md) on that same origin. Feedback and rankings stay on the hosted site. Checking the signed feed adds no download or referral counts.

## Publish an update

1. Start from the unsigned catalog corresponding to the **latest published** signed file. Keep both. Import a reviewed project or collection export with the [creator tools](Toolbox.md). Import dependencies before collections that reference them.
2. Review the changed records, including source ownership, permission to redistribute, credits and exact release data. For a client notice use `catalog client VERSION --notes TEXT --source HTTPS_SOURCE` in place of `catalog import FILE`. Publish only the actual source release and notes.
3. Sign against the previous signed envelope. The signer verifies it with the same key and checks that the new sequence and publication time are valid, existing credits and pins survive, and the advertised client version does not regress.

```sh
node outpost/studio/mod.mjs catalog import "$REVIEWED_EXPORT" \
  --catalog "$OUTPOST_RELEASES/catalog-1.json" \
  --out "$OUTPOST_RELEASES/catalog-2.json"
node outpost/studio/mod.mjs inspect "$OUTPOST_RELEASES/catalog-2.json"
node outpost/host/sign.mjs sign \
  --catalog "$OUTPOST_RELEASES/catalog-2.json" \
  --previous "$OUTPOST_RELEASES/signed-1.json" \
  --private-key "$OUTPOST_KEYS/signing.pem" \
  --out "$OUTPOST_RELEASES/signed-2.json"
```

4. Copy the new signed file under its new name. Change the supervisor's `--catalog` argument and restart the host. For a community host, preserve the database and public origin across releases. For a read-only handoff without downtime, start the new snapshot on a second loopback port, confirm its startup sequence and fingerprint, switch the proxy to it, then retire the old process. Keep the public URL stable.

## Back up and recover

- Keep encrypted, access-controlled backups of the private key separate from the serving machine. Archive each unsigned input, signed envelope, public PEM, fingerprint, sequence, publication time and review record. Save the corresponding UI source revision and proxy configuration.
- Back up [community data](Community.md#keep-feedback-private) separately. Restoring a catalog release does not restore ratings or totals.
- If startup fails **before publication**, leave the previous process in service. Check the new file, key, permissions and port. Resume with the last verified pair of files if needed.
- For a host failure, restore the latest published signed snapshot with its matching public key. Rolling back UI code is possible if it still supports that snapshot. Compare the sequence and fingerprint before routing traffic.
- If readers have already accepted a faulty update, publish a correction at a **higher sequence**. Add a new mod version or collection revision that restores the desired behavior. Keep previously published records intact. Reusing a sequence for changed bytes or serving an older feed can strand readers on different versions.

### Replace a lost or compromised key

Stop publishing with it and notify readers through a trusted channel. Generate a new pair, review the last trusted history, and distribute the replacement public key and fingerprint independently. The signer requires the same key for `--previous`. For a key change, validate the new unsigned candidate against the last trusted unsigned catalog with `node outpost/studio/mod.mjs validate NEW.json --catalog LAST.json` before signing with the new key and omitting `--previous`.

A library becomes bound to its key after accepting a verified catalog. A failed first check leaves the key unbound. After acceptance, changing the PEM alone blocks updates. Readers who deliberately choose a new key can keep the old library intact, verify the replacement fingerprint and start the gateway with a new, empty `SWG_OUTPOST_HOME` and the new public PEM. Use an absolute private directory outside the game, source and build trees. The new library starts empty. Review shared setups before importing them. There is no automatic trust or profile migration.
