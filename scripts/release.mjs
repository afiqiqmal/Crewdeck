// Releases on GitHub, for a release bundle's updates (ADR 0041). Shared by the server (server/utils/update.ts: is there a
// newer one?) and scripts/setup.mjs (update --release=<version>: get it, check it, swap it in). Plain JavaScript, no
// packages: it runs in the bundle beside the build.
// CREWDECK_RELEASES_API replaces https://api.github.com (only scripts/releaseUpdate.test.mjs sets it).
import { spawnSync } from 'node:child_process'
import { createPublicKey, verify } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Public keys (Ed25519, base64 of the SPKI DER) whose signature a release archive must carry: `<archive>.sig`, made by
// scripts/sign-release.mjs on the owner's own computer (ADR 0042); the private key is never on GitHub.
// More than one: a new key is added in a release signed with the old one, which can then go. Empty: no signature is
// asked for, the SHA-256 alone is checked, and nothing is installed by itself (server/utils/update.ts).
const RELEASE_KEYS = []
/** The keys in force; CREWDECK_RELEASE_KEYS (comma-separated) replaces them, only for scripts/releaseUpdate.test.mjs. */
export const releaseKeys = () => process.env.CREWDECK_RELEASE_KEYS !== undefined ? process.env.CREWDECK_RELEASE_KEYS.split(',').filter(Boolean) : RELEASE_KEYS

/** Is `signature` (base64) a signature of `bytes` by one of the keys? */
export function signedByUs(bytes, signature, keys = releaseKeys()) {
  const sig = Buffer.from(String(signature).trim(), 'base64')
  if (sig.length !== 64) return false
  return keys.some((k) => {
    try { return verify(null, bytes, createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }), sig) } catch { return false }
  })
}

export const API = () => (process.env.CREWDECK_RELEASES_API || 'https://api.github.com').replace(/\/+$/, '')
/** owner/name of a GitHub repository. */
export const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/
export const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/

