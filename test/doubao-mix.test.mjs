import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DoubaoClient } from '../src/providers/doubao.mjs'

const yujie = 'ICL_e6bae51d37fe'
const sophie = 'zh_female_sophie_conversation_wvae_bigtts'
const taozi = 'zh_female_wenroutaozi_uranus_bigtts'

test('试听和创建发送相同的比例及音色 ID，归一化前不舍入小数权重', async t => {
  const client = new DoubaoClient({ cookie: 'sessionid=test' })
  const post = t.mock.method(client, '_post', async () => ({ style_id: 'mix-test', extra: '{"mix_config":"example"}' }))
  const input = {
    voices: [{ id: '撩人御姐', percentage: 0.3 }, { id: 'Sophie', percentage: 0.2 }],
    pitch: -0.5, speechRate: 1.2, language: 'zh',
  }
  const expected = [
    { voice_id: '226374677597186', style_id: yujie, percentage: 60 },
    { voice_id: '28', style_id: sophie, percentage: 40 },
  ]

  await client.previewMix(input)
  const result = await client.createMix(input)

  const [[previewPath, preview], [createPath, create]] = post.mock.calls.map(c => c.arguments)
  assert.equal(previewPath, '/alice/audio/conf_preview_create')
  assert.equal(createPath, '/alice/audio/conf_create_bot_voice')
  assert.deepEqual(preview, { voice_list: expected, pitch_f64: -0.5, speech_rate_f64: 1.2, bot_language: 'zh' })
  assert.deepEqual(create, { ...preview, pitch: -5, speech_rate: 12 })
  assert.deepEqual(result.voiceList, expected)
  assert.equal(result.styleId, 'mix-test')
})

test('两种音色默认均分，三种非整比权重始终合计 100', async t => {
  const client = new DoubaoClient({ cookie: 'sessionid=test' })
  const post = t.mock.method(client, '_post', async (_path, body) => body.voice_list)
  const equal = await client.previewMix({ voices: [{ id: yujie }, { id: sophie }] })
  const weighted = await client.previewMix({ voices: [yujie, sophie, taozi].map((id, i) => ({ id, percentage: [2, 2, 1.5][i] })) })

  assert.deepEqual(equal.map(v => v.percentage), [50, 50])
  assert.deepEqual(weighted.map(v => v.percentage), [37, 36, 27])
  assert.equal(post.mock.callCount(), 2)
})

test('不向服务端发送无效、重复或不完整的混合参数', async t => {
  const client = new DoubaoClient({ cookie: 'sessionid=test' })
  const post = t.mock.method(client, '_post', async () => ({}))
  await assert.rejects(client.createMix({ voices: [{ id: yujie }] }), /2.*3/)
  await assert.rejects(client.previewMix({ voices: [yujie, sophie, taozi, 'other'].map(id => ({ id })) }), /2.*3/)
  await assert.rejects(client.createMix({ voices: [{ id: yujie }, { id: '撩人御姐' }] }), /重复/)
  await assert.rejects(client.previewMix({ voices: [{ id: yujie, percentage: 3 }, { id: sophie }] }), /权重/)
  await assert.rejects(client.createMix({ voices: [{ id: yujie, percentage: -3 }, { id: sophie, percentage: 2 }] }), /权重/)
  await assert.rejects(client.createMix({ voices: [{ id: yujie, percentage: 1 }, { id: sophie, percentage: 'Infinity' }] }), /权重/)
  await assert.rejects(client.createMix({ voices: [{ id: yujie, percentage: 1 }, { id: sophie, percentage: 1e9 }] }), /1%/)
  await assert.rejects(client.createMix({ voices: [{ id: '刘语熙' }, { id: sophie }] }), /style_id/)
  assert.equal(post.mock.callCount(), 0)
})

test('创建混合音色必须收到真正的 style_id，不能把目录 ID 或子音色当成结果', async t => {
  const client = new DoubaoClient({ cookie: 'sessionid=test' })
  t.mock.method(client, '_post', async () => ({ id: '104', mix_voice_list: [{ voice_item: { style_id: yujie, name: '撩人御姐' } }] }))
  await assert.rejects(client.createMix({ voices: [{ id: yujie }, { id: sophie }] }), /style_id/)
})

test('创建响应嵌套时只取新的混合 style_id', async t => {
  const client = new DoubaoClient({ cookie: 'sessionid=test' })
  t.mock.method(client, '_post', async () => ({ result: { bot_voice: { style_id: 'mix-test', extra: '{}' } } }))
  const result = await client.createMix({ voices: [{ id: yujie }, { id: sophie }] })
  assert.equal(result.styleId, 'mix-test')
})

test('混合和试听保留豆包登录要求', async () => {
  const client = new DoubaoClient()
  const voices = [{ id: yujie }, { id: sophie }]
  await assert.rejects(client.createMix({ voices }), /登录 Cookie/)
  await assert.rejects(client.previewMix({ voices }), /登录 Cookie/)
})

