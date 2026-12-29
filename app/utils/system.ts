// Which system the dashboard runs on (browser and server are the same machine): only for names and key labels.
export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
export const systemName = isMac ? 'macOS' : 'Windows'
export const fileManager = isMac ? 'Finder' : 'Explorer'

declare const __PATH_CASE__: boolean // nuxt.config.ts, from the system the server runs on
/** A path to compare or use as a key: case counts on Linux only. The page's version of the server's folderKey(). */
export const foldCase = (path: string) => typeof __PATH_CASE__ !== 'undefined' && __PATH_CASE__ ? path : path.toLowerCase()
