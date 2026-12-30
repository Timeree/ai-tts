import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planAudio, writeAudio } from '../src/audio-output.mjs'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aitts-audio-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function hasFFmpeg() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }); return true } catch { return false }
}

test('所有公开音频容器可由 ffmpeg 解码；PCM/WAV 都是 24 kHz mono', { skip: !hasFFmpeg() }, t => {
  const dir = temp(t)
  const pcm = Buffer.alloc(4800)
  for (const format of ['pcm', 'wav', 'mp3', 'ogg', 'opus', 'm4a', 'flac', 'aac']) {
    const out = join(dir, `tone.${format}`)
    const plan = planAudio({ out })
    const meta = writeAudio(pcm, plan)
    assert.equal(meta.bytes, readFileSync(out).length)
    if (format !== 'pcm') {
      const result = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type,sample_rate,channels', '-of', 'json', out], { encoding: 'utf8' }))
      assert.equal(result.streams[0].codec_type, 'audio', format)
      assert.equal(result.streams[0].sample_rate, format === 'opus' ? '48000' : '24000', format)
      assert.equal(result.streams[0].channels, 1, format)
    }
  }
})

test('不完整或损坏的试听音频不会覆盖目标文件', t => {
  const out = join(temp(t), 'preview.mp3')
  writeFileSync(out, 'previous audio')
  assert.throws(() => writeAudio(Buffer.from('html error'), planAudio({ out }, { source: 'mp3' })), /无效/)
  assert.equal(readFileSync(out, 'utf8'), 'previous audio')
  assert.throws(() => writeAudio(Buffer.alloc(0), planAudio({ out })), /无效/)
})

test('默认输出、扩展名推断及互斥选项先于请求校验', () => {
  assert.deepEqual(planAudio({}, { voice: 'a voice' }), { out: 'aitts-a_voice.wav', format: 'wav', source: 'pcm', play: undefined })
  assert.equal(planAudio({ out: 'sample.mp3' }).format, 'mp3')
  assert.throws(() => planAudio({ out: 'sample.wav', format: 'mp3' }), /不一致/)
  assert.throws(() => planAudio({ out: '-', json: true }), /stdout/)
  assert.throws(() => planAudio({ out: 'file.bin' }), /不支持/)
})
