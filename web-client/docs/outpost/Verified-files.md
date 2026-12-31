# Verified project and collection files

Use the release shown on the listing to check the creator, GitHub repository, commit, version and file size. A verified download is the JSON export that the selected registry reviewed. Saving it leaves your current profile and game installation alone. Review the pinned versions and optional extras before applying a setup.

A file can be genuine and still require different client capabilities or conflict with your current choices. The signature identifies the publisher that approved the record. Review the creator’s terms and check that you trust the publisher. For a galaxy that requires a matching client update, follow [Galaxy files](Galaxy-files.md). Ship archives and server changes use a separate distribution process.

## If a download fails

| What happened | What to do |
| --- | --- |
| A file index is missing or belongs to a different catalog | Refresh the catalog and return to the listing. Use the already verified catalog while the publisher updates the pair. |
| The key or signature does not match | Confirm the publisher’s public key through an independent channel. Keep your current trust settings until the publisher confirms a change. |
| GitHub reports a missing file or blocks a request | Check the repository and commit on the listing. Retry later if access is limited. Report a missing release to the publisher. |
| The request times out or you cancel it | Retry from the listing. Each attempt starts a fresh download. |
| The bytes, file identity or history differ | Keep your working setup. Refresh the listing. If the error continues, report its project or collection ID, version and commit to the publisher. |

## What the gateway checks

1. The gateway first authenticates the catalog with the configured publisher’s key. It checks the optional signed file index with the same Ed25519 public key. The sequence and SHA-256 digest must match the exact catalog. An index from another publication cannot supply a file for this one.
2. The signed record identifies one project release or collection revision. It fixes the GitHub repository, full commit ID, relative JSON path, byte count and SHA-256 digest. The download uses an anonymous HTTPS request to `raw.githubusercontent.com`. The request carries no player credentials, profile data or GitHub token. The service can see the requesting network address and the specific file requested.
3. The gateway allows 15 seconds for the request and response body. It rejects redirects, compressed responses, incomplete transfers and files over 2 MiB. The declared size, actual length and digest must agree with the record.
4. After checking the bytes, the gateway decodes UTF-8 and validates the JSON using the same rules as local imports. It checks the creator, project ID, license and source where present. Every published release or revision through the requested version must match, including dependency pins. Earlier files can keep a previous cover, title or description. The latest file must match the current listing.
5. For collections, the chosen revision must be the latest in that export. Required versions, available extras and the specific set selected must be compatible with the published catalog. Only the checked bytes are returned for download.

## Publishing requirements

Each record uses `outpost-submission/1`. Publish a complete project export or a format 1 collection export on a public GitHub commit. A project uses its highest release version, such as `1.2.0`. A collection uses its highest revision as a decimal string, such as `3`. Keep creator identity and the complete published history intact.

Use a bare `owner/repository` and a 40-character lowercase commit ID. The path ends in `.json` and contains at most 12 segments and 240 characters including separators. Each segment starts with an ASCII letter, digit or underscore. Later characters can also include dots and hyphens. Compute `bytes` and the lowercase hexadecimal `sha256` over the exact uploaded bytes. Changing whitespace or line endings changes the digest.

The `outpost-files/1` index contains `format`, `sequence`, `catalogSha256` and `files`. Sort the records in ascending ASCII order by kind, ID and version, comparing each field as a string. Include at most one record per release. Compute the catalog digest over the UTF-8 encoding of `stable(catalog)`. Sign the UTF-8 encoding of `stable(index)` and publish the index and its Base64 signature together. Keep the signed envelope within 2 MiB.

See the [file verifier](../../outpost/registry-files.mjs), the [catalog and export rules](../../public/outpost/model.mjs) and [catalog hosting guide](Hosting.md).
