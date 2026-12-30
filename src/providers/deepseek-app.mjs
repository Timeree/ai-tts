import { sleep, uuid, wavFromPcm } from '../util.mjs'
import { solvePow } from '../pow.mjs'

export const VOICES = [
  { id: 'mira', name: '贝壳', gender: 'female', desc: '百变活泼', languages: 29, default: true },
  { id: 'echo', name: '白浪', gender: 'male', desc: '明朗坚定', languages: 29 },
  { id: 'stella', name: '海星', gender: 'female', desc: '俏皮甜美', languages: 10 },
  { id: 'tide', name: '暗潮', gender: 'male', desc: '低沉浑厚', languages: 10 },
]

export const ERROR_CODES = {
  0: 'SUCCESS', 1: 'INTERNAL_ERROR', 2: 'INVALID_INPUT', 3: 'SERVICE_ERROR', 4: 'QUOTA_EXCEEDED',
  5: 'RATE_LIMIT_REACHED', 6: 'NO_CONTENT', 7: 'UNSUPPORTED_LANGUAGE', 8: 'VOICE_UNSUPPORTED_LANGUAGE',
  9: 'NOT_AVAILABLE', 10: 'RESUME_EXPIRED', 11: 'FORBIDDEN', 12: 'CONTENT_FILTER',
}

export const ERROR_HINTS = {
  4: 'daily read-aloud quota exceeded', 5: 'too many requests', 6: 'message has no readable content',
  7: 'language not supported', 8: 'voice does not support language', 9: 'TTS not available for this account',
  10: 'resume token expired', 11: 'forbidden', 12: 'content filter rejected text',
}

const DEFAULT_BASE = 'https://chat.deepseek.com'
const DEFAULT_API = '/api/v0'

export class DeepSeekAppClient {
  constructor({ token, baseUrl = DEFAULT_BASE, timeout = 120000, verbose = false } = {}) {
    if (!token) throw new Error('Missing DeepSeek app userToken. Run: aitts login deepseek-app <token>')
    this.token = token.replace(/^Bearer\s+/i, '')
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.timeout = timeout
    this.verbose = verbose
    this.deviceId = uuid()
  }

