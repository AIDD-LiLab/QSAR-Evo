import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const DEFAULTS = { autoCheck: false, autoDownload: false }

export function readUpdatePreferences(filePath, logger = console) {
  try {
    const stored = JSON.parse(readFileSync(filePath, 'utf8'))
    return {
      autoCheck: typeof stored?.autoCheck === 'boolean' ? stored.autoCheck : DEFAULTS.autoCheck,
      autoDownload: typeof stored?.autoDownload === 'boolean' ? stored.autoDownload : DEFAULTS.autoDownload,
    }
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn(`Could not read update preferences: ${error.message}`)
    return { ...DEFAULTS }
  }
}

export function writeUpdatePreferences(filePath, preferences) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporaryPath, `${JSON.stringify({
      autoCheck: preferences.autoCheck === true,
      autoDownload: preferences.autoDownload === true,
    }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporaryPath, filePath)
  } finally {
    rmSync(temporaryPath, { force: true })
  }
}

// This custom distribution has no release source. Package type or preferences
// must never opt it back into the upstream application's update channel.
export function getUpdateMode({ isPackaged } = {}) {
  return isPackaged ? 'disabled' : 'development'
}
