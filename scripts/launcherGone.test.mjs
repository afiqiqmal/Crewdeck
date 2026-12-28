// The launcher is killed (a crash, Task Manager): the server and the chat host end too, so the next start is a fresh one.
// A server left on its port would be taken for a running Crewdeck, with no chat host behind it. No Claude call, ~10 s.
// Needs a build (npx nuxt build). Own chat host on :4328 and server on :4329, own data folder.
//   node scripts/launcherGone.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HOST_PORT = 4328
const PORT = 4329
const work = mkdtempSync(join(tmpdir(), 'observer-launcher-'))
const answers = port => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)
const wait = async (fn, ms, what) => {
  for (const t = Date.now(); Date.now() - t < ms; await new Promise(r => setTimeout(r, 250))) if (await fn()) return
  throw new Error(`timeout: ${what}`)
}

assert.ok(existsSync(join(root, '.output', 'server', 'index.mjs')), 'a build (npx nuxt build)')
assert.deepEqual([await answers(HOST_PORT), await answers(PORT)], [false, false], 'the test ports are free')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^OBSERVER_/.test(k)))
const launcher = spawn(process.execPath, [join(root, 'scripts', 'desk.mjs'), '--no-window'], {
  cwd: root, stdio: 'ignore',
  env: { ...env, OBSERVER_PORT: String(PORT), OBSERVER_DESK_HOST_PORT: String(HOST_PORT), OBSERVER_DATA_DIR: join(work, 'data'), OBSERVER_SPOOL_DIR: join(work, 'spool'), OBSERVER_TOKEN: 't'.repeat(48) },
})
try {
  await wait(async () => await answers(PORT) && await answers(HOST_PORT), 30_000, 'Crewdeck started')
  launcher.kill('SIGKILL')
  await wait(async () => !await answers(PORT), 10_000, 'the server ends with the launcher')
  await wait(async () => !await answers(HOST_PORT), 10_000, 'the chat host ends with the launcher')
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
  console.log('launcherGone.test: ok')
} finally {
  launcher.kill()
}
