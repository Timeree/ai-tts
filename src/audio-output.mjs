import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { replaceFile, wavFromPcm, withTempDir } from './util.mjs'

const FORMATS = new Set(['wav', 'pcm', 'mp3', 'ogg', 'opus', 'm4a', 'flac', 'aac'])
const PCM_ARGS = ['-ar', '24000', '-ac', '1']

function transcodes(source, format) {
  return source !== format && !(source === 'pcm' && format === 'wav')
}

function validAudio(bytes, format) {
  if (!bytes.length || (format === 'pcm' && bytes.length % 2 !== 0)) return false
  if (format === 'wav') return bytes.length >= 44 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  if (format === 'mp3') return bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  if (format === 'ogg' || format === 'opus') return bytes.toString('ascii', 0, 4) === 'OggS'
  if (format === 'flac') return bytes.toString('ascii', 0, 4) === 'fLaC'
  if (format === 'm4a') return bytes.toString('ascii', 4, 8) === 'ftyp'
  if (format === 'aac') return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0
  return true
}

export function planAudio(opts, { voice, source = 'pcm', stem } = {}) {
  if (opts.out === '-' && (opts.json || opts.play)) throw new Error('音频写入 stdout 时不能使用 --json 或 --play')
  const suffix = opts.out && opts.out !== '-' ? path.extname(opts.out).slice(1).toLowerCase() : ''
  const requested = opts.format?.toLowerCase()
  if (suffix && !requested && !FORMATS.has(suffix)) throw new Error(`不支持音频后缀 .${suffix}，请指定 --format`)
  if (requested && FORMATS.has(suffix) && requested !== suffix) throw new Error(`--format ${requested} 与 .${suffix} 文件后缀不一致`)
  const format = requested || suffix || (source === 'pcm' ? 'wav' : source)
  if (!FORMATS.has(format)) throw new Error(`不支持音频格式: ${format}`)
  if (transcodes(source, format) && spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }).status !== 0) {
    throw new Error(`输出 ${format} 需要安装 ffmpeg`)
  }
  const name = stem || `aitts-${String(voice || 'audio').replace(/[^a-z0-9_.-]+/gi, '_')}`
  const out = opts.out || (opts.play && !opts.json ? null : `${name}.${format}`)
  return { out, format, source, play: opts.play }
}

export function streamPcm({ out, format }, output = process.stdout) {
  if (out !== '-' || !['wav', 'pcm'].includes(format)) return
  const stat = fs.fstatSync(output.fd)
  if (!stat.isFIFO() && !stat.isSocket()) return

  let first = true
  const write = bytes => new Promise((resolve, reject) => output.write(bytes, error => error ? reject(error) : resolve()))
  return async bytes => {
    if (first && format === 'wav') {
      const header = wavFromPcm(Buffer.alloc(0))
      // WAV 管道无法回填长度，由播放器读到流结束。
      header.writeUInt32LE(0xffffffff, 4)
      header.writeUInt32LE(0xffffffff, 40)
      await write(header)
    }
    first = false
    await write(bytes)
  }
}

function playFile(file) {
  for (const [cmd, args] of [['ffplay', ['-loglevel', 'error', '-nodisp', '-autoexit']], ['mpv', ['--no-video', '--really-quiet', '--']]]) {
    const r = spawnSync(cmd, [...args, path.resolve(file)], { stdio: ['inherit', 'ignore', 'inherit'] })
    if (r.error?.code === 'ENOENT') continue
    if (r.status !== 0) throw new Error(`${cmd} 播放失败`)
    return
  }
  throw new Error('播放需要安装 ffplay 或 mpv')
}

function encode(bytes, source, format, file) {
  const input = source === 'pcm' ? ['-f', 's16le', ...PCM_ARGS] : ['-f', source]
  const output = format === 'pcm' || format === 'wav' ? [...PCM_ARGS, '-c:a', 'pcm_s16le'] : []
  if (format === 'pcm') output.push('-f', 's16le')
  if (format === 'mp3') output.push('-b:a', '64k')
  if (format === 'opus') output.push('-c:a', 'libopus')
  const args = ['-nostdin', '-loglevel', 'error', ...input, '-i', 'pipe:0', ...output, file]
  const r = spawnSync('ffmpeg', args, { input: bytes, stdio: ['pipe', 'ignore', 'pipe'], encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`ffmpeg 转码失败: ${r.stderr?.trim() || r.error?.message || format}`)
  const size = fs.statSync(file).size
  if (!size) throw new Error('转码未生成音频')
  return size
}

export function writeAudio(bytes, { out, format, source, play }) {
  if (!Buffer.isBuffer(bytes) || !validAudio(bytes, source)) throw new Error(`音频数据无效: ${source}`)
  const direct = source === format ? bytes : source === 'pcm' && format === 'wav' ? wavFromPcm(bytes) : null
  const write = file => {
    if (!direct) return encode(bytes, source, format, file)
    fs.writeFileSync(file, direct)
    return direct.length
  }
  // 临时文件保留真实格式后缀，供 ffmpeg 选择封装格式。
  const render = dir => {
    const file = path.join(dir, `audio.${format}`)
    return { file, size: write(file) }
  }
  const listen = file => {
    if (!play) return
    if (format !== 'pcm') return playFile(file)
    withTempDir(os.tmpdir(), dir => {
      const wav = path.join(dir, 'audio.wav')
      fs.writeFileSync(wav, wavFromPcm(fs.readFileSync(file)))
      playFile(wav)
    })
  }
  let size
  if (out === '-' && direct) {
    process.stdout.write(direct)
    size = direct.length
  } else if (out && out !== '-') {
    size = replaceFile(out, temp => {
      const encoded = `${temp}.${format}`
      if (direct) return write(temp)
      const len = write(encoded)
      fs.renameSync(encoded, temp)
      return len
    })
    listen(out)
  } else {
    size = withTempDir(os.tmpdir(), dir => {
      const { file, size } = render(dir)
      if (out === '-') process.stdout.write(fs.readFileSync(file))
      else listen(file)
      return size
    })
  }
  return { out, format, bytes: size }
}
