// A release bundle's update (ADR 0041) without GitHub or Crewdeck itself: a small stand-in bundle in a temp folder is
// updated with `setup.mjs update --release` from a local server that answers like GitHub's releases API.
// No network, no Claude calls, nothing outside a temp folder; a few seconds.
// Run: node scripts/releaseUpdate.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '..')
const work = mkdtempSync(join(tmpdir(), 'crewdeck-release-'))
const OS = { win32: 'win', darwin: 'darwin', linux: 'linux' }[process.platform]
const ARCH = process.arch
const win = OS === 'win'
const nodeFile = win ? 'runtime/node.exe' : 'runtime/bin/node'
const ext = win ? 'zip' : 'tar.gz'
const nameOf = v => `crewdeck-${v}-${OS}-${ARCH}`
const startFile = `start.${win ? 'cmd' : 'command'}`
const { tarExe } = await import('./release.mjs')

/** A stand-in bundle: the real setup.mjs, paths.mjs and release.mjs; everything else small text files. */
function makeBundle(dir, version, { hookFails = false, node = 'node-a' } = {}) {
  const put = (f, text) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text) }
  for (const f of ['setup.mjs', 'paths.mjs', 'release.mjs']) cpSync(join(repo, 'scripts', f), join(dir, 'scripts', f))
  put('scripts/desk.mjs', `// desk ${version}\n`)
  put('hooks/hook.mjs', `// hook ${version}\n`)
  put('hooks/install.mjs', hookFails ? 'process.exit(1)\n' : `import { writeFileSync } from 'node:fs'\nwriteFileSync('hook-ran', ${JSON.stringify(version)})\n`)
  put('.output/server/index.mjs', `// server ${version}\n`)
  put(nodeFile, node)
  put('runtime/LICENSE', 'node licence\n')
  put(startFile, `start ${version}\n`) // changed in every version: swapped as a single file
  put('crewdeck-bundle.json', JSON.stringify({ version, os: OS, arch: ARCH, node: '1', repo: 'test/crewdeck' }))
}
const sha = b => createHash('sha256').update(b).digest('hex')
const keyPair = () => generateKeyPairSync('ed25519')
const ours = keyPair()
const theirs = keyPair()
const pub = ours.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')

// Releases: 1.1.0 (good), 1.2.0 (bad checksum), 1.3.0 (its hook installer fails), a draft, a pre-release, an old one,
// and one without this system's archive.
const files = new Map()
function release(version, opts = {}) {
  const src = join(work, 'src', version)
  makeBundle(join(src, nameOf(version)), version, opts)
  const archive = join(work, `${nameOf(version)}.${ext}`)
  const r = spawnSync(tarExe(), win ? ['-a', '-cf', archive, '-C', src, nameOf(version)] : ['-czf', archive, '-C', src, nameOf(version)])
  assert.equal(r.status, 0, String(r.stderr))
  const bytes = readFileSync(archive)
  files.set(`${nameOf(version)}.${ext}`, bytes)
  files.set(`${nameOf(version)}.${ext}.sha256`, Buffer.from(`${opts.badSum ? sha(Buffer.from('x')) : sha(bytes)}  ${nameOf(version)}.${ext}\n`))
  if (opts.signer) files.set(`${nameOf(version)}.${ext}.sig`, Buffer.from(`${sign(null, bytes, opts.signer.privateKey).toString('base64')}\n`))
}
release('1.1.0', { node: 'node-b' })
release('1.2.0', { badSum: true })
release('1.3.0', { hookFails: true })
release('1.4.0', { signer: ours })
release('1.5.0', { signer: theirs })

