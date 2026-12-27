#!/usr/bin/env node
// Signs and publishes a release (ADR 0042), on the owner's own computer: the private key never goes to GitHub, so a tag
// pushed by someone else (or a bad package in the build) can't produce a release that installed copies accept.
//   node scripts/sign-release.mjs v1.2.3 --key=~/.crewdeck-release-key/crewdeck-release.key
//   node scripts/sign-release.mjs v1.2.3 --no-key     only while scripts/release.mjs lists no key: publishes it unsigned
//   --repo=<owner/name>  another repository than the checkout's "origin";  --yes  don't ask before signing
// The release workflow (.github/workflows/release.yml) leaves a draft with each system's archive and its .sha256. This:
//   1. checks that the tag on GitHub is the commit checked out here (the code you have),
//   2. checks the draft has every system's archive, each uploaded by GitHub Actions, and downloads them,
//   3. checks each against its .sha256, shows them, and asks before going on,
//   4. signs each (<archive>.sig), checks the signature, uploads it, and publishes the release.
// Needs `gh`, signed in with write access to the repository.
import { spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { archiveName, draftProblems, releaseKeys, REPO, signedByUs, SYSTEMS } from './release.mjs'

const args = process.argv.slice(2)
const option = n => args.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3)
const stop = (msg) => { console.error(`[release] ${msg}`); process.exit(1) }
const gh = (...a) => {
  const r = spawnSync('gh', a, { encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.error) stop(`gh did not run (${r.error.message}). Install the GitHub CLI and sign in: gh auth login`)
  if (r.status !== 0) stop(`gh ${a.slice(0, 2).join(' ')} failed: ${(r.stderr || r.stdout).trim()}`)
  return r.stdout
}

const tag = args.find(a => /^v\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(a))
if (!tag) stop('Name the release tag, like v1.2.3.')
const version = tag.slice(1)
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
if (pkg.version !== version) stop(`package.json here is ${pkg.version}, not ${version}: check out the tag first (git checkout ${tag}).`)

// The key: from a file on this computer, never from GitHub.
let key = null
let pub = null
if (args.includes('--no-key')) {
  if (releaseKeys().length) stop('scripts/release.mjs lists release keys: every copy would refuse an unsigned release. Use --key=<file>.')
} else {
  const file = option('key')?.replace(/^~(?=$|[\\/])/, homedir())
  if (!file) stop('Give the private key: --key=<file> (or --no-key while scripts/release.mjs lists no key).')
  try { key = createPrivateKey(readFileSync(file)) } catch (e) { stop(`${file} is not a private key (${e.message}).`) }
  if (key.asymmetricKeyType !== 'ed25519') stop(`${file} is not an Ed25519 key.`)
  pub = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')
  // Once Crewdeck knows its keys, a release signed with any other would be refused by every copy: stop here instead.
  if (releaseKeys().length && !releaseKeys().includes(pub)) stop(`This key (${pub}) is not one of the keys in scripts/release.mjs, so Crewdeck would refuse what it signs.`)
}

const repo = option('repo') || JSON.parse(gh('repo', 'view', '--json', 'nameWithOwner')).nameWithOwner
if (!REPO.test(repo)) stop(`${repo} is not owner/name.`)

// 1. The tag is the code checked out here.
const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
const tagged = gh('api', `repos/${repo}/commits/${tag}`, '--jq', '.sha').trim()
if (!head || tagged !== head) stop(`${tag} on GitHub is ${tagged.slice(0, 12)}, but this checkout is ${head.slice(0, 12) || 'not a git checkout'}. Check out the commit you mean to release.`)

// 2. The draft, with every system's archive, uploaded by the workflow.
const releases = JSON.parse(gh('api', `repos/${repo}/releases?per_page=50`))
const release = releases.find(r => r.tag_name === tag)
const problems = draftProblems(release, version)
if (problems.length) stop(`${tag} can't be signed and published:\n  ${problems.join('\n  ')}`)
const names = SYSTEMS.map(([os, arch]) => archiveName(version, os, arch))

const dir = mkdtempSync(join(tmpdir(), 'crewdeck-release-'))
try {
  gh('release', 'download', tag, '--repo', repo, '--dir', dir, ...names.flatMap(n => ['--pattern', n, '--pattern', `${n}.sha256`]))

  // 3. Each matches its checksum; the person signing sees what they sign.
  const files = names.map((n) => {
    const bytes = readFileSync(join(dir, n))
    const sha = createHash('sha256').update(bytes).digest('hex')
    const want = readFileSync(join(dir, `${n}.sha256`), 'utf8').trim().split(/\s+/)[0]?.toLowerCase()
    if (sha !== want) stop(`${n} does not match its .sha256.`)
    return { n, bytes, sha }
  })
  console.log(`\n${repo} ${tag} = ${head}\n`)
  for (const f of files) console.log(`  ${f.n}  ${(f.bytes.length / 1048576).toFixed(1)} MB  sha256 ${f.sha}`)
  console.log(key ? `\nSigned with ${pub}` : '\nNot signed (scripts/release.mjs lists no key yet).')
  if (!args.includes('--yes')) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    const yes = /^y(es)?$/i.test((await rl.question(`${key ? 'Sign and publish' : 'Publish'} ${tag}? [y/N] `)).trim())
    rl.close()
    if (!yes) stop('Nothing signed or published.')
  }

  // 4. Sign, check, upload, publish.
  if (key) {
    const sigs = files.map((f) => {
      const sig = sign(null, f.bytes, key).toString('base64')
      if (!signedByUs(f.bytes, sig, [pub])) stop(`${f.n}: the signature does not check out.`)
      writeFileSync(join(dir, `${f.n}.sig`), `${sig}\n`)
      return join(dir, `${f.n}.sig`)
    })
    gh('release', 'upload', tag, '--repo', repo, '--clobber', ...sigs)
    console.log(`[release] ${sigs.length} signatures uploaded.`)
  }
  gh('release', 'edit', tag, '--repo', repo, '--draft=false')
  console.log(`[release] ${tag} is published: https://github.com/${repo}/releases/tag/${tag}`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
