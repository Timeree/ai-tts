import { wavFromPcm } from '../util.mjs'

export const VOICES = [
  { id: 'stella', name: 'Stella', gender: 'female', desc: 'female, default', languages: 10, default: true },
  { id: 'tide', name: 'Tide', gender: 'male', desc: 'male', languages: 10 },
]

export class DeepSeekApiClient {
  constructor({ key, baseUrl = 'https://api.deepseek.com', timeout = 120000, verbose = false } = {}) {
    if (!key) throw new Error('Missing DeepSeek API key. Set DEEPSEEK_API_KEY or run: aitts login deepseek-api <key>')
    this.key = key
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.timeout = timeout
    this.verbose = verbose
  }

  async voices() {
    return { voices: VOICES, defaultVoiceId: 'stella', currentVoiceId: null }
  }

  async synthesize({ text, voice = 'stella', format = 'wav', filterMarkdown = true, timeout } = {}) {
    if (!text || !text.trim()) throw new Error('No text to synthesize')
    const chunks = splitText(text, 4000)
    const outFormat = format === 'pcm' ? 'pcm' : 'wav'
    const pcmParts = []
    for (const chunk of chunks) {
      if (this.verbose) console.error(`→ POST ${this.baseUrl}/v1/tools/tts (${chunk.length} chars)`)
      const res = await fetch(`${this.baseUrl}/v1/tools/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.key}`, Accept: '*/*' },
        body: JSON.stringify({ text: chunk, voice_id: voice, format: 'pcm', filter_markdown: filterMarkdown }),
        signal: AbortSignal.timeout(timeout || this.timeout),
      })
      if (!res.ok) {
        const t = await res.text()
        const err = new Error(`DeepSeek API TTS HTTP ${res.status}: ${t.slice(0, 300)}`)
        err.status = res.status; err.body = t; throw err
      }
      const b = Buffer.from(await res.arrayBuffer())
      pcmParts.push(b)
    }
    const pcm = Buffer.concat(pcmParts)
    return outFormat === 'pcm'
      ? { bytes: pcm, raw: pcm, format: 'pcm', sourceFormat: 'pcm', meta: { voice, chunks: chunks.length } }
      : { bytes: wavFromPcm(pcm, 24000, 1, 16), raw: pcm, format: 'wav', sourceFormat: 'pcm', meta: { voice, chunks: chunks.length } }
  }
}

function splitText(text, maxChars) {
  const s = text.trim()
  if (s.length <= maxChars) return [s]
  const out = []
  let cur = ''
  for (const line of s.split(/(?<=[。！？.!?\n])/)) {
    if ((cur + line).length > maxChars && cur) { out.push(cur.trim()); cur = '' }
    if (line.length > maxChars) {
      for (let i = 0; i < line.length; i += maxChars) out.push(line.slice(i, i + maxChars))
    } else cur += line
  }
  if (cur.trim()) out.push(cur.trim())
  return out.filter(Boolean)
}
