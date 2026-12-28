import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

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

export function parseArgs(argv) {
  const opts = { _: [] }
  const takes = new Set(['provider', 'voice', 'out', 'file', 'session', 'message', 'format', 'model', 'split', 'timeout', 'mode', 'prompt', 'key', 'token', 'base-url', 'rate', 'pitch', 'language', 'cookie', 'name'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') { opts._.push(...argv.slice(i + 1)); break }
    if (a.startsWith('--')) {
      let k = a.slice(2), v
      const eq = k.indexOf('=')
      if (eq >= 0) { v = k.slice(eq + 1); k = k.slice(0, eq) }
      if (k === 'help') opts.help = true
      else if (k === 'json' || k === 'play' || k === 'literal' || k === 'filter-markdown' || k === 'no-filter-markdown' || k === 'verbose' || k === 'preview') {
        opts[k] = k === 'no-filter-markdown' ? { 'filter-markdown': false } : true
        if (k === 'no-filter-markdown') opts['filter-markdown'] = false
      } else if (takes.has(k)) { if (v === undefined) v = argv[++i]; opts[k] = v }
      else opts[k] = v === undefined ? true : v
    } else if (a === '-p') opts.provider = argv[++i]
    else if (a === '-v') opts.voice = argv[++i]
    else if (a === '-o') opts.out = argv[++i]
    else if (a === '-f') opts.file = argv[++i]
    else if (a === '-s') opts.session = argv[++i]
    else if (a === '-m') opts.message = argv[++i]
    else opts._.push(a)
  }
  return opts
}

export function readTextInput(opts, positional) {
  if (opts.file) return fs.readFileSync(opts.file, 'utf8')
  if (positional.length && positional[0] === '-') return fs.readFileSync(0, 'utf8')
  if (positional.length) return positional.join(' ')
  if (!process.stdin.isTTY) { const s = fs.readFileSync(0, 'utf8'); if (s) return s }
  return ''
}

export function writeFileBytes(out, bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (out === '-') { process.stdout.write(b); return '-' }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
  fs.writeFileSync(out, b)
  return out
}

export function hasCmd(cmd) {
  const r = spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' })
  return r.status === 0
}

export function playFile(file) {
  const player = hasCmd('ffplay') ? ['ffplay', ['-loglevel', 'error', '-nodisp', '-autoexit', file]] : hasCmd('mpv') ? ['mpv', ['--no-video', '--really-quiet', file]] : null
  if (!player) throw new Error('No audio player found (install ffplay or mpv)')
  const r = spawnSync(player[0], player[1], { stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${player[0]} exited with ${r.status}`)
}

export function encodeAudio(wavBytes, outPath) {
  const ext = path.extname(outPath).toLowerCase()
  if (!['.mp3', '.ogg', '.m4a', '.opus', '.flac', '.aac'].includes(ext)) return writeFileBytes(outPath, wavBytes)
  if (!hasCmd('ffmpeg')) throw new Error('ffmpeg is required for this output format')
  const tmp = `${outPath}.tmp-${process.pid}.wav`
  fs.writeFileSync(tmp, wavBytes)
  const args = ['-y', '-loglevel', 'error', '-i', tmp, ...(ext === '.mp3' ? ['-b:a', '64k'] : []), outPath]
  const r = spawnSync('ffmpeg', args, { stdio: 'inherit' })
  try { fs.unlinkSync(tmp) } catch {}
  if (r.status !== 0) throw new Error('ffmpeg conversion failed')
  return outPath
}

export function defaultOutPath(voice) {
  const safe = String(voice || 'audio').replace(/[^a-z0-9_.-]+/gi, '_')
  return `aitts-${safe}.wav`
}

export function jsonPrint(v) { process.stdout.write(JSON.stringify(v, null, 2) + '\n') }