const parts = v => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v))?.slice(1).map(Number) ?? null
/** Is version `a` newer than `b`? Anything that is not x.y.z is never newer. */
export function newer(a, b) {
  const x = parts(a)
  const y = parts(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/** Windows' own tar (bsdtar, reads and writes zip): Git's GNU tar may come first on the PATH, and it can't read a zip. */
export const tarExe = () => process.platform === 'win32' ? `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\tar.exe` : 'tar'

/** The archive scripts/bundle.mjs makes for one system. */
export const archiveName = (version, os, arch) => `crewdeck-${version}-${os}-${arch}.${os === 'win' ? 'zip' : 'tar.gz'}`

// The systems .github/workflows/release.yml builds for: a release is published only when each has its archive.
export const SYSTEMS = [['win', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64']]

/** Why a release (GitHub's API shape) may not be signed and published yet; empty when it may. It must still be a draft,
 *  with each system's archive and .sha256, every one uploaded by the release workflow (not by a person). */
export function draftProblems(release, version) {
  if (!release) return ['no such release: has the release workflow run?']
  if (!release.draft) return ['it is already published']
  const assets = new Map((release.assets ?? []).map(a => [a.name, a]))
  const problems = []
  for (const [os, arch] of SYSTEMS) for (const n of [archiveName(version, os, arch), `${archiveName(version, os, arch)}.sha256`]) {
    const a = assets.get(n)
    if (!a) problems.push(`${n} is missing: wait for the workflow to finish`)
    else if (a.uploader?.login !== 'github-actions[bot]') problems.push(`${n} was uploaded by ${a.uploader?.login ?? 'someone unknown'}, not by the release workflow`)
  }
  return problems
}

const headers = { 'accept': 'application/vnd.github+json', 'user-agent': 'crewdeck-updater', 'x-github-api-version': '2022-11-28' }
export async function getJson(url) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r.json()
}

/** A download address we accept: GitHub's own (it sends release files on to its file servers), or the test stand-in. */
export function trustedDownload(url) {
  try {
    const u = new URL(url)
    if (process.env.CREWDECK_RELEASES_API) return u.origin === new URL(API()).origin
    return u.protocol === 'https:' && u.hostname === 'github.com'
  } catch { return false }
}

/** Releases newer than this bundle that have its system's archive with its .sha256 (and its .sig once a key is known),
 *  newest first. Drafts and pre-releases are left out. */
export async function newerReleases(bundle) {
  const list = await getJson(`${API()}/repos/${bundle.repo}/releases?per_page=30`)
  return (Array.isArray(list) ? list : [])
    .filter(r => !r.draft && !r.prerelease && newer(r.tag_name, bundle.version))
    .map(r => ({ version: String(r.tag_name).replace(/^v/, ''), date: Date.parse(r.published_at) || 0, title: String(r.name || r.tag_name).trim(), assets: Array.isArray(r.assets) ? r.assets : [] }))
    .filter((r) => {
      const name = archiveName(r.version, bundle.os, bundle.arch)
      const needed = [name, `${name}.sha256`, ...(releaseKeys().length ? [`${name}.sig`] : [])]
      return needed.every(n => r.assets.some(a => a.name === n))
    })
    .sort((a, b) => newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0)
}

// ---- the swap's journal -------------------------------------------------------------------------------------------------
// setup.mjs updateRelease writes in .update-old/journal.json what it is about to change, before it changes it, and
// .update-old/complete once the new version is fully in place. A crash or power cut between the two leaves the journal
// without `complete`: the launcher's next start puts the old version back from it (recoverCutUpdate).
export const UPDATE_OLD = '.update-old'
/** Where the bundle's Node.js is, and the names it takes during a swap. */
export function nodePaths(win) {
  const file = join('runtime', win ? 'node.exe' : join('bin', 'node'))
  const at = s => file.replace(/node(\.exe)?$/, `node.${s}$1`)
  return { file, old: at('old'), next: at('new'), bad: at('bad') }
}

/** Deletes a Node.js file the swap is done with. On Windows one still running (the launcher and chat host started from it
 *  before an earlier update renamed it) can't be deleted, only renamed: it goes aside as node.old-<time>, which
 *  dropNodeLeftovers removes at the launcher's next start. */
export function removeNode(path) {
  try { rmSync(path, { force: true }) } catch {
    renameSync(path, path.replace(/(\.exe)?$/, `-${Date.now()}$1`))
  }
}
/** At the launcher's start: what swaps left beside the bundle's Node.js (node.old, node.new, node.bad, and their -<time>
 *  copies). One still in use stays for the next start. */
export function dropNodeLeftovers(root, win) {
  const dir = join(root, dirname(nodePaths(win).file))
  let names = []
  try { names = readdirSync(dir) } catch {}
  for (const n of names) if (/^node\.(old|new|bad)(-\d+)?(\.exe)?$/.test(n)) try { rmSync(join(dir, n), { recursive: true, force: true }) } catch {}
}

/** Deletes .update-old, journal.json first. `complete` is in the same folder: deleted first (a crash, a locked file), a
 *  journal without it would read as a cut update at the next start and undo part of one that had finished. */
export function dropUpdateOld(root) {
  const old = join(root, UPDATE_OLD)
  rmSync(join(old, 'journal.json'), { force: true })
  rmSync(old, { recursive: true, force: true, maxRetries: 3 })
}

/** A journal of one swap. Each step is written down before it is taken. It is written beside the journal, then renamed
 *  over it: a crash while writing leaves the last whole journal, never an empty or half-written one. */
export function swapJournal(root, win) {
  const steps = []
  const file = join(root, UPDATE_OLD, 'journal.json')
  return {
    note(step) {
      steps.push(step)
      const fd = openSync(`${file}.new`, 'w')
      try { writeSync(fd, JSON.stringify({ win, steps })); fsyncSync(fd) } finally { closeSync(fd) }
      renameSync(`${file}.new`, file)
    },
    complete() { writeFileSync(join(root, UPDATE_OLD, 'complete'), '') },
  }
}

/** Undoes what the journal says was (or was about to be) changed, last step first. Every step is safe to undo whether
 *  or not it was taken. Returns what could not be undone, and whether the new hook installer had started. */
export function restoreRelease(root) {
  const old = join(root, UPDATE_OLD)
  let journal
  // Unreadable: what was changed is unknown, so it is an error (recoverCutUpdate then keeps .update-old), never "nothing to undo".
  try { journal = JSON.parse(readFileSync(join(old, 'journal.json'), 'utf8')) } catch (e) { return { errors: [`journal.json could not be read: ${e.message}`], hook: false } }
  if (!Array.isArray(journal?.steps)) return { errors: ['journal.json has no steps'], hook: false }
  const node = nodePaths(journal.win)
  const errors = []
  const at = p => join(root, p)
  for (const step of [...journal.steps].reverse()) {
    try {
      if (step.t === 'move' && existsSync(join(old, step.e))) {
        // A file is renamed over the new one, so it is never missing (start.cmd); a folder can't be, it goes first.
        if (statSync(join(old, step.e)).isDirectory()) rmSync(at(step.e), { recursive: true, force: true })
        renameSync(join(old, step.e), at(step.e))
      } else if (step.t === 'add') rmSync(at(step.e), { recursive: true, force: true })
      else if (step.t === 'node') {
        rmSync(at(node.next), { force: true })
        if (existsSync(at(node.old))) {
          // The new one may be the Node.js running this (the launcher's start): it can't be deleted on Windows, only renamed.
          if (existsSync(at(node.bad))) removeNode(at(node.bad))
          if (existsSync(at(node.file))) renameSync(at(node.file), at(node.bad))
          renameSync(at(node.old), at(node.file))
        }
      } else if (step.t === 'output') rmSync(at('.output-next'), { recursive: true, force: true })
    } catch (e) { errors.push(`${step.e ?? step.t}: ${e.message}`) }
  }
  return { errors, hook: journal.steps.some(s => s.t === 'hook') }
}

/** A build waiting in .output-next (Settings → Rebuild and restart, or a release bundle's update) takes .output's place.
 *  Only while no server runs from .output. Returns whether it swapped. Called when the server restarts, and in a release
 *  bundle at the launcher's start too: an update can finish without the restart (Crewdeck or the computer stopped), and
 *  a crash between the two renames here leaves no .output, only .output-old and .output-next. */
export function swapBuild(root) {
  const next = join(root, '.output-next')
  if (!existsSync(join(next, 'server', 'index.mjs'))) return false
  const cur = join(root, '.output')
  const old = join(root, '.output-old')
  // No .output: a swap cut short, and .output-old is the only build there is until .output-next is in.
  if (existsSync(cur)) rmSync(old, { recursive: true, force: true })
  for (let i = 0; ; i++) {
    try { if (existsSync(cur)) renameSync(cur, old); break } catch (err) {
      if (i >= 20) throw err
      spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)']) // Windows may hold the old server's files a moment longer
    }
  }
  try { renameSync(next, cur) } catch (err) { if (existsSync(old)) renameSync(old, cur); throw err }
  rmSync(old, { recursive: true, force: true, maxRetries: 5 })
  return true
}

/** At the launcher's start, in a release bundle: an update cut short (no `complete`) is undone, and the old version's
 *  hook installed again if the new one's had started. Returns null when there was nothing to undo. */
export function recoverCutUpdate(root) {
  const old = join(root, UPDATE_OLD)
  if (!existsSync(join(old, 'journal.json')) || existsSync(join(old, 'complete'))) return null
  const r = restoreRelease(root)
  if (r.hook && !r.errors.length) {
    const hook = spawnSync(process.execPath, [join(root, 'scripts', 'setup.mjs'), 'install', '--from=release'], { cwd: root, stdio: 'inherit' })
    if (hook.status !== 0) r.errors.push('the hook of the version you had was not installed again')
  }
  if (!r.errors.length) dropUpdateOld(root)
  return r
}
