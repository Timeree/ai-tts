import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CONFIG_PATH, readConfig, writeConfig, getPath, setPath, unsetPath } from './config.mjs'
import { parseArgs, readTextInput, writeFileBytes, encodeAudio, playFile, defaultOutPath, jsonPrint, wavFromPcm } from './util.mjs'
import { DeepSeekAppClient, VOICES as APP_VOICES } from './providers/deepseek-app.mjs'
import { DeepSeekApiClient, VOICES as API_VOICES } from './providers/deepseek-api.mjs'

const HELP = `aitts - AI app audio/TTS extraction CLI

Usage:
  aitts voices [provider]                     List voices
  aitts voice <voice-id> [provider]           Switch/save default voice
  aitts demo <voice> [-o file.mp3]            Download public voice demo
  aitts say [options] [text|-]                Synthesize arbitrary text
  aitts read [options] -s <session> [-m id]   Read an existing chat message (deepseek-app)
  aitts last -s <session> [options]           Read last message of a session
  aitts login <provider> [token|-]            Save token/key (stdin if omitted)
  aitts config <path|list|get|set|unset> ...  Manage config
  aitts doctor                                Check config and connectivity
  aitts providers                             List providers

Options:
  -p, --provider <name>      deepseek-app (ds) | deepseek-api (ds-api)
  -v, --voice <voice-id>     Voice id (mira|echo|stella|tide)
  -o, --out <path>           Output file, or - for stdout
  -f, --file <path>          Read text from file
  -s, --session <id>         Chat session id (deepseek-app)
  -m, --message <id>         Message id (deepseek-app)
      --format <fmt>         wav (default) | pcm | opus
      --model <type>         Chat model type for temporary session (default: default)
      --filter-markdown      Keep/drop markdown (deepseek-api)
      --no-filter-markdown
      --play                 Play result with ffplay/mpv
      --json                 Machine-readable output
      --verbose              Print request debug info
      --timeout <ms>         Request timeout (default 120000)
  -h, --help

Env:
  AITTS_DS_TOKEN / AITTS_DS_API_KEY / DEEPSEEK_API_KEY / AITTS_PROVIDER / AITTS_VOICE
`

const ALIASES = { ds: 'deepseek-app', 'deepseek-app': 'deepseek-app', deepseek: 'deepseek-app', api: 'deepseek-api', 'ds-api': 'deepseek-api', 'deepseek-api': 'deepseek-api' }

function providerName(v) {
  const p = ALIASES[String(v || '').toLowerCase()]
  if (!p) throw new Error(`Unknown provider: ${v}`)
  return p
}

function cfgProvider(cfg, provider) {
  return provider === 'deepseek-app'
    ? {
        token: cfg.deepseekApp?.token || process.env.AITTS_DS_TOKEN || process.env.DEEPSEEK_USER_TOKEN,
        voice: cfg.deepseekApp?.voice || process.env.AITTS_VOICE,
        baseUrl: cfg.deepseekApp?.baseUrl || 'https://chat.deepseek.com',
      }
    : {
        key: cfg.deepseekApi?.key || process.env.AITTS_DS_API_KEY || process.env.DEEPSEEK_API_KEY,
        voice: cfg.deepseekApi?.voice || process.env.AITTS_VOICE,
        baseUrl: cfg.deepseekApi?.baseUrl || 'https://api.deepseek.com',
      }
}

