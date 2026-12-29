import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CONFIG_PATH, readConfig, writeConfig, getPath, setPath, unsetPath } from './config.mjs'
import { parseArgs, readTextInput, writeFileBytes, encodeAudio, playFile, defaultOutPath, jsonPrint, wavFromPcm } from './util.mjs'
import { DeepSeekAppClient, VOICES as APP_VOICES } from './providers/deepseek-app.mjs'
import { DeepSeekApiClient, VOICES as API_VOICES } from './providers/deepseek-api.mjs'
import { DoubaoClient, VOICES as DOUBAO_VOICES, DEFAULT_VOICE as DOUBAO_DEFAULT_VOICE } from './providers/doubao.mjs'

const HELP = `aitts - AI app audio/TTS extraction CLI

Usage:
  aitts voices [provider] [keyword]           List voices (optional keyword filter)
  aitts voice <voice-id> [provider]           Switch/save default voice
  aitts mix <voice[:pct]> ... [options]       Mix Doubao voices (needs login cookie)
  aitts demo <voice> [-o file.mp3]            Download public voice demo
  aitts say [options] [text|-]                Synthesize arbitrary text
  aitts read [options] -s <session> [-m id]   Read an existing chat message (deepseek-app)
  aitts last -s <session> [options]           Read last message of a session
  aitts login <provider> [token|-]            Save token/key/cookie (stdin if omitted)
  aitts config <path|list|get|set|unset> ...  Manage config
  aitts doctor                                Check config and connectivity
  aitts update [remote] [--check]             Pull latest code from git
  aitts providers                             List providers

Options:
  -p, --provider <name>      doubao (db) | deepseek-app (ds) | deepseek-api (ds-api)
  -v, --voice <voice-id>     Voice/style id
  -o, --out <path>           Output file, or - for stdout
  -f, --file <path>          Read text from file
  -s, --session <id>         Chat session id (deepseek-app)
  -m, --message <id>         Message id (deepseek-app)
      --format <fmt>         wav (default) | pcm | opus
      --rate <n>             Speech rate (doubao: 0.7-2.0, default 1)
      --pitch <n>            Pitch (doubao: -3..3, default 0)
      --language <code>      Language (default: zh)
      --split <n>            Auto-split long text into chunks of n chars (doubao, default 400)
      --cookie <str>         Doubao login cookie (for mix/online voices)
      --name <str>           Mix name (saved locally)
      --preview              Preview mix before saving (doubao mix)
      --model <type>         Chat model type for temporary session (default: default)
      --filter-markdown      Keep/drop markdown (deepseek-api)
      --no-filter-markdown
      --play                 Play result with ffplay/mpv
      --json                 Machine-readable output
      --verbose              Print request debug info
      --timeout <ms>         Request timeout (default 120000)
  -h, --help

Env:
  DOUBAO_COOKIE / AITTS_DOUBAO_COOKIE / AITTS_DS_TOKEN / AITTS_DS_API_KEY / DEEPSEEK_API_KEY / AITTS_PROVIDER / AITTS_VOICE
`

const ALIASES = { ds: 'deepseek-app', 'deepseek-app': 'deepseek-app', deepseek: 'deepseek-app', api: 'deepseek-api', 'ds-api': 'deepseek-api', 'deepseek-api': 'deepseek-api', db: 'doubao', doubao: 'doubao', 'doubao-app': 'doubao' }

function providerName(v) {
  const p = ALIASES[String(v || '').toLowerCase()]
  if (!p) throw new Error(`Unknown provider: ${v}`)
  return p
}