test('CLI 试听不保存，创建后用保存的混合音色与参数合成', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aitts-mix-'))
  const configPath = join(dir, 'config.json')
  const initial = { provider: 'doubao', doubao: { cookie: 'sessionid=test', voice: taozi } }
  writeFileSync(configPath, JSON.stringify(initial))
  const previousConfig = process.env.AITTS_CONFIG
  const previousVoice = process.env.AITTS_VOICE
  const originalWebSocket = globalThis.WebSocket
  t.after(() => {
    if (previousConfig === undefined) delete process.env.AITTS_CONFIG
    else process.env.AITTS_CONFIG = previousConfig
    if (previousVoice === undefined) delete process.env.AITTS_VOICE
    else process.env.AITTS_VOICE = previousVoice
    globalThis.WebSocket = originalWebSocket
    rmSync(dir, { recursive: true, force: true })
  })
  process.env.AITTS_CONFIG = configPath
  delete process.env.AITTS_VOICE
  t.mock.method(console, 'log', () => {})
  const previewAudio = Buffer.from('SUQzBAAAAAAA', 'base64')
  const audioUrl = 'https://example.test/clip.mp3'
  const extra = { mix_config: 'fixture', post_process: { volume: 0.8 } }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === audioUrl) return new Response(previewAudio)
    const { pathname: path, searchParams } = new URL(url)
    assert.equal(searchParams.get('aid'), '497858')
    assert.equal(opts.headers.Cookie, 'sessionid=test')
    requests.push(JSON.parse(opts.body))
    if (path === '/alice/audio/conf_preview_create') return Response.json({ code: 0, data: { audio_url: audioUrl } })
    assert.equal(path, '/alice/audio/conf_create_bot_voice')
    return Response.json({ code: 0, data: { style_id: 'mix-test', extra: JSON.stringify(extra) } })
  })

  const sessions = []
  globalThis.WebSocket = class extends EventTarget {
    step = 0
    constructor() {
      super()
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    send(bytes) {
      const step = this.step++
      if (step === 1) {
        const request = bytes.toString('utf8')
        sessions.push(JSON.parse(request.slice(request.indexOf('{'), request.lastIndexOf('}') + 1)))
      }
      for (const event of [['TaskStarted'], ['SessionStarted'], [], ['TTSResponse', 'TTSEnded']][step]) {
        const data = Buffer.concat([Buffer.from([34, event.length]), Buffer.from(event),
          event === 'TTSResponse' ? Buffer.from([66, 2, 0, 0]) : Buffer.alloc(0)])
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })))
      }
    }
    close() {}
  }

  const { main } = await import('../src/cli.mjs')
  const args = ['mix', '撩人御姐:3', '魅力苏菲:2', '--rate', '1.2', '--pitch', '-0.5']
  const previewPath = join(dir, 'preview.mp3')
  await main([...args, '--preview', '-o', previewPath])
  assert.deepEqual(readFileSync(previewPath), previewAudio)
  assert.deepEqual(JSON.parse(readFileSync(configPath)), initial)

  await main(args)
  assert.deepEqual(requests.map(request => request.voice_list.map(v => v.percentage)), [[60, 40], [60, 40]])
  const config = JSON.parse(readFileSync(configPath))
  assert.equal(config.doubao.voice, 'mix-test')
  assert.deepEqual(config.doubao.mix.voices.map(v => [v.id, v.percentage]), [[yujie, 60], [sophie, 40]])

  const audioOutput = t.mock.method(process.stdout, 'write', (_data, callback) => { callback?.(); return true })
  await main(['say', '-p', 'doubao', '混音测试', '-o', '-'])
  const streamed = Buffer.concat(audioOutput.mock.calls.map(call => call.arguments[0]))
  assert.equal(streamed.toString('ascii', 0, 4), 'RIFF')
  assert.deepEqual(streamed.subarray(44), Buffer.alloc(2))
  assert.equal(sessions[0].tts.speaker, 'mix-test')
  assert.equal(sessions[0].tts.extra.mix_config, 'fixture')
  assert.deepEqual(sessions[0].tts.extra.post_process, { volume: 0.8, pitch: -0.5, speech_rate: 1.2 })
  assert.deepEqual(JSON.parse(sessions[0].extra.extra), sessions[0].tts.extra)

  const audioPath = join(dir, 'mix.wav')
  await main(['say', '-p', 'doubao', '-v', 'mix-test', '--rate', '0.9', '--pitch', '0', '混音测试', '-o', audioPath])
  assert.deepEqual(sessions[1].tts.extra.post_process, { volume: 0.8, pitch: 0, speech_rate: 0.9 })
  await main(['say', '-p', 'doubao', '-v', taozi, '默认音测试', '-o', audioPath])
  assert.equal(sessions[2].tts.extra.mix_config, undefined)
  assert.deepEqual(sessions[2].tts.extra.post_process, { pitch: 0, speech_rate: 1 })

  await main(['demo', 'doubao', '-o', audioPath])
  assert.equal(sessions[3].tts.speaker, 'mix-test')
  assert.equal(sessions[3].tts.extra.mix_config, 'fixture')
})
