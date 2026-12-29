# How to publish a release

Use this to put a new version of Crewdeck on GitHub as release bundles, which installed copies find and install
([ADR 0041](../explanation/decisions/0041-release-bundles-with-their-own-node.md),
[ADR 0042](../explanation/decisions/0042-updates-install-by-themselves-when-asked-signed.md)). You need Write access to
the repository to push a tag; signing and publishing need the release key, which only the owner has, on their own
computer. The key never goes to GitHub: not as a secret, not in a workflow.

## Once: the release key (owner)

1. On your own computer, outside the repository, make the key pair:

   ```bash
   mkdir -p ~/.crewdeck-release-key && cd ~/.crewdeck-release-key && node -e "
   const c = require('crypto'), fs = require('fs')
   const { privateKey, publicKey } = c.generateKeyPairSync('ed25519')
   fs.writeFileSync('crewdeck-release.key', privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
   console.log('Public key:', publicKey.export({ type: 'spki', format: 'der' }).toString('base64'))
   "
   ```

2. Keep a copy somewhere safe, off GitHub (a password manager). Don't set it as a repository secret.

3. Put the printed public key in `RELEASE_KEYS` in [scripts/release.mjs](../../scripts/release.mjs) and commit it. From
   the release that carries it on, copies refuse unsigned releases.

Never commit or paste the private key. To replace it, add the new public key to the list in a release signed with the old
key; drop the old one in a later release.

## Every release

1. Raise `version` in `package.json` (x.y.z) and add the changes to `CHANGELOG.md`; merge to `main`.
2. Tag that commit with the same version and push the tag:

   ```bash
   git tag v1.2.3 && git push origin v1.2.3
   ```

3. [.github/workflows/release.yml](../../.github/workflows/release.yml) runs: it checks that the tag matches
   `package.json`, makes a draft release, builds a bundle on Windows x64, macOS arm64, macOS x64 and Linux x64 (the
   Windows job runs the tests first), then a separate job uploads each with its `.sha256`. The build jobs can only read
   the repository; only the upload job, which installs and runs nothing, can write. It does not sign or publish: the release stays
   a draft, which no copy sees. If the release is already published (a re-run, or the tag pushed again) it stops
   without uploading: a published version's files never change, so release a new version instead.
4. When the workflow has finished, the owner signs and publishes it from a checkout of the tag, with the
   [GitHub CLI](https://cli.github.com/) signed in:

   ```bash
   git checkout v1.2.3
   node scripts/sign-release.mjs v1.2.3 --key=~/.crewdeck-release-key/crewdeck-release.key
   ```

   It refuses when the tag on GitHub is not the commit checked out, when an archive is missing, was uploaded by someone
   other than the workflow, or does not match its `.sha256`. It lists the archives with their SHA-256 and asks before
   it signs, uploads the `.sig` files and publishes. While `scripts/release.mjs` lists no key yet, `--no-key` publishes
   the release unsigned instead.

## Check it worked

- The release on GitHub has, for each system, `crewdeck-<version>-<os>-<arch>.zip` or `.tar.gz`, `.sha256` and `.sig`.
- In an installed copy of the previous version: Settings → General → Updates → **Check now** lists the new version.

If `sign-release.mjs` says the key "is not one of the keys in scripts/release.mjs", you gave another key file than the
one whose public half is in the code. If it says an archive "was uploaded by" someone else, don't sign: delete the draft,
find out who uploaded it, and run the workflow again.
