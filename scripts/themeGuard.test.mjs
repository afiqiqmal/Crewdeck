// When a Crew theme counts as one that stopped the page (app/lib/themeGuard.ts): after two pages that froze or crashed, never because of
// other pages that are open. Each page is the module loaded again, on a stand-in for the storage and the locks the pages share.
import assert from 'node:assert/strict'

const locks = new Map()
const storage = Object.defineProperties({}, {
  getItem: { value: k => storage[k] ?? null }, setItem: { value: (k, v) => { storage[k] = String(v) } }, removeItem: { value: (k) => { delete storage[k] } }
})
let current // the page whose code runs while it loads
const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
set('localStorage', storage)
set('navigator', { locks: {
  request: async (name, work) => { locks.set(name, true); try { await work({ name }) } finally { locks.delete(name) } },
  query: async () => ({ held: [...locks.keys()].map(name => ({ name })) })
} })
set('window', { addEventListener: (_, f) => { current.close = f } })

let n = 0
async function page() {
  current = {}
  const me = current
  const before = new Set()
  Object.assign(me, await import(`../app/lib/themeGuard.ts?page=${++n}`))
  /** Frozen and closed by force, or crashed: nothing of its code runs, the browser lets go of its locks. */
  me.crash = () => { for (const name of me.mine) locks.delete(name) }
  me.open = async (t) => { for (const l of locks.keys()) before.add(l); const may = await me.tryTheme(t); me.mine = [...locks.keys()].filter(l => !before.has(l)); return may }
  return me
}
const cat = { id: 'folder--cat', version: 'v1' }
const reset = () => { locks.clear(); for (const k of Object.keys(storage)) delete storage[k] }

// Five windows with the same theme, none of them drawn yet (a tab in the background draws nothing).
const open = []
for (let i = 0; i < 5; i++) { const p = await page(); assert.equal(await p.open(cat), true, `window ${i + 1}`); open.push(p) }
assert.equal(await open[0].tryTheme(cat), true)
open[0].themeWorks(cat)
assert.equal(Object.keys(storage).length, 0)

// Two crashes: the robots, also in the next page, until the user says Try again.
reset()
for (let i = 0; i < 2; i++) { const p = await page(); assert.equal(await p.open(cat), true, `try ${i + 1}`); p.crash() }
for (let i = 0; i < 2; i++) { const p = await page(); assert.equal(await p.open(cat), false); assert.equal(p.themeTrouble[cat.id], 'stopped') }
const last = await page()
assert.equal(await last.open(cat), false)
assert.equal(await last.tryTheme({ ...cat, version: 'v2' }), true, 'a new version gets its own chance')
last.forgiveTheme(cat.id)
assert.equal(await last.tryTheme(cat), true)
assert.equal(last.themeTrouble[cat.id], undefined)

// Closed or reloaded in the first seconds, however often: not a crash. One real crash before it still counts.
reset()
const crashed = await page(); await crashed.open(cat); crashed.crash()
for (let i = 0; i < 3; i++) { const p = await page(); assert.equal(await p.open(cat), true); p.close() }
assert.equal(Object.keys(storage).length, 1)
const second = await page(); await second.open(cat); second.crash()
assert.equal(await (await page()).open(cat), false)
console.log('themeGuard: ok')