  headers(extra = {}) {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${this.token}`,
      'x-client-platform': 'web',
      'x-client-version': '2.10.2',
      'x-client-locale': 'zh_CN',
      'x-device-id': this.deviceId,
      'x-device-model': '',
      'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60),
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      Origin: this.baseUrl,
      Referer: `${this.baseUrl}/`,
      ...extra,
    }
  }

  async request(path, { method = 'GET', body, extraHeaders = {}, timeout } = {}) {
    const url = path.startsWith('http') ? path : this.baseUrl + (path.startsWith('/') ? path : '/' + path)
    if (this.verbose) console.error(`→ ${method} ${url}`)
    const res = await fetch(url, {
      method,
      headers: this.headers(extraHeaders),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout || this.timeout),
    })
    const text = await res.text()
    let json
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
      error.status = res.status
      throw error
    }
    try { json = JSON.parse(text) } catch { throw new Error(`Invalid JSON (${res.status}): ${text.slice(0, 200)}`) }
    if (json.code !== 0) {
      const err = new Error(json.msg || `API error code ${json.code}`)
      err.code = json.code; err.body = json; throw err
    }
    const d = json.data
    if (d && typeof d === 'object' && 'biz_code' in d && d.biz_code !== 0) {
      const err = new Error(d.biz_msg || `biz_code ${d.biz_code}`)
      err.bizCode = d.biz_code; err.body = json; throw err
    }
    return d?.biz_data ?? d ?? json
  }

  async me() { return this.request(`${DEFAULT_API}/users/current`) }

  async voices() {
    const d = await this.request(`${DEFAULT_API}/chat/tts/voices`)
    return {
      voices: (d?.voices || []).map(v => ({
        id: v.voice_id,
        name: v.name_i18n?.zh || v.name_i18n?.en || v.voice_id,
        description: v.description_i18n?.zh || v.description_i18n?.en || '',
        gender: v.gender,
        languages: v.languages || [],
        demos: v.demo_urls || {},
        isDefault: !!v.is_default,
        palette: v.color_palette,
      })),
      defaultVoiceId: d?.default_voice_id,
      currentVoiceId: d?.current_voice_id,
    }
  }

  async setVoice(voiceId) {
    const d = await this.request(`${DEFAULT_API}/chat/tts/voice`, { method: 'POST', body: { voice_id: voiceId } })
    const code = d?.biz_code ?? 0
    if (code !== 0) throw new Error(`Voice switch failed (biz_code=${code})`)
    return true
  }

  async ticket() {
    const d = await this.request(`${DEFAULT_API}/auth/ticket`, { method: 'POST', body: { scope: 'tts' } })
    if (!d?.ticket) throw new Error('No TTS ticket returned')
    return d.ticket
  }

  async history(sessionId) {
    const d = await this.request(`${DEFAULT_API}/chat/history_messages?chat_session_id=${encodeURIComponent(sessionId)}`)
    return d?.chat_messages || []
  }

  async lastMessage(sessionId, { assistantOnly = false } = {}) {
    const msgs = await this.history(sessionId)
    const usable = msgs.filter(m => m && m.content && (!assistantOnly || /assistant/i.test(m.role || '')))
    const m = usable.at(-1)
    if (!m) throw new Error(`No readable message found in session ${sessionId}`)
    return m
  }

  async synthesize({ sessionId, messageId, format = 'pcm', timeout } = {}) {
    if (!sessionId || !messageId) throw new Error('DeepSeek app TTS requires --session and --message')
    const fmt = format === 'opus' ? 'opus' : 'pcm'
    const ticket = await this.ticket()
    const qs = new URLSearchParams({
      chat_session_id: String(sessionId), message_id: String(messageId),
      ticket, mode: 'manual', format: fmt,
    })
    const wsUrl = this.baseUrl.replace(/^http/, 'ws') + `${DEFAULT_API}/chat/tts/?${qs}`
    if (this.verbose) console.error(`→ WS ${wsUrl.replace(/ticket=[^&]+/, 'ticket=***')}`)
    return await new Promise((resolve, reject) => {
      const frames = new Map()
      let readyMeta = null
      let finished = false
      let timer
      const ws = new WebSocket(wsUrl)
      ws.binaryType = 'arraybuffer'
      const done = (err, meta) => {
        if (finished) return; finished = true
        clearTimeout(timer)
        try { ws.close() } catch {}
        if (err) return reject(err)
        const seqs = [...frames.keys()].sort((a, b) => a - b)
        const chunks = seqs.map(s => Buffer.from(frames.get(s)))
        const bytes = Buffer.concat(chunks)
        if (!bytes.length) return reject(new Error('TTS returned empty audio'))
        const outFormat = meta?.format || fmt
        resolve({
          bytes: outFormat === 'pcm' ? wavFromPcm(bytes, 24000, 1, 16) : bytes,
          raw: bytes,
          format: outFormat === 'pcm' ? 'wav' : outFormat,
          sourceFormat: outFormat,
          meta,
        })
      }
      timer = setTimeout(() => done(new Error(`TTS WebSocket timeout after ${(timeout || this.timeout) / 1000}s`)), timeout || this.timeout)
      ws.onopen = () => { if (this.verbose) console.error('WS connected') }
      ws.onmessage = ev => {
        if (typeof ev.data === 'string') {
          let m; try { m = JSON.parse(ev.data) } catch { return }
          if (this.verbose) console.error('WS', m)
          if (m.event === 'ready') {
            readyMeta = m
            safeSend(ws, { event: 'ack', received_seq: 0, played_seq: 0 })
          } else if (m.event === 'finish') {
            const code = m.code === undefined || m.code === null ? 0 : Number(m.code)
            if (code !== 0 && code !== undefined) {
              const name = ERROR_CODES[code] || 'ERROR'
              const hint = ERROR_HINTS[code] ? ` (${ERROR_HINTS[code]})` : ''
              return done(new Error(`TTS failed: ${name} [${code}]${hint}${m.msg ? ': ' + m.msg : ''}`))
            }
            done(null, readyMeta)
          } else if (m.event === 'error') {
            done(new Error(`TTS error: ${m.msg || JSON.stringify(m)}`))
          }
          return
        }
        const buf = Buffer.from(ev.data)
        if (buf.length < 4) return
        const seq = buf.readUInt32BE(0)
        frames.set(seq, buf.subarray(4))
        safeSend(ws, { event: 'ack', received_seq: seq, played_seq: seq })
      }
      ws.onerror = () => done(new Error('WebSocket error'))
      ws.onclose = () => {
        if (!finished) {
          if (frames.size) done(null, readyMeta)
          else done(new Error('WebSocket closed without audio'))
        }
      }
    })
  }

  async createSession() {
    const d = await this.request(`${DEFAULT_API}/chat_session/create`, { method: 'POST', body: {} })
    const id = d?.chat_session?.id
    if (!id) throw new Error('Could not create chat session')
    return id
  }

  async powChallenge(targetPath = `${DEFAULT_API}/chat/completion`) {
    const d = await this.request(`${DEFAULT_API}/chat/create_pow_challenge`, { method: 'POST', body: { target_path: targetPath } })
    return d?.challenge
  }

  async complete({ sessionId, prompt, modelType = 'default', timeout = 120000 } = {}) {
    if (!sessionId || typeof prompt !== 'string' || !prompt.trim()) throw new Error('DeepSeek completion requires sessionId and non-empty prompt')
    const targetPath = `${DEFAULT_API}/chat/completion`
    const challenge = await this.powChallenge(targetPath)
    if (!challenge) throw new Error('No PoW challenge returned')
    const answer = solvePow(challenge)
    const pow = Buffer.from(JSON.stringify({
      algorithm: challenge.algorithm, challenge: challenge.challenge, salt: challenge.salt,
      answer, signature: challenge.signature, target_path: targetPath,
    })).toString('base64')
    const url = this.baseUrl + targetPath
    if (this.verbose) console.error(`→ POST ${url} (SSE)`)
    const res = await fetch(url, {
      method: 'POST',
      headers: this.headers({
        Accept: 'text/event-stream',
        'X-DS-PoW-Response': pow,
        'x-client-bundle-id': 'com.deepseek.chat',
      }),
      body: JSON.stringify({
        chat_session_id: sessionId, parent_message_id: null, model_type: modelType,
        prompt, ref_file_ids: [], thinking_enabled: false, search_enabled: false,
        source: null, action: null, preempt: false,
      }),
      signal: AbortSignal.timeout(timeout),
    })
    if (!res.ok) throw new Error(`Completion HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
    if (!res.body) throw new Error('Completion response has no stream body')
    const result = { sessionId, requestMessageId: null, responseMessageId: null, text: '' }
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let evName = '', dataLines = [], hasData = false
    const handleEvent = async () => {
      if (!evName && !hasData) return false
      const raw = dataLines.join('\n')
      dataLines = []
      hasData = false
      let data
      try { data = raw ? JSON.parse(raw) : '' } catch { data = raw }
      if (evName === 'ready' && data && typeof data === 'object') {
        result.requestMessageId = data.request_message_id ?? null
        result.responseMessageId = data.response_message_id ?? null
      } else if (evName === 'delta' && data && typeof data === 'object') {
        if (typeof data.content === 'string') result.text += data.content
        else if (typeof data.v === 'string' && /content/.test(data.p || '')) result.text += data.v
      } else if (evName === 'finish' || evName === 'close') {
        const code = data?.code
        if (evName === 'finish' && code !== undefined && code !== null && ![0, '0', 'success'].includes(code)) {
          throw new Error(`Completion failed: ${data.msg || `code ${data.code}`}`)
        }
        await reader.cancel().catch(() => {})
        evName = ''
        return true
      } else if (evName === 'error') {
        await reader.cancel().catch(() => {})
        throw new Error(`Completion stream error: ${typeof data === 'string' ? data : data?.msg || JSON.stringify(data)}`)
      }
      evName = ''
      return false
    }
    while (true) {
      const { value, done } = await reader.read()
      if (!done) buf += dec.decode(value, { stream: true })
      else buf += dec.decode()
      if (!result.requestMessageId && !result.responseMessageId && buf.charCodeAt(0) === 0xfeff) buf = buf.slice(1)
      let idx
      while ((idx = buf.indexOf('\n')) >= 0 || (done && buf.length)) {
        const line = (idx < 0 ? buf : buf.slice(0, idx)).replace(/\r$/, '')
        buf = idx < 0 ? '' : buf.slice(idx + 1)
        if (!line) {
          if (await handleEvent()) return result
        } else if (line.startsWith('event:')) evName = line.slice(6).trim()
        else if (line.startsWith('data:')) { dataLines.push(line.slice(5).replace(/^ /, '')); hasData = true }
        if (idx < 0) break
      }
      if (done) break
    }
    if (dataLines.length && await handleEvent()) return result
    if (!result.requestMessageId && !result.responseMessageId) throw new Error('Completion stream ended without message IDs')
    return result
  }

  async say(text, { modelType = 'default', voice, format = 'pcm', timeout } = {}) {
    const sessionId = await this.createSession()
    const r = await this.complete({ sessionId, prompt: text, modelType, timeout })
    if (voice) await this.setVoice(voice)
    const candidates = [r.requestMessageId, r.responseMessageId].filter(Boolean)
    let lastErr
    for (const messageId of candidates) {
      try {
        const out = await this.synthesize({ sessionId, messageId, format, timeout })
        out.meta = { ...out.meta, sessionId, messageId, source: messageId === r.requestMessageId ? 'request' : 'response' }
        return out
      } catch (e) { lastErr = e }
    }
    throw lastErr || new Error('No message id available for TTS')
  }
}

function safeSend(ws, obj) {
  try { if (ws.readyState === 1) ws.send(JSON.stringify(obj)) } catch {}
}