function cfgProvider(cfg, provider) {
  if (provider === 'doubao') {
    const d = cfg.doubao || {}
    return {
      cookie: d.cookie || process.env.DOUBAO_COOKIE || process.env.AITTS_DOUBAO_COOKIE || '',
      voice: d.voice || process.env.AITTS_VOICE,
      rate: d.rate,
      pitch: d.pitch,
      language: d.language || 'zh',
      baseUrl: d.baseUrl || 'https://www.doubao.com',
    }
  }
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
  if (provider === 'doubao') return new DoubaoClient({ cookie: opts.cookie || c.cookie, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
  if (provider === 'deepseek-app') return new DeepSeekAppClient({ token: c.token, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
  return new DeepSeekApiClient({ key: opts.key || c.key, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
}

function resolveProvider(opts, cfg) {
  return providerName(opts.provider || process.env.AITTS_PROVIDER || cfg.provider || 'deepseek-app')
}

function resolveVoice(opts, cfg, provider) {
  const def = provider === 'doubao' ? DOUBAO_DEFAULT_VOICE : provider === 'deepseek-app' ? 'mira' : 'stella'
  return opts.voice || process.env.AITTS_VOICE || cfgProvider(cfg, provider).voice || def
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
  console.log('doubao         Doubao App/web TTS (no login needed, voice mixing: db)')
  console.log('deepseek-app   DeepSeek App (web/APK protocol, free account voices: mira/echo/stella/tide)')
  console.log('deepseek-api   DeepSeek Open Platform /v1/tools/tts (paid API key: stella/tide)')
}

async function cmdVoices(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  let data
  if (provider === 'doubao') {
    const c = cfgProvider(cfg, provider)
    try { data = await makeClient(cfg, provider, opts).voices() }
    catch (e) {
      if (opts.verbose) console.error(`online voices failed: ${e.message}`)
      data = { voices: DOUBAO_VOICES.map(v => ({ ...v })), defaultVoiceId: DOUBAO_DEFAULT_VOICE, currentVoiceId: c.voice || null, offline: true }
    }
  } else if (provider === 'deepseek-app') {
    const c = cfgProvider(cfg, provider)
    if (c.token) {
      try { data = await makeClient(cfg, provider, opts).voices() }
      catch (e) { if (opts.verbose) console.error(`online voices failed: ${e.message}`) }
    }
    if (!data) data = { voices: APP_VOICES.map(v => ({ ...v })), defaultVoiceId: 'mira', currentVoiceId: null, offline: true }
  } else {
    data = { voices: API_VOICES.map(v => ({ ...v })), defaultVoiceId: 'stella', currentVoiceId: cfg.deepseekApi?.voice || null }
  }
  const kw = String(opts.keyword || '').trim().toLowerCase()
  const voices = kw
    ? data.voices.filter(v => [v.id, v.voiceId, v.name, v.gender, v.description, v.desc, Array.isArray(v.languages) ? v.languages.join(' ') : v.languages].filter(Boolean).join(' ').toLowerCase().includes(kw))
    : data.voices
  if (opts.json) return jsonPrint({ ...data, voices, keyword: kw || undefined })
  const cur = data.currentVoiceId || cfgProvider(cfg, provider).voice
  if (data.offline) console.log('# offline built-in table (no token configured)')
  console.log('ID\tNAME\tGENDER\tDESC\tLANGS')
  for (const v of voices) {
    console.log(`${v.id}${v.id === cur ? '*' : ''}\t${v.name}\t${v.gender || ''}\t${v.description || v.desc || ''}\t${Array.isArray(v.languages) ? v.languages.join(',') : v.languages || ''}`)
  }
  console.log(kw ? `filtered: ${voices.length}/${data.voices.length} (${kw})` : `total: ${voices.length}`)
  if (data.currentVoiceId) console.log(`current: ${data.currentVoiceId}  default: ${data.defaultVoiceId}`)
}

async function cmdVoice(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  const id = opts._[1] || opts._[0]
  if (!id) throw new Error('Usage: aitts voice <voice-id> [provider]')
  const provArg = opts._[2] || opts._[1]
  const p = opts.provider ? provider : (provArg && ALIASES[String(provArg).toLowerCase()] ? providerName(provArg) : provider)
  if (p === 'doubao') {
    setPath(cfg, 'doubao.voice', id)
  } else if (p === 'deepseek-app') {
    await makeClient(cfg, p, opts).setVoice(id)
    setPath(cfg, 'deepseekApp.voice', id)
  } else {
    setPath(cfg, 'deepseekApi.voice', id)
  }
  writeConfig(cfg)
  console.log(`voice set: ${p} -> ${id}`)
}

function parseMixArgs(args) {
  const out = []
  for (const a of args) {
    if (!a || a.startsWith('-')) continue
    const m = a.match(/^(.+?)[:=](\d+(?:\.\d+)?)$/)
    if (m) out.push({ id: m[1], percentage: Number(m[2]) })
    else out.push({ id: a, percentage: 0 })
  }
  return out
}

async function cmdMix(opts, cfg) {
  let args = opts._.slice(1)
  if (args[0] && ALIASES[args[0].toLowerCase()] && !opts.provider) opts.provider = args.shift()
  const provider = providerName(opts.provider || process.env.AITTS_PROVIDER || cfg.provider || 'doubao')
  if (provider !== 'doubao') throw new Error('mix only applies to doubao')
  const voices = parseMixArgs(args)
  if (!voices.length) throw new Error('Usage: aitts mix <voice[:pct]> <voice[:pct]> [...] [--rate 1] [--pitch 0]')
  if (voices.length > 3) throw new Error('Doubao mixes up to 3 voices')
  const c = cfgProvider(cfg, provider)
  const client = makeClient(cfg, provider, opts)
  if (opts.preview) {
    const data = await client.previewMix({ voices, pitch: Number(opts.pitch ?? c.pitch ?? 0), speechRate: Number(opts.rate ?? c.rate ?? 1), language: opts.language || c.language })
    const url = findProp(data, ['url', 'audio_url', 'preview_audio', 'previewAudio', 'audio'])
    if (url && /^https?:/.test(url)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(60000) })
      if (!r.ok) throw new Error(`Preview download failed: HTTP ${r.status}`)
      const out = opts.out || `aitts-mix-preview-${Date.now()}.mp3`
      writeFileBytes(out, Buffer.from(await r.arrayBuffer()))
      if (opts.json) return jsonPrint({ preview: out, url, data })
      return console.log(out)
    }
    return jsonPrint(data)
  }
  const res = await client.createMix({ voices, pitch: Number(opts.pitch ?? c.pitch ?? 0), speechRate: Number(opts.rate ?? c.rate ?? 1), language: opts.language || c.language })
  if (!res.styleId) throw new Error('Doubao mix response missing style_id: ' + JSON.stringify(res.voice).slice(0, 300))
  setPath(cfg, 'doubao.voice', res.styleId)
  setPath(cfg, 'doubao.mix', {
    name: opts.name || null,
    styleId: res.styleId,
    voices,
    rate: Number(opts.rate ?? c.rate ?? 1),
    pitch: Number(opts.pitch ?? c.pitch ?? 0),
    language: opts.language || c.language,
    extra: res.voice?.extra || null,
    createdAt: new Date().toISOString(),
  })
  writeConfig(cfg)
  if (opts.json) return jsonPrint({ styleId: res.styleId, voices: res.voiceList, saved: 'doubao.voice' })
  console.log(res.styleId)
}

function findProp(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null
  for (const k of keys) if (typeof obj[k] === 'string' && obj[k]) return obj[k]
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') {
      const r = findProp(v, keys, depth + 1)
      if (r) return r
    }
  }
  return null
}

async function cmdDemo(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  const id = opts.voice || opts._[1] || opts._[0] || (provider === 'doubao' ? DOUBAO_DEFAULT_VOICE : 'mira')
  if (provider === 'doubao') {
    const client = makeClient(cfg, provider, opts)
    const res = await client.synth('你好，这是豆包音色试听。', { speaker: id, speechRate: 1, pitch: 0, language: 'zh' })
    if (opts.out && opts.out !== '-' && /\.(mp3|ogg|m4a|flac|aac)$/i.test(opts.out)) {
      const out = encodeAudio(res.bytes, opts.out)
      if (opts.play) playFile(out)
      if (opts.json) jsonPrint({ provider, voice: id, out, bytes: res.bytes.length })
      else console.log(out)
      return
    }
    return outputAudio(res, opts, provider, id)
  }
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
  if (provider === 'doubao') {
    const c = cfgProvider(cfg, provider)
    result = await client.synth(text, {
      speaker: voice,
      speechRate: opts.rate !== undefined ? Number(opts.rate) : (c.rate !== undefined ? Number(c.rate) : 1),
      pitch: opts.pitch !== undefined ? Number(opts.pitch) : (c.pitch !== undefined ? Number(c.pitch) : 0),
      language: opts.language || c.language || 'zh',
      format: opts.format === 'pcm' ? 'pcm' : 'wav',
      timeout: opts.timeout ? Number(opts.timeout) : undefined,
      maxChars: opts.split ? Number(opts.split) : 400,
    })
  } else if (provider === 'deepseek-app') {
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
  if (provider === 'doubao') {
    setPath(cfg, 'doubao.cookie', token)
    writeConfig(cfg)
    try {
      const c = new DoubaoClient({ cookie: token, baseUrl: opts['base-url'] || cfg.doubao?.baseUrl, verbose: !!opts.verbose })
      const r = await c.voices()
      console.log(`logged in: doubao cookie saved, voices=${r.voices.length}`)
    } catch (e) { console.error(`cookie saved, verification failed: ${e.message}`) }
  } else if (provider === 'deepseek-app') {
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

function findRepoRoot() {
  let dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error('当前安装不是 git 仓库（找不到 .git），无法更新')
}

function gitOut(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (e) {
    const msg = String(e.stderr || e.stdout || e.message || '').trim()
    throw new Error(`git ${args.join(' ')} 失败: ${msg}`)
  }
}

function cmdUpdate(opts) {
  const repo = findRepoRoot()
  const remote = opts._[1] || 'origin'
  const branch = gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === 'HEAD') throw new Error('当前处于 detached HEAD，无法自动更新')
  const before = gitOut(repo, ['rev-parse', 'HEAD'])
  if (!opts.check) {
    const dirty = gitOut(repo, ['status', '--porcelain', '--untracked-files=no'])
    if (dirty) throw new Error('工作区有未提交修改，请先提交或执行 git stash 后再更新')
  }
  const remotes = gitOut(repo, ['remote']).split('\n').map(s => s.trim()).filter(Boolean)
  if (!remotes.includes(remote)) throw new Error(`未找到 git remote: ${remote}`)
  if (opts.verbose) console.error(`→ git fetch ${remote}`)
  gitOut(repo, ['fetch', '--prune', remote])
  const targetRef = `${remote}/${branch}`
  try { gitOut(repo, ['rev-parse', '--verify', '--quiet', targetRef]) }
  catch { throw new Error(`远程 ${remote} 上未找到分支 ${branch}`) }
  const target = gitOut(repo, ['rev-parse', targetRef])
  if (opts.check) {
    const [ahead, behind] = gitOut(repo, ['rev-list', '--left-right', '--count', `HEAD...${targetRef}`]).split(/\s+/).map(Number)
    const out = { repo, branch, remote, current: before, remoteHead: target, upToDate: !behind, ahead: ahead || 0, behind: behind || 0 }
    if (opts.json) return jsonPrint(out)
    console.log(`repo: ${repo}\nbranch: ${branch}\nlocal: ${before.slice(0, 7)}  remote: ${target.slice(0, 7)}`)
    console.log(behind ? `可更新：落后 ${behind} 个提交` : `已是最新${ahead ? `（本地领先 ${ahead} 个提交）` : ''}`)
    return
  }
  if (target !== before) {
    if (opts.verbose) console.error(`→ git pull --ff-only ${remote} ${branch}`)
    gitOut(repo, ['pull', '--ff-only', remote, branch])
  }
  const after = gitOut(repo, ['rev-parse', 'HEAD'])
  const updated = after !== before
  const commits = updated ? gitOut(repo, ['log', '--oneline', `${before}..${after}`]).split('\n').filter(Boolean) : []
  const out = { repo, branch, remote, before, after, updated, commits }
  if (opts.json) return jsonPrint(out)
  if (updated) console.log(`已更新 ${branch}: ${before.slice(0, 7)} -> ${after.slice(0, 11)} (${commits.length} 个提交)`)
  else console.log(`已是最新 (${branch} ${after.slice(0, 7)})`)
}

async function cmdDoctor(opts, cfg) {
  const out = { config: CONFIG_PATH, providers: {} }
  const app = cfgProvider(cfg, 'deepseek-app')
  const api = cfgProvider(cfg, 'deepseek-api')
  const db = cfgProvider(cfg, 'doubao')
  out.providers['doubao'] = { login: !!db.cookie, voice: db.voice || DOUBAO_DEFAULT_VOICE, baseUrl: db.baseUrl }
  out.providers['deepseek-app'] = { token: !!app.token, voice: app.voice || null, baseUrl: app.baseUrl }
  out.providers['deepseek-api'] = { key: !!api.key, voice: api.voice || null, baseUrl: api.baseUrl }
  try {
    const r = await makeClient(cfg, 'doubao', opts).synth('你好', { speaker: db.voice || DOUBAO_DEFAULT_VOICE, timeout: 20000 })
    out.providers['doubao'].live = `ok (${r.raw.length} bytes pcm)`
  } catch (e) { out.providers['doubao'].live = `error: ${e.message}` }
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
    const args = opts._.slice(1)
    if (args[0] && ALIASES[args[0].toLowerCase()] && !opts.provider) opts.provider = args.shift()
    opts.keyword = args.join(' ')
    return cmdVoices(opts, cfg)
  }
  if (cmd === 'voice') return cmdVoice(opts, cfg)
  if (cmd === 'mix') return cmdMix(opts, cfg)
  if (cmd === 'demo') {
    if (sub && ALIASES[sub.toLowerCase()] && !opts.provider) opts.provider = sub
    return cmdDemo(opts, cfg)
  }
  if (cmd === 'say') return cmdSay(opts, cfg)
  if (cmd === 'read' || cmd === 'last') return cmdRead(opts, cfg)
  if (cmd === 'login') return cmdLogin(opts, cfg)
  if (cmd === 'config') return cmdConfig(opts, cfg)
  if (cmd === 'doctor') return cmdDoctor(opts, cfg)
  if (cmd === 'update') return cmdUpdate(opts)
  if (cmd === 'version' || cmd === '--version') return console.log('aitts 0.1.0')
  throw new Error(`Unknown command: ${cmd}\nRun: aitts --help`)
}
