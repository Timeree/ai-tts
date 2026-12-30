import fs from 'node:fs'
import path from 'node:path'

export const sleep = ms => new Promise(r => setTimeout(r, ms))

export function uuid() { return crypto.randomUUID() }

export function wavFromPcm(pcm, sampleRate = 24000, channels = 1, bits = 16) {
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm)
  const header = Buffer.alloc(44)
  const byteRate = sampleRate * channels * bits / 8
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22); header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28); header.writeUInt16LE(channels * bits / 8, 32)
  header.writeUInt16LE(bits, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const VALUE_OPTIONS = new Set(['provider', 'voice', 'out', 'file', 'session', 'message', 'format', 'model', 'split', 'timeout', 'key', 'token', 'base-url', 'rate', 'pitch', 'language', 'cookie', 'name'])
const FLAGS = new Set(['help', 'version', 'json', 'play', 'filter-markdown', 'no-filter-markdown', 'verbose', 'preview', 'check', 'offline', 'show-secrets'])
const SHORT_OPTIONS = new Map([['-p', 'provider'], ['-v', 'voice'], ['-o', 'out'], ['-f', 'file'], ['-s', 'session'], ['-m', 'message'], ['-h', 'help'], ['-V', 'version']])
const NUMERIC_OPTIONS = new Set(['split', 'timeout', 'rate', 'pitch'])

export function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') { opts._.push(...argv.slice(i + 1)); break }
    if (a === '-' || !a.startsWith('-')) { opts._.push(a); continue }
    const eq = a.indexOf('=')
    const flag = eq < 0 ? a : a.slice(0, eq)
    const k = flag.startsWith('--') ? flag.slice(2) : SHORT_OPTIONS.get(flag)
    if (VALUE_OPTIONS.has(k)) {
      const value = eq < 0 ? argv[++i] : a.slice(eq + 1)
      const negative = NUMERIC_OPTIONS.has(k) && /^-(?:\d|\.\d)/.test(value)
      if (!value || (eq < 0 && value.startsWith('-') && value !== '-' && !negative)) throw new Error(`选项 ${flag} 缺少值`)
      opts[k] = value
    } else if (FLAGS.has(k)) {
      if (eq >= 0) throw new Error(`选项 ${flag} 不接受值`)
      if (k === 'no-filter-markdown') opts['filter-markdown'] = false
      else opts[k] = true
    } else throw new Error(`未知选项 ${flag}`)
  }
  return opts
}

export function readTextInput(opts, positional) {
  if (opts.file) return fs.readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8')
  if (positional.length && positional[0] === '-') return fs.readFileSync(0, 'utf8')
  if (positional.length) return positional.join(' ')
  if (!process.stdin.isTTY) { const s = fs.readFileSync(0, 'utf8'); if (s) return s }
  return ''
}

export function withTempDir(parent, run) {
  const dir = fs.mkdtempSync(path.join(parent, '.ai-tts-'))
  try { return run(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

export function replaceFile(file, write) {
  const target = path.resolve(file)
  const parent = path.dirname(target)
  fs.mkdirSync(parent, { recursive: true })
  return withTempDir(parent, dir => {
    const temp = path.join(dir, path.basename(target))
    const result = write(temp)
    fs.renameSync(temp, target)
    return result
  })
}

export function numberOption(value, name, min, max, integer = false) {
  const n = typeof value === 'string' && !value.trim() ? NaN : Number(value)
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isSafeInteger(n))) {
    throw new Error(`${name} 必须是 ${min} 至 ${max} 之间的${integer ? '整数' : '数值'}`)
  }
  return n
}

export function jsonPrint(v) { process.stdout.write(JSON.stringify(v, null, 2) + '\n') }

export function splitText(text, maxChars = 400) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new Error('分段长度必须是正整数')
  const s = String(text ?? '').trim()
  if (!s) return []
  if (s.length <= maxChars) return [s]
  const chars = [...s]
  const out = []
  for (let begin = 0; begin < chars.length;) {
    let end = Math.min(begin + maxChars, chars.length)
    if (end < chars.length) {
      let cut = end
      while (cut > begin && !/[。！？.!?；;\n]/u.test(chars[cut - 1])) cut--
      if (cut === begin) {
        cut = end
        while (cut > begin && !/\s/u.test(chars[cut - 1])) cut--
      }
      if (cut > begin) end = cut
    }
    out.push(chars.slice(begin, end).join(''))
    begin = end
  }
  return out
}
