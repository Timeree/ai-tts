import { uuid, sleep, wavFromPcm } from '../util.mjs'

export const WS_ENDPOINT = 'wss://frontier-audio-web-ws.doubao.com/api/v2/sami/voicegenie'
export const APP_KEY = 'GOqQpfo1fO7slHv8'
export const DEFAULT_BASE_URL = 'https://www.doubao.com'
export const DEFAULT_VOICE = 'zh_female_wenroutaozi_uranus_bigtts'

// Built-in table: all style_ids verified to produce distinct audio on the no-login VoiceGenie endpoint
// (2026-12-29 sweep of 230+ official Volcengine IDs). With a login cookie, `aitts voices doubao` also queries /alice/user_voice/recommend.
export const VOICES = [
  { id: 'zh_female_wenroutaozi_uranus_bigtts', name: '温柔桃子', gender: 'female', desc: '默认音色', languages: ['zh'] },
  { id: 'zh_female_wenroutaozi_v2_mars_bigtts', name: '温柔桃子 v2', gender: 'female', desc: '旧版桃子', languages: ['zh'] },
  { id: 'zh_female_taozi_conversation_v4_wvae_bigtts', name: '桃子', gender: 'female', desc: '对话女声', languages: ['zh'] },
  { id: 'zh_male_ahu_conversation_wvae_bigtts', name: '阿虎', gender: 'male', desc: '对话男声', languages: ['zh'] },
  { id: 'zh_female_maomao_conversation_wvae_bigtts', name: '文静毛毛', gender: 'female', desc: '温柔女声', languages: ['zh'] },
  { id: 'zh_female_sophie_conversation_wvae_bigtts', name: '魅力苏菲', gender: 'female', desc: '多语种女声', languages: ['zh'] },
  { id: 'zh_female_kailangjiejie_moon_bigtts', name: '开朗姐姐', gender: 'female', desc: '开朗女声', languages: ['zh'] },
  { id: 'zh_female_qingchezizi_moon_bigtts', name: '清澈梓梓', gender: 'female', desc: '清澈女声', languages: ['zh'] },
  { id: 'zh_female_qinqienvsheng_moon_bigtts', name: '亲切女声', gender: 'female', desc: '亲切女声', languages: ['zh'] },
  { id: 'zh_female_tianmeixiaoyuan_moon_bigtts', name: '甜美小源', gender: 'female', desc: '甜美女声', languages: ['zh'] },
  { id: 'zh_female_tianmeiyueyue_moon_bigtts', name: '甜美悦悦', gender: 'female', desc: '甜美女声', languages: ['zh'] },
  { id: 'zh_female_wenrouxiaoya_moon_bigtts', name: '温柔小雅', gender: 'female', desc: '温柔女声', languages: ['zh'] },
  { id: 'zh_female_xinlingjitang_moon_bigtts', name: '心灵鸡汤', gender: 'female', desc: '治愈女声', languages: ['zh'] },
  { id: 'zh_male_dongfanghaoran_moon_bigtts', name: '东方浩然', gender: 'male', desc: '沉稳男声', languages: ['zh'] },
  { id: 'zh_male_jieshuoxiaoming_moon_bigtts', name: '解说小明', gender: 'male', desc: '解说男声', languages: ['zh'] },
  { id: 'zh_male_linjiananhai_moon_bigtts', name: '邻家男孩', gender: 'male', desc: '少年男声', languages: ['zh'] },
  { id: 'zh_male_M100_conversation_wvae_bigtts', name: '悠悠君子', gender: 'male', desc: '多语种男声', languages: ['zh'] },
  { id: 'zh_male_qingyiyuxuan_mars_bigtts', name: '清逸语轩', gender: 'male', desc: '清朗男声', languages: ['zh'] },
  { id: 'zh_male_xudong_conversation_wvae_bigtts', name: '旭东', gender: 'male', desc: '对话男声', languages: ['zh'] },
  { id: 'en_female_dacey_conversation_wvae_bigtts', name: 'Dacey', gender: 'female', desc: '英文女声', languages: ['en'] },
  { id: 'en_female_emily_mars_bigtts', name: 'Emily', gender: 'female', desc: '英文女声', languages: ['en'] },
  { id: 'en_female_lauren_moon_bigtts', name: 'Lauren', gender: 'female', desc: '英文女声', languages: ['en'] },
  { id: 'en_female_sarah_new_conversation_wvae_bigtts', name: 'Sarah', gender: 'female', desc: '英文女声', languages: ['en'] },
  { id: 'en_male_charlie_conversation_wvae_bigtts', name: 'Charlie', gender: 'male', desc: '英文男声', languages: ['en'] },
  { id: 'en_male_jason_conversation_wvae_bigtts', name: 'Jason', gender: 'male', desc: '英文男声', languages: ['en'] },
]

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

