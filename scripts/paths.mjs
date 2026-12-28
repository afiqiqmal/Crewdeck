// Where Crewdeck keeps its data and finds a browser for its window, per system. Shared by the launcher and the setup
// (and the server, for the Linux terminals).
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join } from 'node:path'

/** The folder that holds the per-user app folders ("the-observer" inside it is ours). */
export function localBase(env = process.env) {
  if (process.platform === 'win32') return env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support')
  return env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
}

/** Full path of a program on the PATH, or undefined. */
export function onPath(name, env = process.env) {
  for (const d of (env.PATH || '').split(delimiter).filter(Boolean)) { try { accessSync(join(d, name), constants.X_OK); return join(d, name) } catch {} }
  return undefined
}

/** Linux terminals, tried in order. `dir`: how it is told the folder (besides the working directory); `run`: what comes
 *  before the command it should run. Used by the server (Open terminal, resume) and the launcher. */
export const LINUX_TERMINALS = [
  { name: 'gnome-terminal', dir: d => [`--working-directory=${d}`], run: ['--'] },
  { name: 'konsole', dir: d => ['--workdir', d], run: ['-e'] },
  { name: 'xfce4-terminal', dir: d => [`--working-directory=${d}`], run: ['-x'] },
  { name: 'kitty', dir: d => ['--directory', d], run: [] },
  { name: 'alacritty', dir: d => ['--working-directory', d], run: ['-e'] },
  { name: 'wezterm', dir: d => ['start', '--cwd', d], run: ['--'] },
  { name: 'x-terminal-emulator', dir: () => [], run: ['-e'] },
]

/** The window's browser profile when the browser is a Snap (Ubuntu's Chromium), else undefined. A Snap may not touch
 *  hidden folders in the home folder, so ~/.local/share/… is out of its reach; ~/snap/<name>/common is always its own.
 *  `key`: the data folder, so a copy with its own data folder gets its own profile there too. */
export function snapProfile(browser, key, isDefault) {
  if (!browser || process.platform !== 'linux') return undefined
  let name
  try { if (basename(realpathSync(browser)) === 'snap') name = basename(browser) } catch {} // /snap/bin/<name> → /usr/bin/snap
  if (!name && basename(browser) === 'chromium-browser' && existsSync('/snap/bin/chromium')) name = 'chromium' // Ubuntu's wrapper
  if (!name) return undefined
  const dir = isDefault ? 'crewdeck-profile' : `crewdeck-profile-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`
  return join(homedir(), 'snap', name, 'common', dir)
}

/** A Chromium browser that can show a page as an app window (--app). Undefined: none found. Windows: Edge; macOS: Chrome,
 *  Edge, Brave or Chromium in Applications; Linux: Chrome, Chromium, Edge or Brave on the PATH. */
export function appBrowser() {
  if (process.platform === 'win32') return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => existsSync(p))
  if (process.platform === 'linux') {
    // Linux: on the PATH. Snap and Flatpak installs put a launcher there too (/snap/bin; Flatpak's exports/bin when added).
    const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'brave']
    for (const n of names) { const p = onPath(n); if (p) return p }
    return undefined
  }
  if (process.platform !== 'darwin') return undefined
  return ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']
    .flatMap(n => ['/Applications', join(homedir(), 'Applications')].map(dir => `${dir}/${n}.app/Contents/MacOS/${n}`))
    .find(p => existsSync(p))
}
