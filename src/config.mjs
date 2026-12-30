import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { replaceFile } from './util.mjs'

export const CONFIG_PATH = process.env.AITTS_CONFIG || path.join(os.homedir(), '.config', 'aitts', 'config.json')

const PRIVATE_KEYS = /^(?:token|cookie|key|api[_-]?key|user[_-]?token|access[_-]?token|refresh[_-]?token|.*[_-](?:token|cookie|key|secret|password|credential|authorization)|.*(?:Token|Cookie|Secret|Password|Credential|Authorization))$/i
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function validateKey(key) {
  if (typeof key !== 'string' || !key || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(key)) throw new Error(`配置键无效: ${key}`)
  const parts = key.split('.')
  if (parts.some(k => RESERVED_KEYS.has(k))) throw new Error(`配置键无效: ${key}`)
  return parts
}

export function readConfig(file = CONFIG_PATH) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) {
    if (e.code === 'ENOENT') return {}
    throw new Error(`无法读取配置文件: ${file} (${e.code || '未知错误'})`)
  }
  let value
  try { value = JSON.parse(text) } catch { throw new Error(`配置文件不是有效 JSON: ${file}`) }
  if (!isRecord(value)) throw new Error(`配置文件必须是 JSON 对象: ${file}`)
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600)
  return value
}

export function writeConfig(cfg, file = CONFIG_PATH) {
  if (!isRecord(cfg)) throw new Error('配置必须是对象')
  replaceFile(file, temp => fs.writeFileSync(temp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 }))
}

export function getPath(obj, key) {
  const keys = validateKey(key)
  let value = obj
  for (const k of keys) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, k)) return undefined
    value = value[k]
  }
  return value
}

export function setPath(obj, key, value) {
  const keys = validateKey(key)
  let cur = obj
  for (const k of keys.slice(0, -1)) {
    if (!Object.hasOwn(cur, k)) cur[k] = {}
    if (!isRecord(cur[k])) throw new Error(`配置项 ${k} 不是对象`)
    cur = cur[k]
  }
  cur[keys.at(-1)] = value
  return obj
}

export function unsetPath(obj, key) {
  const keys = validateKey(key)
  let cur = obj
  for (const k of keys.slice(0, -1)) {
    if (!Object.hasOwn(cur, k) || !isRecord(cur[k])) return obj
    cur = cur[k]
  }
  delete cur[keys.at(-1)]
  return obj
}

export function displayConfig(value, key = '', showSecrets = false) {
  if (value === undefined || showSecrets) return value
  if (key.split('.').some(k => PRIVATE_KEYS.test(k))) return '[已隐藏]'
  if (Array.isArray(value)) return value.map(v => displayConfig(v))
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, displayConfig(v, k)]))
  return value
}