export function splitText(text, maxChars = 400) {
  const s = String(text || '').trim()
  if (!s) return []
  if (s.length <= maxChars) return [s]
  const parts = s.split(/(?<=[。！？!?；;\n])/)
  const out = []
  let cur = ''
  for (const p of parts) {
    if (!p) continue
    if ((cur + p).length > maxChars && cur) { out.push(cur.trim()); cur = '' }
    if (p.length > maxChars) {
      for (let i = 0; i < p.length; i += maxChars) out.push(p.slice(i, i + maxChars).trim())
    } else cur += p
  }
  if (cur.trim()) out.push(cur.trim())
  return out.filter(Boolean)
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

function buildSession({ speaker, speechRate, pitch, language }) {
  const postProcess = { pitch: Number(pitch) || 0, speech_rate: Number(speechRate) || 1 }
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
      extra: {
        cache_config: { text_type: 1, use_cache: true },
        network_level: 7,
        post_process: postProcess,
        music_ext_for_tts: '',
      },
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
      extra: JSON.stringify({
        post_process: postProcess,
        cache_config: { text_type: 1, use_cache: true },
        music_ext_for_tts: '',
        network_level: 7,
      }),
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

function findDeep(obj, pred, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null
  if (pred(obj)) return obj
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') {
      const r = findDeep(v, pred, depth + 1)
      if (r) return r
    }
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
    if (this.cookie) headers.Cookie = this.cookie
    return headers
  }

  async _post(path, body = {}) {
    if (this.verbose) console.error(`→ POST ${this.baseUrl}${path}`)
    const res = await fetch(this.baseUrl + path, {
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

  async synth(text, { speaker = DEFAULT_VOICE, speechRate = 1, pitch = 0, language = 'zh', format = 'wav', timeout, maxChars = 400 } = {}) {
    if (!text || !text.trim()) throw new Error('No text to synthesize')
    const ms = timeout || this.timeout
    const chunks = splitText(text, Math.max(50, Number(maxChars) || 400))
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
    let taskId = ''
    try {
      ws.send(encodeRequest({ event: 'StartTask' }))
      const started = await reader.until(f => f.event === 'TaskStarted', ms)
      taskId = started.taskId
      ws.send(encodeRequest({
        event: 'StartSession',
        taskId,
        payload: JSON.stringify(buildSession({ speaker, speechRate, pitch, language })),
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
        if (f.event === 'TTSResponse' && f.data && f.data.length) pcmParts.push(f.data)
        if (f.event === 'TTSEnded') {
          let info = {}
          try { info = JSON.parse(f.payload || '{}') } catch {}
          if (info.no_content) throw new Error('Doubao TTS returned no content')
          break
        }
        if (f.event === 'TaskFailed' || f.event === 'SessionFailed') {
          throw new Error(`Doubao TTS failed: ${f.statusText || f.payload || f.statusCode}`)
        }
        if (f.statusCode !== undefined && f.statusCode !== 0 && f.statusCode !== 20000000) {
          throw new Error(`Doubao TTS error ${f.statusCode}: ${f.statusText || f.payload}`)
        }
      }
    } finally {
      try { ws.close() } catch {}
    }
    const pcm = Buffer.concat(pcmParts)
    if (!pcm.length) throw new Error('Doubao TTS returned empty audio')
    return format === 'pcm'
      ? { bytes: pcm, raw: pcm, format: 'pcm', sourceFormat: 'pcm', meta: { speaker, speechRate, pitch, language, chunks: chunks.length, taskId } }
      : { bytes: wavFromPcm(pcm, 24000, 1, 16), raw: pcm, format: 'wav', sourceFormat: 'pcm', meta: { speaker, speechRate, pitch, language, chunks: chunks.length, taskId } }
  }

  async voices({ language = 'zh', pageSize = 200 } = {}) {
    if (!this.cookie) return { voices: VOICES.map(v => ({ ...v })), defaultVoiceId: DEFAULT_VOICE, currentVoiceId: null, offline: true }
    const data = await this._post('/alice/user_voice/recommend', {
      page_index: 1,
      page_size: pageSize,
      recommend_type: 10,
      language_code: language,
      tab_key: 'female',
    })
    const list = findArray(data, ['ugc_voice_list', 'voice_list', 'voices', 'list']) || []
    const voices = list.map(v => ({
      id: v.style_id || v.styleId || v.id || '',
      voiceId: v.id || '',
      name: v.name || v.style_name || v.styleName || v.style_id || '',
      gender: v.gender || '',
      desc: (v.tag_list || v.tagList || []).map(t => t.tag_value || t.tagValue || t).join('/'),
      languages: v.language_code ? [v.language_code] : (v.languages || []),
      preview: v.preview?.preview_audio || v.preview?.preview_audio_url || '',
      raw: v,
    })).filter(v => v.id)
    return { voices: voices.length ? voices : VOICES.map(v => ({ ...v })), defaultVoiceId: DEFAULT_VOICE, currentVoiceId: null, offline: !voices.length }
  }

  async createMix({ voices, pitch = 0, speechRate = 1, language = 'zh' } = {}) {
    if (!this.cookie) throw new Error('Doubao voice mixing needs a login cookie. Run: aitts login doubao <cookie>')
    if (!Array.isArray(voices) || !voices.length) throw new Error('Mix requires at least one voice')
    const voiceList = voices.map(v => ({
      voice_id: v.voiceId ?? v.id ?? '',
      style_id: v.styleId ?? v.id ?? '',
      percentage: Math.round(Number(v.percentage) || 0),
    }))
    const sum = voiceList.reduce((a, v) => a + v.percentage, 0)
    if (!sum) {
      const p = Math.floor(100 / voiceList.length)
      voiceList.forEach((v, i) => { v.percentage = i === voiceList.length - 1 ? 100 - p * i : p })
    } else if (sum !== 100) {
      let acc = 0
      voiceList.forEach((v, i) => {
        if (i === voiceList.length - 1) v.percentage = 100 - acc
        else { v.percentage = Math.round(v.percentage * 100 / sum); acc += v.percentage }
      })
    }
    const data = await this._post('/alice/audio/conf_create_bot_voice', {
      voice_list: voiceList,
      pitch: Math.round((Number(pitch) || 0) * 10),
      speech_rate: Math.round((Number(speechRate) || 1) * 10),
      pitch_f64: Number(pitch) || 0,
      speech_rate_f64: Number(speechRate) || 1,
      bot_language: language || 'zh',
    })
    const sv = findDeep(data, o => o && typeof o === 'object' && (o.style_id || o.styleId) && (o.mix_voice_list !== undefined || o.mixVoiceList !== undefined || o.name !== undefined)) || data
    const styleId = sv?.style_id || sv?.styleId || sv?.id || ''
    return { styleId, voice: sv, voiceList }
  }

  async previewMix({ voices, pitch = 0, speechRate = 1, language = 'zh' } = {}) {
    if (!this.cookie) throw new Error('Doubao voice mixing needs a login cookie. Run: aitts login doubao <cookie>')
    const voiceList = voices.map(v => ({
      voice_id: v.voiceId ?? v.id ?? '',
      style_id: v.styleId ?? v.id ?? '',
      percentage: Math.round(Number(v.percentage) || 0),
    }))
    return this._post('/alice/audio/conf_preview_create', {
      pitch_f64: Number(pitch) || 0,
      speech_rate_f64: Number(speechRate) || 1,
      bot_language: language || 'zh',
      voice_list: voiceList,
    })
  }
}
