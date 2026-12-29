# 0042. Updates may install by themselves, when quiet, and a release must be signed

- **Status:** Accepted; supersedes "installs them on a click" in [0033](0033-update-button-checks-by-itself-installs-on-a-click.md) for those who turn the setting on. Release key not yet made
- **Date:** 2026-12-26
- **Sources:** owner's request, conversation of 2026-12-26; review of PR #1 (2026-12-26: the key in CI); review of PR #6 (2026-12-29: a write token in the build job); `server/utils/update.ts`, `scripts/release.mjs`, `scripts/sign-release.mjs`, `.github/workflows/release.yml`

## Context

[0033](0033-update-button-checks-by-itself-installs-on-a-click.md) installs an update only on a click, because it runs
new code on this computer. The owner wants Crewdeck to be able to keep itself up to date. A release bundle
([0041](0041-release-bundles-with-their-own-node.md)) checks its download against a SHA-256 file from the same release,
which catches a broken download but not a release someone else put there.

## Options considered

1. Keep the click.
2. Install by itself whenever a newer version is found, in a clone too (built first, then taken back the same day:
   nothing signs what reaches a branch).
3. A setting, off by default, that installs only when no session is working or waiting for an approval; and a signature
   on every release, checked against public keys written in Crewdeck's code.

## Decision

Option 3. Settings → Data → **Install updates automatically** (`autoUpdate`, needs **Check for updates**). Every minute
the server looks: a newer version known from the last check, no session in Thinking, Running tool, Waiting on subagent
or Needs approval (a New Chat's turn shows the same way; an approval only while it had an event in the last 2 hours,
as nothing else ends one left behind), nothing building. It then runs the same update as the button.
A busy day ends in an update at the next quiet minute, or at the next start. Each version is tried once by itself; one
that failed waits for a click.

Releases are signed with Ed25519 on the owner's own computer, never on GitHub: the release workflow only builds the
bundles and leaves them on a draft (copies never see drafts; it stops rather than upload to a release already published); the owner runs `scripts/sign-release.mjs`, which checks
that the tag is the commit they have checked out and that every archive came from the workflow and matches its
checksum, shows what it will sign, writes `<archive>.sig`, and publishes the release. `scripts/release.mjs` lists the
public keys. Node.js checks a signature with its own `crypto`, so no package and no tool to install. As soon as the list has a key, a bundle refuses an unsigned or
wrongly signed release, by a click too, and leaves such releases out of its list. Only a bundle installs by itself, and
only when its list has a key. A clone never does: its update is whatever reached the branch it follows (`git pull`,
`npm ci`, a build), signed by nobody, so a stolen maintainer account would run code on every copy with the setting on
within a day. In a clone the setting is shown, but switched off and says why; the Update button still works there.

The key belongs to whoever publishes the releases (the repository's owner): they make it and keep it on their own
computer; the code holds only the public key. A first version kept it as a repository secret and signed in the
workflow. Review found two holes in that: anyone with write access could push a tag and get a signed release, the case
this decision is meant to rule out; and the key sat in the same job as `npm ci` and the build, so a bad package could
read it or change a bundle before it was signed. With the key off GitHub, a tag push alone gives only a draft that
nothing installs, and nothing in the build can reach the key. A later review found the build job still held a token
that could write to the repository (it uploaded the files itself), so a bad package could take it and change releases
or push code. The build jobs now only read; they hand the files to a separate upload job, which installs no package and
runs nothing it downloads.

## Consequences

- Each release needs the owner at their computer once, after the workflow has finished (`publish-a-release.md`).
- What the owner signs is still what the workflow built: the signature says the owner checked the tag and the files
  and approved them, not that the build was clean. A bad package in the build could change a bundle before upload,
  and someone with write access could start a workflow that uploads to the draft as `github-actions[bot]`. The tag
  check and the uploader check narrow this; build attestations (`gh attestation verify`) would close it, and are not
  done yet.
- Until the owner makes the key and its public half is in `scripts/release.mjs`, releases are unsigned, bundles check
  the SHA-256 alone, and no bundle updates by itself.
- A lost key cannot be replaced from outside: the list can take a new key only through a release signed with an old
  one. Copies that missed that release must be updated by hand once.
- The first start of a new version shows "Updated to x.y.z" once (the data folder keeps the last version that ran in
  `version`).
- The New Chats keep running through the restart, as with the button; a changed launcher or chat host still needs
  Crewdeck to be closed and opened again.
