import { uuid, sleep, splitText, wavFromPcm } from '../util.mjs'
import { VOICES } from './doubao-voices.mjs'
import { buildMixRequest } from './doubao-mix.mjs'

export { VOICES, splitText }

export const WS_ENDPOINT = 'wss://frontier-audio-web-ws.doubao.com/api/v2/sami/voicegenie'
export const APP_KEY = 'GOqQpfo1fO7slHv8'
export const DEFAULT_BASE_URL = 'https://www.doubao.com'
export const DEFAULT_VOICE = 'zh_female_wenroutaozi_uranus_bigtts'

const WEB_QUERY = { aid: '497858', device_platform: 'web', version_code: '20800', pc_version: '3.51.5', region: 'CN', samantha_web: '1' }

function encVarint(n) {
  n = Number(n)
  const out = []
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128) }
  out.push(n)
  return Buffer.from(out)
}

function strField(num, value) {
  if (value === undefined || value === null || value === '') return Buffer.alloc(0)
  const b = Buffer.from(String(value), 'utf8')
  return Buffer.concat([encVarint((num << 3) | 2), encVarint(b.length), b])
}

function bytesField(num, value) {
  if (!value || !value.length) return Buffer.alloc(0)
  const b = Buffer.isBuffer(value) ? value : Buffer.from(value)
  return Buffer.concat([encVarint((num << 3) | 2), encVarint(b.length), b])
}

function encodeRequest({ event, payload, taskId, data }) {
  return Buffer.concat([
    strField(2, APP_KEY),
    strField(3, 'VoiceGenie'),
    strField(5, event),
    payload !== undefined && payload !== null ? strField(6, payload) : Buffer.alloc(0),
    data ? bytesField(7, data) : Buffer.alloc(0),
    taskId ? strField(8, taskId) : Buffer.alloc(0),
  ])
}

function decVarint(buf, i) {
  let n = 0, shift = 0
  while (true) {
    if (i >= buf.length) throw new Error('Truncated protobuf varint')
    const x = buf[i++]
    n |= (x & 0x7f) << shift
    if (!(x & 0x80)) return [n, i]
    shift += 7
  }
}

function decodeResponse(buf) {
  let i = 0
  const f = {}
  while (i < buf.length) {
    const [key, ni] = decVarint(buf, i); i = ni
    const field = key >> 3, wire = key & 7
    if (wire === 0) {
      const [v, ni2] = decVarint(buf, i); i = ni2; f[field] = v
    } else if (wire === 2) {
      const [len, ni2] = decVarint(buf, i); i = ni2
      const v = buf.subarray(i, i + len); i += len
      f[field] = field === 8 ? Buffer.from(v) : v.toString('utf8')
    } else if (wire === 5) i += 4
    else if (wire === 1) i += 8
    else throw new Error(`Unsupported protobuf wire type ${wire}`)
  }
  return {
    taskId: f[1] || '',
    messageId: f[2] || '',
    namespace: f[3] || '',
    event: f[4] || '',
    statusCode: f[5],
    statusText: f[6] || '',
    payload: f[7] || '',
    data: f[8] instanceof Buffer ? f[8] : Buffer.alloc(0),
    seqId: f[9],
    sessionId: f[10] || '',
    logId: f[11] || '',
  }
}