const server = createServer((req, res) => {
  const base = `http://127.0.0.1:${server.address().port}`
  const assets = v => [`${nameOf(v)}.${ext}`, `${nameOf(v)}.${ext}.sha256`, `${nameOf(v)}.${ext}.sig`].filter(n => files.has(n)).map(name => ({ name, browser_download_url: `${base}/dl/${name}` }))
  const rel = (v, extra = {}) => ({ tag_name: `v${v}`, name: `Crewdeck ${v}`, published_at: '2026-12-26T00:00:00Z', draft: false, prerelease: false, assets: assets(v), ...extra })
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)) }
  const url = new URL(req.url, base)
  if (url.pathname === '/repos/test/crewdeck/releases') return send(200, [rel('1.1.0'), rel('9.0.0', { draft: true }), rel('8.0.0', { prerelease: true }), rel('0.9.0'), { ...rel('2.0.0'), assets: [] }])
  const tag = /^\/repos\/test\/crewdeck\/releases\/tags\/v(.+)$/.exec(url.pathname)
  if (tag) return send(200, rel(tag[1]))
  const dl = /^\/dl\/(.+)$/.exec(url.pathname)
  if (dl && files.has(dl[1])) { res.writeHead(200); return res.end(files.get(dl[1])) }
  send(404, { message: 'Not Found' })
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
process.env.CREWDECK_RELEASES_API = `http://127.0.0.1:${server.address().port}`
process.env.CREWDECK_RELEASE_KEYS = '' // the list below: no key, whatever scripts/release.mjs holds by then
const env = { ...process.env, HOME: work, USERPROFILE: work }

const copy = join(work, 'copy')
const read = f => readFileSync(join(copy, f), 'utf8')
// keys: the public keys this version knows (CREWDECK_RELEASE_KEYS); '' = none, so only the SHA-256 is checked.
const update = (v, keys = '', extraEnv = {}) => new Promise(resolve => {
  // Asynchronous: the stand-in server answers in this same process.
  import('node:child_process').then(({ spawn }) => {
    const p = spawn(process.execPath, ['scripts/setup.mjs', 'update', `--release=${v}`], { cwd: copy, env: { ...env, CREWDECK_RELEASE_KEYS: keys, ...extraEnv } })
    let out = ''
    p.stdout.on('data', d => out += d)
    p.stderr.on('data', d => out += d)
    p.on('exit', status => resolve({ status, out }))
  })
})
const fresh = () => { rmSync(copy, { recursive: true, force: true }); makeBundle(copy, '1.0.0') }