function makeClient(cfg, provider, opts) {
  const c = cfgProvider(cfg, provider)
  const timeout = opts.timeout ? Number(opts.timeout) : 120000
  if (provider === 'deepseek-app') return new DeepSeekAppClient({ token: c.token, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
  return new DeepSeekApiClient({ key: opts.key || c.key, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
}

function resolveProvider(opts, cfg) {
  return providerName(opts.provider || process.env.AITTS_PROVIDER || cfg.provider || 'deepseek-app')
}

function resolveVoice(opts, cfg, provider) {
  return opts.voice || process.env.AITTS_VOICE || cfgProvider(cfg, provider).voice || (provider === 'deepseek-app' ? 'mira' : 'stella')
}

async function maybeSetVoice(client, provider, opts, cfg) {
  const wanted = opts.voice || cfgProvider(cfg, provider).voice
  if (!wanted) return
  if (provider === 'deepseek-app') await client.setVoice(wanted)
}

function outputAudio(result, opts, provider, voice) {
  let bytes = result.bytes
  let ext = '.wav'
  let convertFromWav = false
  if (opts.format === 'pcm') { bytes = result.raw; ext = '.pcm' }
  else if (opts.format === 'opus') {
    if (result.sourceFormat === 'opus') { bytes = result.raw; ext = '.opus' }
    else { bytes = wavFromPcm(result.raw, 24000, 1, 16); ext = '.wav'; convertFromWav = true }
  }
  const defExt = opts.format === 'pcm' ? '.pcm' : opts.format === 'opus' ? '.opus' : '.wav'
  const out = opts.out || (opts.play ? path.join(os.tmpdir(), `aitts-${process.pid}${defExt}`) : defaultOutPath(voice).replace(/\.wav$/, defExt))
  let finalPath = out
  if (out !== '-') {
    const targetExt = path.extname(out).toLowerCase()
    if (bytes !== result.bytes || result.format !== 'wav') bytes = bytes
    if (['.mp3', '.ogg', '.m4a', '.flac', '.aac', '.opus'].includes(targetExt) && ext !== '.wav' && !convertFromWav) {
      finalPath = encodeAudio(wavFromPcm(bytes, 24000, 1, 16), out)
    } else if (['.mp3', '.ogg', '.m4a', '.flac', '.aac', '.opus'].includes(targetExt) && (result.format === 'wav' || convertFromWav)) {
      finalPath = encodeAudio(bytes, out)
    } else {
      writeFileBytes(out, bytes)
    }
  } else {
    process.stdout.write(Buffer.from(bytes))
  }
  if (opts.play && finalPath !== '-') {
    try { playFile(finalPath) } catch (e) { console.error(e.message) }
    if (!opts.out) try { fs.unlinkSync(finalPath) } catch {}
  }
  if (opts.json) {
    jsonPrint({ provider, voice, out: finalPath, format: result.format, bytes: bytes.length, meta: result.meta || null })
  } else if (finalPath !== '-') {
    console.log(finalPath)
  }
  return finalPath
}

function cmdProviders() {
  console.log('deepseek-app   DeepSeek App (web/APK protocol, free account voices: mira/echo/stella/tide)')
  console.log('deepseek-api   DeepSeek Open Platform /v1/tools/tts (paid API key: stella/tide)')
}

async function cmdVoices(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  let data
  if (provider === 'deepseek-app') {
    const c = cfgProvider(cfg, provider)
    if (c.token) {
      try { data = await makeClient(cfg, provider, opts).voices() }
      catch (e) { if (opts.verbose) console.error(`online voices failed: ${e.message}`) }
    }
    if (!data) data = { voices: APP_VOICES.map(v => ({ ...v })), defaultVoiceId: 'mira', currentVoiceId: null, offline: true }
  } else {
    data = { voices: API_VOICES.map(v => ({ ...v })), defaultVoiceId: 'stella', currentVoiceId: cfg.deepseekApi?.voice || null }
  }
  if (opts.json) return jsonPrint(data)
  const cur = data.currentVoiceId || cfgProvider(cfg, provider).voice
  if (data.offline) console.log('# offline built-in table (no token configured)')
  console.log('ID\tNAME\tGENDER\tDESC\tLANGS')
  for (const v of data.voices) {
    console.log(`${v.id}${v.id === cur ? '*' : ''}\t${v.name}\t${v.gender || ''}\t${v.description || v.desc || ''}\t${Array.isArray(v.languages) ? v.languages.length : v.languages || ''}`)
  }
  if (data.currentVoiceId) console.log(`current: ${data.currentVoiceId}  default: ${data.defaultVoiceId}`)
}

async function cmdVoice(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  const id = opts._[1] || opts._[0]
  if (!id) throw new Error('Usage: aitts voice <voice-id> [provider]')
  const provArg = opts._[2] || opts._[1]
  const p = opts.provider ? provider : (provArg && ALIASES[String(provArg).toLowerCase()] ? providerName(provArg) : provider)
  if (p === 'deepseek-app') {
    await makeClient(cfg, p, opts).setVoice(id)
    setPath(cfg, 'deepseekApp.voice', id)
  } else {
    setPath(cfg, 'deepseekApi.voice', id)
  }
  writeConfig(cfg)
  console.log(`voice set: ${p} -> ${id}`)
}

async function cmdDemo(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  const id = opts.voice || opts._[1] || opts._[0] || 'mira'
  let url = null
  try {
    if (provider === 'deepseek-app' && cfgProvider(cfg, provider).token) {
      const v = (await makeClient(cfg, provider, opts).voices()).voices.find(x => x.id === id)
      const demos = v?.demos || {}
      url = demos.zh || Object.values(demos)[0]
    }
  } catch {}
  if (!url && id === 'mira') url = 'https://cdn.deepseek.com/chat/tts/voice-demos/mira_zh.79e34098.mp3'
  if (!url) throw new Error(`No demo URL for ${id} without an authenticated voices call`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Demo download failed: HTTP ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  const out = opts.out || `aitts-demo-${id}.mp3`
  writeFileBytes(out, bytes)
  if (opts.play) playFile(out)
  if (opts.json) jsonPrint({ voice: id, url, out, bytes: bytes.length })
  else console.log(out)
}

function inspectFormat(result, opts) {
  if (opts.format) return opts.format
  return 'wav'
}

async function cmdSay(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  const text = readTextInput(opts, opts._.slice(1))
  if (!text || !text.trim()) throw new Error('No text provided (pass text, -f file, or pipe stdin)')
  const voice = resolveVoice(opts, cfg, provider)
  const client = makeClient(cfg, provider, opts)
  const fmt = opts.format === 'opus' ? 'opus' : 'pcm'
  let result
  if (provider === 'deepseek-app') {
    await maybeSetVoice(client, provider, opts, cfg)
    result = await client.say(text, { modelType: opts.model || 'default', format: fmt, timeout: opts.timeout ? Number(opts.timeout) : undefined })
  } else {
    result = await client.synthesize({ text, voice, format: fmt === 'opus' ? 'wav' : fmt, filterMarkdown: opts['filter-markdown'] !== false, timeout: opts.timeout ? Number(opts.timeout) : undefined })
  }
  outputAudio(result, opts, provider, voice)
}

async function cmdRead(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  if (provider !== 'deepseek-app') throw new Error('read/last only applies to deepseek-app; use say for deepseek-api')
  if (!opts.session) throw new Error('Missing --session <chat_session_id>')
  const client = makeClient(cfg, provider, opts)
  const voice = resolveVoice(opts, cfg, provider)
  await maybeSetVoice(client, provider, opts, cfg)
  let messageId = opts.message
  if (!messageId) {
    const m = await client.lastMessage(opts.session)
    messageId = m.message_id
    if (opts.verbose) console.error(`picked message ${messageId}`)
  }
  const fmt = opts.format === 'opus' ? 'opus' : 'pcm'
  const result = await client.synthesize({ sessionId: opts.session, messageId, format: fmt, timeout: opts.timeout ? Number(opts.timeout) : undefined })
  result.meta = { ...(result.meta || {}), sessionId: opts.session, messageId }
  outputAudio(result, opts, provider, voice)
}

async function cmdLogin(opts, cfg) {
  const provider = providerName(opts._[1] || opts.provider || 'deepseek-app')
  let token = opts.token || opts._[2]
  if (!token) token = fs.readFileSync(0, 'utf8').trim()
  if (!token) throw new Error('Missing token/key (pass as argument or stdin)')
  if (provider === 'deepseek-app') {
    token = token.replace(/^Bearer\s+/i, '')
    setPath(cfg, 'deepseekApp.token', token)
    writeConfig(cfg)
    try {
      const c = new DeepSeekAppClient({ token, baseUrl: opts['base-url'] || cfg.deepseekApp.baseUrl, verbose: !!opts.verbose })
      const r = await c.voices()
      console.log(`logged in: deepseek-app token saved, voices=${r.voices.length}`)
    } catch (e) { console.error(`token saved, verification failed: ${e.message}`) }
  } else {
    setPath(cfg, 'deepseekApi.key', token)
    writeConfig(cfg)
    console.log('saved: deepseek-api key')
  }
}

function cmdConfig(opts, cfg) {
  const sub = opts._[1] || 'list'
  if (sub === 'path') return console.log(CONFIG_PATH)
  if (sub === 'list' || sub === 'show') return console.log(JSON.stringify(cfg, null, 2))
  if (sub === 'get') {
    const v = getPath(cfg, opts._[2])
    return console.log(v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v))
  }
  if (sub === 'set') {
    const k = opts._[2], v = opts._[3]
    if (!k || v === undefined) throw new Error('Usage: aitts config set <key> <value>')
    let val = v
    if (v === 'true') val = true; else if (v === 'false') val = false; else if (/^\d+$/.test(v)) val = Number(v)
    setPath(cfg, k, val); writeConfig(cfg)
    return console.log(`${k}=${val}`)
  }
  if (sub === 'unset') {
    const k = opts._[2]
    if (!k) throw new Error('Usage: aitts config unset <key>')
    unsetPath(cfg, k); writeConfig(cfg)
    return console.log(`unset ${k}`)
  }
  throw new Error('Usage: aitts config <path|list|get|set|unset> ...')
}

async function cmdDoctor(opts, cfg) {
  const out = { config: CONFIG_PATH, providers: {} }
  const app = cfgProvider(cfg, 'deepseek-app')
  const api = cfgProvider(cfg, 'deepseek-api')
  out.providers['deepseek-app'] = { token: !!app.token, voice: app.voice || null, baseUrl: app.baseUrl }
  out.providers['deepseek-api'] = { key: !!api.key, voice: api.voice || null, baseUrl: api.baseUrl }
  try {
    const r = await fetch('https://cdn.deepseek.com/chat/tts/voice-demos/mira_zh.79e34098.mp3', { method: 'HEAD', signal: AbortSignal.timeout(10000) })
    out.demoCdn = r.ok ? `ok (${r.status})` : `http ${r.status}`
  } catch (e) { out.demoCdn = `error: ${e.message}` }
  if (app.token) {
    try {
      const r = await makeClient(cfg, 'deepseek-app', opts).voices()
      out.providers['deepseek-app'].live = `ok (${r.voices.length} voices, current=${r.currentVoiceId})`
      out.providers['deepseek-app'].voices = r.voices.map(v => ({ id: v.id, name: v.name, languages: v.languages.length, demos: Object.keys(v.demos) }))
    } catch (e) { out.providers['deepseek-app'].live = `error: ${e.message}` }
  }
  if (opts.json) return jsonPrint(out)
  console.log(JSON.stringify(out, null, 2))
}

export async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help || opts._.length === 0) return console.log(HELP)
  const cmd = opts._[0]
  const cfg = readConfig()
  const sub = opts._[1]
  if (cmd === 'providers') return cmdProviders()
  if (cmd === 'voices') {
    if (sub && ALIASES[sub.toLowerCase()] && !opts.provider) opts.provider = sub
    return cmdVoices(opts, cfg)
  }
  if (cmd === 'voice') return cmdVoice(opts, cfg)
  if (cmd === 'demo') {
    if (sub && ALIASES[sub.toLowerCase()] && !opts.provider) opts.provider = sub
    return cmdDemo(opts, cfg)
  }
  if (cmd === 'say') return cmdSay(opts, cfg)
  if (cmd === 'read' || cmd === 'last') return cmdRead(opts, cfg)
  if (cmd === 'login') return cmdLogin(opts, cfg)
  if (cmd === 'config') return cmdConfig(opts, cfg)
  if (cmd === 'doctor') return cmdDoctor(opts, cfg)
  if (cmd === 'version' || cmd === '--version') return console.log('aitts 0.1.0')
  throw new Error(`Unknown command: ${cmd}\nRun: aitts --help`)
}