function makeReader(ws, timeout) {
  const queue = []
  const waiters = []
  let closed = false
  let closeErr = null
  ws.addEventListener('message', async ev => {
    let buf
    if (ev.data instanceof ArrayBuffer) buf = Buffer.from(ev.data)
    else if (Buffer.isBuffer(ev.data)) buf = ev.data
    else if (typeof ev.data === 'string') buf = Buffer.from(ev.data, 'utf8')
    else if (ev.data && typeof ev.data.arrayBuffer === 'function') buf = Buffer.from(await ev.data.arrayBuffer())
    else buf = Buffer.from(ev.data)
    let frame
    try { frame = decodeResponse(buf) } catch { return }
    if (waiters.length) waiters.shift()(frame)
    else queue.push(frame)
  })
  ws.addEventListener('close', ev => { closed = true; closeErr = new Error(`WebSocket closed (${ev.code}${ev.reason ? ' ' + ev.reason : ''})`) })
  ws.addEventListener('error', () => { closeErr = closeErr || new Error('WebSocket error') })
  return {
    next(ms = timeout) {
      if (queue.length) return Promise.resolve(queue.shift())
      if (closed) return Promise.reject(closeErr || new Error('WebSocket closed'))
      return new Promise((resolve, reject) => {
        let settled = false
        const onFrame = f => {
          if (settled) return
          settled = true; clearTimeout(timer); resolve(f)
        }
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          const idx = waiters.indexOf(onFrame)
          if (idx >= 0) waiters.splice(idx, 1)
          reject(new Error('Timed out waiting for Doubao TTS response'))
        }, ms)
        waiters.push(onFrame)
      })
    },
    async until(pred, ms = timeout) {
      const start = Date.now()
      while (true) {
        const left = ms - (Date.now() - start)
        if (left <= 0) throw new Error('Timed out waiting for Doubao TTS response')
        const f = await this.next(left)
        if (pred(f)) return f
      }
    },
  }
}

async function openSocket(url, timeout) {
  return new Promise((resolve, reject) => {
    let ws
    try { ws = new WebSocket(url) } catch (e) { return reject(e) }
    ws.binaryType = 'arraybuffer'
    const timer = setTimeout(() => {
      try { ws.close() } catch {}
      reject(new Error('Doubao TTS WebSocket connect timeout'))
    }, timeout)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(ws) }, { once: true })
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Doubao TTS WebSocket connect failed')) }, { once: true })
  })
}

function buildSession({ speaker, speechRate, pitch, language, voiceExtra }) {
  let mixExtra = voiceExtra || {}
  if (typeof mixExtra === 'string') {
    try { mixExtra = JSON.parse(mixExtra) } catch { throw new Error('豆包混合音色的 extra 不是有效 JSON') }
  }
  if (mixExtra === null) mixExtra = {}
  if (typeof mixExtra !== 'object' || Array.isArray(mixExtra)) throw new Error('豆包混合音色的 extra 必须为对象')
  const postProcess = mixExtra.post_process
  const ttsExtra = {
    cache_config: { text_type: 1, use_cache: true },
    network_level: 7,
    music_ext_for_tts: '',
    ...mixExtra,
    post_process: {
      ...(postProcess && typeof postProcess === 'object' && !Array.isArray(postProcess) ? postProcess : {}),
      pitch: Number(pitch) || 0,
      speech_rate: Number(speechRate) || 1,
    },
  }
  return {
    business: 1,
    conversation_id: '',
    request_type: 5,
    enable_text_reading: true,
    interrupt_type: 0,
    query_mode: 2,
    chat: { bot_id: '', conversation_id: '', question_id: '0', message_id: '', new_conversation: true, extra: {} },
    tts: {
      speaker,
      audio_config: { bit_rate: 32000, format: 'pcm', sample_rate: 24000 },
      extra: ttsExtra,
    },
    extra: {
      enable_text_simple_report: true,
      enable_section_report: true,
      enable_card_simple_report: true,
      enable_image_asr_ctx: true,
      disable_markdown_filter: true,
      enable_asr_audio_context: false,
      is_server_error_retry: false,
      bot_language: language || 'zh',
      extra: JSON.stringify(ttsExtra),
    },
  }
}

function findArray(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null
  for (const k of keys) if (Array.isArray(obj[k])) return obj[k]
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') {
      const r = findArray(v, keys, depth + 1)
      if (r) return r
    }
  }
  return null
}

function genderFromVoice(v, tags = [], id = '') {
  if (v.gender) return v.gender
  if (tags.includes('女') || /female/i.test(id) || tags.some(t => /female/i.test(String(t)))) return 'female'
  if (tags.includes('男') || /male/i.test(id) || tags.some(t => /male/i.test(String(t)))) return 'male'
  return ''
}

function findCreatedVoice(obj, inputIds, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null
  const id = obj.style_id || obj.styleId
  if (typeof id === 'string' && id.trim() && !inputIds.has(id)) return { styleId: id, voice: obj }
  for (const value of Object.values(obj)) {
    if (!value || typeof value !== 'object') continue
    const result = findCreatedVoice(value, inputIds, depth + 1)
    if (result) return result
  }
  return null
}

