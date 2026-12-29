// The last net under a Crew theme (ADR 0039): one that freezes or crashes the page is not tried for ever. Before a theme is drawn a mark
// is written; a few seconds after its first picture it is taken away. A page that hangs can't do that. Two marks left by pages that are
// gone: the robots. Each page has its own mark and holds a lock of the same name, so a page that is still open is not taken for a crash.
import { reactive } from 'vue'
import type { CrewTheme } from '#shared/crewTheme'

const KEY = 'observer:crew-trying:'
const TRIES = 2
const PAGE = crypto.randomUUID()
const keyOf = (t: CrewTheme) => `${KEY}${t.id} ${t.version}`
const marksOf = (prefix: string) => Object.keys(localStorage).filter(k => k.startsWith(`${prefix} `))
/** May it be drawn: asked once for each theme on this page. */
const asked = new Map<string, Promise<boolean>>()
/** This page's marks, each with what lets go of its lock. */
const trying = new Map<string, () => void>()
/** Why a theme's robots are shown instead, by the theme's id (Crew theme window). */
export const themeTrouble = reactive<Record<string, 'stopped' | 'broken'>>({})

/** The lock first, then the mark: a mark without a lock is of a page that is gone. The browser lets go of a lock when its page ends or crashes. */
async function mark(name: string) {
  await new Promise<void>((held, failed) => {
    navigator.locks.request(name, () => new Promise<void>((free) => { trying.set(name, free); held() })).catch(failed)
  })
  localStorage.setItem(name, '1')
}
function unmark(name: string) {
  localStorage.removeItem(name)
  trying.get(name)?.()
  trying.delete(name)
}

/** Every mark of a theme, and this page's lock even when another page took the mark away. */
const clear = (key: string) => { for (const name of new Set([...marksOf(key), `${key} ${PAGE}`])) unmark(name) }

/** May this theme be drawn? Marks the try. */
export function tryTheme(t: CrewTheme): Promise<boolean> {
  const key = keyOf(t)
  if (!asked.has(key)) {
    asked.set(key, (async () => {
      const marks = marksOf(key)
      const open = new Set((await navigator.locks.query()).held?.map(l => l.name))
      // Looked at again: a page that finished in between took its mark away before its lock.
      if (marks.filter(m => !open.has(m) && localStorage.getItem(m)).length >= TRIES) { themeTrouble[t.id] = 'stopped'; return false }
      await mark(`${key} ${PAGE}`)
      return true
    })())
  }
  return asked.get(key)!
}
/** It is on the screen and the page still answers. */
export function themeWorks(t: CrewTheme) {
  clear(keyOf(t))
  Reflect.deleteProperty(themeTrouble, t.id)
}
/** It said itself what is wrong: nothing hangs. */
export function themeBroken(t: CrewTheme) {
  clear(keyOf(t))
  asked.delete(keyOf(t))
  themeTrouble[t.id] = 'broken'
}
/** Another chance, on the user's word. */
export function forgiveTheme(id: string) {
  marksOf(`${KEY}${id}`).forEach(unmark)
  for (const key of asked.keys()) if (key.startsWith(`${KEY}${id} `)) asked.delete(key)
  Reflect.deleteProperty(themeTrouble, id)
}
// A window closed or reloaded in these seconds is not a crash.
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { for (const name of [...trying.keys()]) unmark(name) })
