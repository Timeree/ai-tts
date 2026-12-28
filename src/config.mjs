import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CONFIG_PATH = process.env.AITTS_CONFIG || path.join(os.homedir(), '.config', 'aitts', 'config.json')

export function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) } catch { return {} }
}

export function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 })
}

export function getPath(obj, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

export function setPath(obj, key, value) {
  const keys = key.split('.')
  let cur = obj
  for (const k of keys.slice(0, -1)) {
    if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {}
    cur = cur[k]
  }
  cur[keys.at(-1)] = value
  return obj
}

export function unsetPath(obj, key) {
  const keys = key.split('.')
  let cur = obj
  for (const k of keys.slice(0, -1)) {
    if (typeof cur[k] !== 'object' || cur[k] === null) return obj
    cur = cur[k]
  }
  delete cur[keys.at(-1)]
  return obj
}