export class DoubaoClient {
  constructor({ cookie = '', baseUrl = DEFAULT_BASE_URL, timeout = 120000, verbose = false } = {}) {
    this.cookie = cookie
    this.baseUrl = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
    this.timeout = timeout
    this.verbose = verbose
  }

  _headers() {
    const headers = { 'Content-Type': 'application/json', 'Agw-Js-Conv': 'str, str' }
    if (this.cookie) {
      headers.Cookie = this.cookie
      const m = String(this.cookie).match(/passport_csrf_token=([^;]+)/)
      if (m) headers['x-tt-passport-csrf-token'] = m[1]
    }
    return headers
  }

  async _post(path, body = {}, query = null) {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : ''
    if (this.verbose) console.error(`→ POST ${this.baseUrl}${path}${qs}`)
    const res = await fetch(this.baseUrl + path + qs, {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeout),
    })
    const text = await res.text()
    let json
    try { json = JSON.parse(text) } catch { json = null }
    if (!res.ok) throw new Error(`Doubao API ${path} HTTP ${res.status}: ${text.slice(0, 300)}`)
    if (json && typeof json.code === 'number' && json.code !== 0) {
      throw new Error(`Doubao API ${path} code ${json.code}: ${json.msg || json.message || ''}`)
    }
    return json ? (json.data !== undefined ? json.data : json) : text
  }

  async synth(text, { speaker = DEFAULT_VOICE, speechRate = 1, pitch = 0, language = 'zh', format = 'wav', timeout, maxChars = 400, voiceExtra, onPcm } = {}) {
    if (!text || !text.trim()) throw new Error('No text to synthesize')
    const ms = timeout || this.timeout
    const chunks = splitText(text, Number(maxChars))
    const session = buildSession({ speaker, speechRate, pitch, language, voiceExtra })
    const params = new URLSearchParams({
      api_app_key: APP_KEY,
      namespace: 'VoiceGenie',
      aid: '497858',
      real_aid: '497858',
      device_platform: 'web',
      version_code: '20800',
      pkg_type: 'release_version',
      pc_version: '3.9.0',
      samantha_web: '1',
      'use-olympus-account': '1',
      region: 'CN',
      sys_region: 'CN',
      device_id: String(Math.floor(7.1e15 + Math.random() * 8e13)),
      web_id: String(Math.floor(7.2e18 + Math.random() * 6e17)),
      tea_uuid: String(Math.floor(7.2e18 + Math.random() * 6e17)),
      web_tab_id: uuid(),
    })
    const url = `${WS_ENDPOINT}?${params.toString()}`
    if (this.verbose) console.error(`→ WSS ${WS_ENDPOINT} speaker=${speaker} rate=${speechRate} pitch=${pitch}`)
    const ws = await openSocket(url, ms)
    const reader = makeReader(ws, ms)
    const pcmParts = []
    let sampleBytes = 0
    let taskId = ''
    try {
      ws.send(encodeRequest({ event: 'StartTask' }))
      const started = await reader.until(f => f.event === 'TaskStarted', ms)
      taskId = started.taskId
      ws.send(encodeRequest({
        event: 'StartSession',
        taskId,
        payload: JSON.stringify(session),
      }))
      const sess = await reader.until(f => f.event === 'SessionStarted' || f.event === 'SessionFailed', ms)
      if (sess.event === 'SessionFailed') throw new Error(`Doubao TTS session failed: ${sess.statusText || sess.payload || sess.statusCode}`)
      for (const chunk of chunks) {
        ws.send(encodeRequest({ event: 'BidirectionalTTS', taskId, payload: JSON.stringify({ text: chunk }) }))
        if (chunks.length > 1) await sleep(40)
      }
      ws.send(encodeRequest({ event: 'EndTTS', taskId }))
      while (true) {
        const f = await reader.next(ms)
        if (f.event === 'TaskFailed' || f.event === 'SessionFailed' || (f.statusCode !== undefined && f.statusCode !== 0 && f.statusCode !== 20000000)) {
          throw new Error(`Doubao TTS failed: ${f.statusText || f.payload || f.statusCode}`)
        }
        if (f.event === 'TTSResponse' && f.data.length) {
          sampleBytes += f.data.length
          if (onPcm) await onPcm(f.data)
          else pcmParts.push(f.data)
        }
        if (f.event === 'TTSEnded') {
          let info = {}
          try { info = JSON.parse(f.payload || '{}') } catch {}
          if (info.no_content) throw new Error('Doubao TTS returned no content')
          break
        }
      }
    } finally {
      try { ws.close() } catch {}
    }
    if (!sampleBytes) throw new Error('Doubao TTS returned empty audio')
    if (sampleBytes % 2) throw new Error('Doubao TTS returned incomplete PCM audio')
    if (onPcm) return
    const pcm = Buffer.concat(pcmParts, sampleBytes)
    return format === 'pcm'
      ? { bytes: pcm, raw: pcm, format: 'pcm', sourceFormat: 'pcm', meta: { speaker, speechRate, pitch, language, chunks: chunks.length, taskId } }
      : { bytes: wavFromPcm(pcm, 24000, 1, 16), raw: pcm, format: 'wav', sourceFormat: 'pcm', meta: { speaker, speechRate, pitch, language, chunks: chunks.length, taskId } }
  }

  async voices({ language = 'all', pageSize = 100 } = {}) {
    if (!this.cookie) return { voices: VOICES.map(v => ({ ...v })), defaultVoiceId: DEFAULT_VOICE, currentVoiceId: null, offline: true }
    const langs = !language || language === 'all' ? ['zh', 'en'] : [language]
    const byId = new Map()
    for (const lang of langs) {
      let page = 1
      while (page <= 50) {
        const data = await this._post('/alice/user_voice/recommend', {
          page_index: page,
          page_size: pageSize,
          recommend_type: 1,
          language_code: lang,
        }, WEB_QUERY)
        const list = findArray(data, ['ugc_voice_list', 'voice_list', 'voices', 'list']) || []
        for (const v of list) {
          const id = v.style_id || v.styleId || v.id || ''
          if (!id) continue
          const tags = (v.tag_list || v.tagList || []).map(t => t.tag_value || t.tagValue || t)
          const existing = byId.get(id)
          if (existing) {
            const n = v.name || v.style_name || v.styleName
            if (n && !existing.name.split(' / ').includes(n)) existing.name += ` / ${n}`
            if (v.language_code && !existing.languages.includes(v.language_code)) existing.languages.push(v.language_code)
          } else {
            byId.set(id, {
              id,
              voiceId: v.id || '',
              name: v.name || v.style_name || v.styleName || id,
              gender: genderFromVoice(v, tags, id),
              desc: tags.join('/'),
              languages: v.language_code ? [v.language_code] : (v.languages || [lang]),
              preview: v.preview?.preview_audio || v.preview?.preview_audio_url || '',
              raw: v,
            })
          }
        }
        const more = data && (data.has_more ?? data.hasMore)
        if (!more) break
        page++
      }
    }
    const voices = [...byId.values()]
    return { voices: voices.length ? voices : VOICES.map(v => ({ ...v })), defaultVoiceId: DEFAULT_VOICE, currentVoiceId: null, offline: !voices.length }
  }

  async createMix(options = {}) {
    if (!this.cookie) throw new Error('豆包原生混音需要登录 Cookie：aitts login doubao')
    const request = buildMixRequest(options)
    const data = await this._post('/alice/audio/conf_create_bot_voice', {
      ...request,
      pitch: Math.round(request.pitch_f64 * 10),
      speech_rate: Math.round(request.speech_rate_f64 * 10),
    }, WEB_QUERY)
    const voiceList = request.voice_list
    const created = findCreatedVoice(data, new Set(voiceList.map(v => v.style_id)))
    if (created) return { ...created, voiceList }
    throw new Error('豆包未返回可用的混合音色 style_id')
  }

  async previewMix(options = {}) {
    if (!this.cookie) throw new Error('豆包原生混音需要登录 Cookie：aitts login doubao')
    return this._post('/alice/audio/conf_preview_create', buildMixRequest(options), WEB_QUERY)
  }
}