let failed = 0
async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`) } catch (err) { failed++; console.log(`FAIL ${name}\n     ${String(err.message).split('\n').join('\n     ')}`) }
}
const { dropNodeLeftovers, dropUpdateOld, newer, newerReleases, recoverCutUpdate, signedByUs, swapBuild, trustedDownload } = await import('./release.mjs')

await test('versions: x.y.z compared part by part; anything else is never newer', () => {
  assert.equal(newer('1.10.0', '1.9.9'), true)
  assert.equal(newer('v2.0.0', '1.99.99'), true)
  assert.equal(newer('1.0.0', '1.0.0'), false)
  assert.equal(newer('1.0.0-beta', '0.1.0'), false)
})

await test('the list: newer, finished releases with this system\'s archive only', async () => {
  const list = await newerReleases({ version: '1.0.0', os: OS, arch: ARCH, repo: 'test/crewdeck' })
  assert.deepEqual(list.map(r => r.version), ['1.1.0'])
})

await test('downloads only from the API\'s own host', () => {
  assert.equal(trustedDownload(`${process.env.CREWDECK_RELEASES_API}/dl/x`), true)
  assert.equal(trustedDownload('https://example.com/x'), false)
})

await test('an update: new files in place, the build as .output-next, the new Node.js beside the old one, the hook run', async () => {
  fresh()
  const r = await update('1.1.0')
  assert.equal(r.status, 0, r.out)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.1.0')
  assert.equal(read('scripts/desk.mjs'), '// desk 1.1.0\n')
  assert.equal(read('.output/server/index.mjs'), '// server 1.0.0\n', 'the running build is left for the launcher')
  assert.equal(read('.output-next/server/index.mjs'), '// server 1.1.0\n')
  assert.equal(read(nodeFile), 'node-b')
  assert.equal(read(nodeFile.replace(/node(\.exe)?$/, 'node.old$1')), 'node-a')
  assert.equal(read('hook-ran'), '1.1.0')
  assert.equal(read(startFile), 'start 1.1.0\n')
  assert.equal(existsSync(join(copy, '.update-next')) || existsSync(join(copy, '.update-old')), false)
})

await test('a wrong checksum: nothing changed', async () => {
  fresh()
  const r = await update('1.2.0')
  assert.notEqual(r.status, 0)
  assert.match(r.out, /does not match its SHA-256/)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.0.0')
  assert.equal(existsSync(join(copy, '.output-next')), false)
})

await test('a step that fails after the swap: the old version is back', async () => {
  fresh()
  const r = await update('1.3.0')
  assert.notEqual(r.status, 0)
  assert.match(r.out, /the version you had is back/)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.0.0')
  assert.equal(read('hooks/install.mjs').includes('writeFileSync'), true)
  assert.equal(read(nodeFile), 'node-a')
  assert.equal(existsSync(join(copy, '.output-next')), false)
})

await test('an update cut short (crash before the end): the next start puts the old version back', async () => {
  fresh()
  const r = await update('1.1.0', '', { CREWDECK_TEST_CUT_UPDATE: '1' })
  assert.equal(r.status, 9, r.out)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.1.0', 'the swap had happened')
  assert.equal(existsSync(join(copy, '.update-old', 'complete')), false)
  assert.equal(existsSync(join(copy, '.update-old', 'journal.json.new')), false, 'the journal is renamed into place')
  assert.equal(readFileSync(join(copy, '.update-old', startFile), 'utf8'), 'start 1.0.0\n', 'a changed file is copied out, not moved')
  const cut = recoverCutUpdate(copy)
  assert.deepEqual(cut.errors, [])
  assert.equal(cut.hook, true)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.0.0')
  assert.equal(read('scripts/desk.mjs'), '// desk 1.0.0\n')
  assert.equal(read(startFile), 'start 1.0.0\n')
  assert.equal(read(nodeFile), 'node-a')
  assert.equal(existsSync(join(copy, '.output-next')), false)
  assert.equal(existsSync(join(copy, '.update-old')), false)
  assert.equal(read('hook-ran'), '1.0.0', 'the old version\'s hook installed again')
  assert.equal(recoverCutUpdate(copy), null, 'nothing left to undo')
})

await test('an unreadable journal (crash while writing it): an error, and .update-old is kept', async () => {
  fresh()
  assert.equal((await update('1.1.0', '', { CREWDECK_TEST_CUT_UPDATE: '1' })).status, 9)
  writeFileSync(join(copy, '.update-old', 'journal.json'), '')
  const cut = recoverCutUpdate(copy)
  assert.equal(cut.errors.length, 1)
  assert.match(cut.errors[0], /journal\.json could not be read/)
  assert.equal(existsSync(join(copy, '.update-old', 'scripts', 'desk.mjs')), true, 'the old files are still there')
})

await test('cut while scripts/ was swapped: the start file puts it back, then the launcher undoes the rest', () => {
  fresh()
  // The old launcher, standing in for desk.mjs: it runs the recovery the real one runs at its start.
  writeFileSync(join(copy, 'scripts', 'desk.mjs'), "import { recoverCutUpdate } from './release.mjs'\nconsole.log('desk 1.0.0', JSON.stringify(recoverCutUpdate(process.cwd())))\n")
  cpSync(join(repo, startFile), join(copy, startFile))
  rmSync(join(copy, 'runtime'), { recursive: true, force: true }) // the start file then uses the Node.js on the PATH
  mkdirSync(join(copy, '.update-old'))
  writeFileSync(join(copy, '.update-old', 'journal.json'), JSON.stringify({ win, steps: [{ t: 'move', e: 'scripts' }] }))
  renameSync(join(copy, 'scripts'), join(copy, '.update-old', 'scripts'))
  const r = win
    ? spawnSync('cmd.exe', ['/d', '/c', startFile], { cwd: copy, env, input: '', encoding: 'utf8' })
    : spawnSync('/bin/sh', [startFile], { cwd: copy, env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /desk 1\.0\.0 \{"errors":\[\],"hook":false\}/)
  assert.equal(existsSync(join(copy, 'scripts', 'release.mjs')), true)
  assert.equal(existsSync(join(copy, '.update-old')), false)
})

await test('a finished update whose server never restarted: the next start swaps its build in', async () => {
  fresh()
  assert.equal((await update('1.1.0')).status, 0)
  assert.equal(recoverCutUpdate(copy), null)
  assert.equal(swapBuild(copy), true)
  assert.equal(read('.output/server/index.mjs'), '// server 1.1.0\n')
  assert.equal(existsSync(join(copy, '.output-next')) || existsSync(join(copy, '.output-old')), false)
  assert.equal(swapBuild(copy), false, 'nothing waiting any more')
})

await test('a crash inside the build swap (no .output): the next start finishes it', () => {
  fresh()
  renameSync(join(copy, '.output'), join(copy, '.output-old'))
  mkdirSync(join(copy, '.output-next', 'server'), { recursive: true })
  writeFileSync(join(copy, '.output-next', 'server', 'index.mjs'), '// server 1.1.0\n')
  assert.equal(swapBuild(copy), true)
  assert.equal(read('.output/server/index.mjs'), '// server 1.1.0\n')
  assert.equal(existsSync(join(copy, '.output-old')), false)
})

await test('a second update with a new Node.js while the first one\'s node.old still runs (Windows): it goes aside', async () => {
  fresh()
  const nodeOld = nodeFile.replace(/node(\.exe)?$/, 'node.old$1')
  // Stand-in for a running node.old.exe, which Windows won't delete: a folder with a file in it can't be deleted unforced either.
  mkdirSync(join(copy, nodeOld)); writeFileSync(join(copy, nodeOld, 'busy'), '')
  const r = await update('1.1.0')
  assert.equal(r.status, 0, r.out)
  assert.equal(read(nodeFile), 'node-b')
  assert.equal(read(nodeOld), 'node-a')
  const dir = join(copy, nodeFile, '..')
  assert.equal(readdirSync(dir).filter(n => /^node\.old-\d+/.test(n)).length, 1, 'the busy one renamed aside')
  dropNodeLeftovers(copy, win)
  assert.deepEqual(readdirSync(dir).filter(n => /^node\.(old|new|bad)/.test(n)), [], 'all gone at the next start')
  assert.equal(read(nodeFile), 'node-b')
})

await test('an earlier update whose undo did not finish: the next update refuses and keeps its backup', async () => {
  fresh()
  mkdirSync(join(copy, '.update-old', 'scripts'), { recursive: true })
  writeFileSync(join(copy, '.update-old', 'journal.json'), JSON.stringify({ win, steps: [{ t: 'move', e: 'scripts' }] }))
  const r = await update('1.1.0')
  assert.notEqual(r.status, 0)
  assert.match(r.out, /not fully undone/)
  assert.equal(existsSync(join(copy, '.update-old', 'journal.json')), true)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.0.0')
})

if (!win) await test('.update-old deleted journal first: a delete stopped half way never reads as a cut update', () => {
  fresh()
  const old = join(copy, '.update-old')
  // What a finished update leaves; hooks/ can't be emptied (as a file Windows holds open), so the delete stops there.
  mkdirSync(join(old, 'hooks'), { recursive: true })
  writeFileSync(join(old, 'hooks', 'hook.mjs'), '')
  writeFileSync(join(old, 'journal.json'), JSON.stringify({ win, steps: [{ t: 'add', e: 'scripts' }] }))
  writeFileSync(join(old, 'complete'), '')
  chmodSync(join(old, 'hooks'), 0o500)
  try { dropUpdateOld(copy) } catch {}
  chmodSync(join(old, 'hooks'), 0o700)
  assert.equal(existsSync(join(old, 'journal.json')), false)
  assert.equal(recoverCutUpdate(copy), null, 'nothing is undone')
  assert.equal(existsSync(join(copy, 'scripts', 'setup.mjs')), true, 'the "add" step was not replayed')
})

if (win) await test('start.cmd replaced while it runs (an update): cmd never reads the new one', () => {
  fresh()
  cpSync(join(repo, startFile), join(copy, startFile))
  rmSync(join(copy, 'runtime'), { recursive: true, force: true })
  // The launcher swaps in a longer start.cmd, as an update does, then exits.
  const next = `@echo off\r\nrem ${'x'.repeat(400)}\r\necho NEW-START-RAN\r\necho NEW-START-RAN\r\necho NEW-START-RAN\r\n`
  writeFileSync(join(copy, 'scripts', 'desk.mjs'), `import { renameSync, writeFileSync } from 'node:fs'\nwriteFileSync('start.next', ${JSON.stringify(next)})\nrenameSync('start.next', 'start.cmd')\nconsole.log('desk ran')\n`)
  const r = spawnSync('cmd.exe', ['/d', '/c', startFile], { cwd: copy, env, input: '', encoding: 'utf8' })
  assert.match(r.stdout, /desk ran/)
  assert.doesNotMatch(r.stdout + r.stderr, /NEW-START-RAN/)
})

await test('a finished update is never undone by the next start', async () => {
  fresh()
  assert.equal((await update('1.1.0')).status, 0)
  assert.equal(recoverCutUpdate(copy), null)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.1.0')
})

await test('a version that is not x.y.z, or not released: refused, nothing changed', async () => {
  fresh()
  assert.notEqual((await update('1.1')).status, 0)
  const r = await update('7.7.7')
  assert.notEqual(r.status, 0)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.0.0')
})

await test('with a key: a release signed with it goes in', async () => {
  fresh()
  const r = await update('1.4.0', pub)
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /Signature checked/)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.4.0')
})

await test('with a key: an unsigned release, or one signed with another key, is refused and nothing changes', async () => {
  fresh()
  let r = await update('1.1.0', pub)
  assert.notEqual(r.status, 0)
  assert.match(r.out, /is not signed, so it was not used/)
  r = await update('1.5.0', pub)
  assert.notEqual(r.status, 0)
  assert.match(r.out, /not signed with Crewdeck's key/)
  assert.equal(JSON.parse(read('crewdeck-bundle.json')).version, '1.0.0')
  assert.equal(existsSync(join(copy, '.output-next')), false)
})

await test('signing: only a finished draft, every archive from the workflow', async () => {
  const { draftProblems, SYSTEMS, archiveName } = await import('./release.mjs')
  const asset = (name, login = 'github-actions[bot]') => ({ name, uploader: { login } })
  const all = SYSTEMS.flatMap(([os, arch]) => [asset(archiveName('1.2.3', os, arch)), asset(`${archiveName('1.2.3', os, arch)}.sha256`)])
  assert.deepEqual(draftProblems({ draft: true, assets: all }, '1.2.3'), [])
  assert.match(draftProblems({ draft: false, assets: all }, '1.2.3').join(), /already published/)
  assert.match(draftProblems(undefined, '1.2.3').join(), /no such release/)
  assert.match(draftProblems({ draft: true, assets: all.slice(2) }, '1.2.3').join(), /missing/)
  assert.match(draftProblems({ draft: true, assets: [...all.slice(1), asset(all[0].name, 'mallory')] }, '1.2.3').join(), /uploaded by mallory/)
})

await test('the signing script refuses before asking GitHub: another version, no key, a key Crewdeck does not know', () => {
  const sign = (a, keys) => spawnSync(process.execPath, [join(repo, 'scripts', 'sign-release.mjs'), ...a], { env: { ...process.env, CREWDECK_RELEASE_KEYS: keys, PATH: '' }, encoding: 'utf8' })
  const v = `v${JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version}`
  const keyFile = join(work, 'key.pem')
  writeFileSync(keyFile, ours.privateKey.export({ type: 'pkcs8', format: 'pem' }))
  let r = sign(['v99.0.0', `--key=${keyFile}`], pub)
  assert.notEqual(r.status, 0); assert.match(r.stderr, /package\.json here is/)
  r = sign([v], pub)
  assert.notEqual(r.status, 0); assert.match(r.stderr, /--key=<file>/)
  r = sign([v, '--no-key'], pub)
  assert.notEqual(r.status, 0); assert.match(r.stderr, /refuse an unsigned release/)
  r = sign([v, `--key=${keyFile}`], 'AAAA')
  assert.notEqual(r.status, 0); assert.match(r.stderr, /not one of the keys/)
})

server.close()
rmSync(work, { recursive: true, force: true })
if (failed) { console.log(`\n${failed} failed`); process.exit(1) }
