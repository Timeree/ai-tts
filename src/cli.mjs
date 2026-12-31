import fs from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { CONFIG_PATH, readConfig, writeConfig, getPath, setPath, unsetPath, displayConfig } from './config.mjs'
import { parseArgs, readTextInput, jsonPrint, numberOption } from './util.mjs'
import { planAudio, streamPcm, writeAudio } from './audio-output.mjs'
import { updateInstallation } from './update.mjs'
import { DeepSeekAppClient, VOICES as APP_VOICES } from './providers/deepseek-app.mjs'
import { DoubaoClient, VOICES as DOUBAO_VOICES, DEFAULT_VOICE as DOUBAO_DEFAULT_VOICE } from './providers/doubao.mjs'

const HELP = `aitts - AI app audio/TTS extraction CLI

Usage:
  aitts voices [provider] [keyword]           List voices (optional keyword filter)
  aitts voice <voice-id> [provider]           Switch/save default voice
  aitts mix <voice[:weight]> ... [options]    Blend 2–3 Doubao voices (login required)
  aitts demo [provider] [voice] [options]     Get a voice sample
  aitts say [options] [text|-]                合成并输出音频
  aitts read [options] -s <session> [-m id]   Read an existing chat message (deepseek-app)
  aitts last -s <session> [options]           Read last message of a session
  aitts login <provider> [token|-]            Save token or cookie (stdin if omitted)
  aitts config <path|list|get|set|unset> ...  Manage config
  aitts doctor [--offline]                   Check config and connectivity
  aitts update [remote] [--check]             更新 Git 源码或 npm 全局安装
  aitts providers                             List providers

Options:
  -p, --provider <name>      doubao (db) | deepseek-app (ds)
  -v, --voice <voice-id>     直接指定本次音色（style_id 或名称）
      --choose-voice         交互搜索并选择本次音色
  -o, --out <path>           保存文件，或用 - 输出到 stdout（管道默认）
  -f, --file <path>          Read text from file
  -s, --session <id>         Chat session id (deepseek-app)
  -m, --message <id>         Message id (deepseek-app)
      --format <fmt>         wav | pcm | opus | mp3 | ogg | m4a | flac | aac
      --rate <n>             Speech rate (doubao: 0.7-2.0, default 1)
      --pitch <n>            Pitch (doubao: -3..3, default 0)
      --language <code>      Language (default: zh)
      --split <n>            Auto-split long text into chunks of n chars (doubao, default 400)
      --cookie <str>         Doubao login cookie (for mix/online voices)
      --name <str>           Mix name (saved locally)
      --preview              Preview mix before saving (doubao mix)
      --offline              Do not contact providers (voices, doctor)
      --model <type>         Chat model type for temporary session (default: default)
      --play                 Play result with ffplay/mpv
      --json                 Machine-readable output
      --verbose              Print request debug info
      --timeout <ms>         Request timeout (default 120000)
      --show-secrets         Reveal credentials with config get/list
  -h, --help
  -V, --version

Env:
  DOUBAO_COOKIE / AITTS_DOUBAO_COOKIE / AITTS_DS_TOKEN / DEEPSEEK_USER_TOKEN / AITTS_PROVIDER / AITTS_VOICE
`

const ALIASES = { ds: 'deepseek-app', 'deepseek-app': 'deepseek-app', deepseek: 'deepseek-app', db: 'doubao', doubao: 'doubao', 'doubao-app': 'doubao' }

function providerAlias(v) {
  const key = String(v ?? '').toLowerCase()
  return Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined
}

function providerName(v) {
  const p = providerAlias(v)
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
  const d = cfg.deepseekApp || {}
  return {
    token: d.token || process.env.AITTS_DS_TOKEN || process.env.DEEPSEEK_USER_TOKEN,
    voice: d.voice || process.env.AITTS_VOICE,
    baseUrl: d.baseUrl || 'https://chat.deepseek.com',
  }
}

function makeClient(cfg, provider, opts) {
  const c = cfgProvider(cfg, provider)
  const timeout = opts.timeout ?? 120000
  if (provider === 'doubao') return new DoubaoClient({ cookie: opts.cookie || c.cookie, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
  if (provider === 'deepseek-app') return new DeepSeekAppClient({ token: c.token, baseUrl: opts['base-url'] || c.baseUrl, timeout, verbose: !!opts.verbose })
  throw new Error(`Unknown provider: ${provider}`)
}

function resolveProvider(opts, cfg) {
  return providerName(opts.provider || process.env.AITTS_PROVIDER || cfg.provider || 'deepseek-app')
}

function resolveVoice(opts, cfg, provider) {
  const def = provider === 'doubao' ? DOUBAO_DEFAULT_VOICE : 'mira'
  return voiceId(provider, opts.voice || process.env.AITTS_VOICE || cfgProvider(cfg, provider).voice || def)
}

function voiceId(provider, voice) {
  const id = String(voice).trim()
  const key = id.toLowerCase()
  const catalog = provider === 'doubao' ? DOUBAO_VOICES : APP_VOICES
  const exact = catalog.find(v => v.id.toLowerCase() === key)
  if (exact) return exact.id
  const matches = catalog.filter(v => v.name.toLowerCase() === key || v.name.toLowerCase().split(' / ').includes(key))
  if (matches.length === 1) return matches[0].id
  if (matches.length || !/^[\w.-]+$/.test(id)) throw new Error(`无法唯一识别音色「${id}」，请用 aitts voices 查询 ID`)
  return id
}

function audioOutputOptions(opts) {
  if (opts.out !== undefined || opts.json || opts.play || process.stdout.isTTY) return opts
  return { ...opts, out: '-' }
}

async function selectVoice(provider, opts, fallback) {
  const interactive = process.stdin.isTTY && process.stderr.isTTY
  if (opts.voice && opts['choose-voice']) throw new Error('--voice 和 --choose-voice 不能同时使用')
  if (!opts['choose-voice'] && !(interactive && !opts.voice && !opts.json)) return fallback
  if (!interactive) throw new Error('交互式选音色需要终端；请指定 --voice <名称或 style_id>')

  const catalog = provider === 'doubao' ? DOUBAO_VOICES : APP_VOICES
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true })
  try {
    while (true) {
      const query = (await rl.question(`搜索音色名称或 style_id（回车使用 ${fallback}）：`)).trim().toLowerCase()
      if (!query) return fallback
      const matches = catalog.filter(v => `${v.id} ${v.name} ${v.desc || v.description || ''}`.toLowerCase().includes(query))
      if (!matches.length) { process.stderr.write('没有匹配音色，请重试。\n'); continue }
      const shown = matches.slice(0, 20)
      process.stderr.write(shown.map((v, i) => `${i + 1}. ${v.name}  ${v.id}`).join('\n') + '\n')
      if (matches.length > shown.length) process.stderr.write(`共 ${matches.length} 个匹配，仅显示前 ${shown.length} 个。\n`)
      const answer = (await rl.question('输入序号/style_id，或回车重新搜索：')).trim()
      if (!answer) continue
      if (/^[1-9]\d*$/.test(answer) && Number(answer) <= shown.length) return shown[Number(answer) - 1].id
      const exact = matches.find(v => v.id.toLowerCase() === answer.toLowerCase())
      if (exact) return exact.id
      process.stderr.write('未找到该编号或 style_id。\n')
    }
  } finally {
    rl.close()
  }
}

function doubaoSynthOptions(opts, cfg, speaker) {
  const c = cfgProvider(cfg, 'doubao')
  const saved = cfg.doubao?.mix
  const mix = saved?.styleId === speaker ? saved : null
  return {
    speaker,
    speechRate: numberOption(opts.rate ?? mix?.rate ?? c.rate ?? 1, '--rate', 0.7, 2),
    pitch: numberOption(opts.pitch ?? mix?.pitch ?? c.pitch ?? 0, '--pitch', -3, 3),
    language: opts.language || mix?.language || c.language,
    format: 'pcm',
    timeout: opts.timeout,
    maxChars: opts.split ?? 400,
    voiceExtra: mix?.extra,
  }
}

function outputAudio(bytes, plan, opts, info) {
  const audio = writeAudio(bytes, plan)
  if (opts.json) jsonPrint({ ...info, ...audio })
  else if (audio.out && audio.out !== '-') console.log(audio.out)
  return audio.out
}

async function downloadAudio(url, timeout) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('未返回可用的试听链接')
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) })
  if (!res.ok) throw new Error(`试听下载失败：HTTP ${res.status}`)
  if (/json|text\//i.test(res.headers.get('content-type') || '')) throw new Error('试听接口未返回音频')
  return Buffer.from(await res.arrayBuffer())
}

function cmdProviders() {
  console.log('doubao         Doubao App/web TTS (no login needed, voice mixing: db)')
  console.log('deepseek-app   DeepSeek App (web/APK protocol, free account voices: mira/echo/stella/tide)')
}

async function cmdVoices(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  let data
  if (provider === 'doubao') {
    const c = cfgProvider(cfg, provider)
    if (!opts.offline && (opts.cookie || c.cookie)) {
      try { data = await makeClient(cfg, provider, opts).voices({ language: opts.language }) }
      catch (e) {
        if (opts.verbose) console.error(`online voices failed: ${e.message}`)
      }
    }
    if (!data) data = { voices: DOUBAO_VOICES, defaultVoiceId: DOUBAO_DEFAULT_VOICE, currentVoiceId: c.voice || null, offline: true }
    if (opts.language && opts.language !== 'all') data.voices = data.voices.filter(v => v.languages.includes(opts.language))
  } else {
    const c = cfgProvider(cfg, provider)
    if (c.token && !opts.offline) {
      try { data = await makeClient(cfg, provider, opts).voices() }
      catch (e) { if (opts.verbose) console.error(`online voices failed: ${e.message}`) }
    }
    if (!data) data = { voices: APP_VOICES.map(v => ({ ...v })), defaultVoiceId: 'mira', currentVoiceId: null, offline: true }
  }
  const kw = String(opts.keyword || '').trim().toLowerCase()
  const voices = kw
    ? data.voices.filter(v => [v.id, v.voiceId, v.name, v.gender, v.description, v.desc, Array.isArray(v.languages) ? v.languages.join(' ') : v.languages].filter(Boolean).join(' ').toLowerCase().includes(kw))
    : data.voices
  if (opts.json) return jsonPrint({ ...data, voices, keyword: kw || undefined })
  const cur = data.currentVoiceId || cfgProvider(cfg, provider).voice
  if (data.offline) console.log('# offline catalog')
  console.log('ID\tNAME\tGENDER\tDESC\tLANGS')
  for (const v of voices) {
    console.log(`${v.id}${v.id === cur ? '*' : ''}\t${v.name}\t${v.gender || ''}\t${v.description || v.desc || ''}\t${Array.isArray(v.languages) ? v.languages.join(',') : v.languages || ''}`)
  }
  console.log(kw ? `filtered: ${voices.length}/${data.voices.length} (${kw})` : `total: ${voices.length}`)
  if (data.currentVoiceId) console.log(`current: ${data.currentVoiceId}  default: ${data.defaultVoiceId}`)
}

async function cmdVoice(opts, cfg) {
  if (!opts._[1]) throw new Error('Usage: aitts voice <voice-id> [provider]')
  const p = opts._[2] && !opts.provider ? providerName(opts._[2]) : resolveProvider(opts, cfg)
  const id = voiceId(p, opts._[1])
  if (p === 'doubao') {
    setPath(cfg, 'doubao.voice', id)
  } else if (p === 'deepseek-app') {
    await makeClient(cfg, p, opts).setVoice(id)
    setPath(cfg, 'deepseekApp.voice', id)
  }
  writeConfig(cfg)
  console.log(`voice set: ${p} -> ${id}`)
}

function parseMixArgs(args) {
  return args.map(arg => {
    const sep = arg.search(/[:=]/)
    return sep < 0 ? { id: arg } : { id: arg.slice(0, sep), percentage: arg.slice(sep + 1) }
  })
}

async function cmdMix(opts, cfg) {
  const args = opts._.slice(1)
  if (providerAlias(args[0]) && !opts.provider) opts.provider = args.shift()
  const provider = providerName(opts.provider || 'doubao')
  if (provider !== 'doubao') throw new Error('mix only applies to doubao')
  if (!args.length) throw new Error('用法：aitts mix 音色1:权重 音色2:权重 [音色3:权重] [--preview -o preview.mp3]')
  const c = cfgProvider(cfg, provider)
  const client = makeClient(cfg, provider, opts)
  const options = {
    voices: parseMixArgs(args),
    pitch: Number(opts.pitch ?? c.pitch ?? 0),
    speechRate: Number(opts.rate ?? c.rate ?? 1),
    language: opts.language || c.language,
  }
  if (opts.preview) {
    const plan = planAudio(audioOutputOptions(opts), { source: 'mp3', stem: `aitts-mix-preview-${Date.now()}` })
    const data = await client.previewMix(options)
    const url = data?.audio_url || data?.audioUrl || data?.preview?.preview_audio || data?.preview_audio || data?.url
    const audio = await downloadAudio(url, client.timeout)
    return outputAudio(audio, plan, opts, { preview: plan.out })
  }
  if (opts.out || opts.format || opts.play) throw new Error('混音试听和输出请加 --preview')
  const res = await client.createMix(options)
  setPath(cfg, 'doubao.voice', res.styleId)
  setPath(cfg, 'doubao.mix', {
    name: opts.name || null,
    styleId: res.styleId,
    voices: res.voiceList.map(v => ({ id: v.style_id, percentage: v.percentage })),
    rate: options.speechRate,
    pitch: options.pitch,
    language: options.language,
    extra: res.voice.extra ?? null,
    createdAt: new Date().toISOString(),
  })
  writeConfig(cfg)
  if (opts.json) return jsonPrint({ styleId: res.styleId, voices: res.voiceList, saved: 'doubao.voice' })
  console.log(res.styleId)
}

async function cmdDemo(opts, cfg, voiceArg) {
  const provider = resolveProvider(opts, cfg)
  const id = voiceArg && !opts.voice ? voiceId(provider, voiceArg) : resolveVoice(opts, cfg, provider)
  if (provider === 'doubao') {
    const plan = planAudio(audioOutputOptions(opts), { voice: id })
    const client = makeClient(cfg, provider, opts)
    const res = await client.synth('你好，这是豆包音色试听。', doubaoSynthOptions(opts, cfg, id))
    return outputAudio(res.raw, plan, opts, { provider, voice: id, meta: res.meta })
  }
  const plan = planAudio(audioOutputOptions(opts), { source: 'mp3', stem: `aitts-demo-${id.replace(/[^a-z0-9_.-]+/gi, '_')}` })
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
  return outputAudio(await downloadAudio(url, opts.timeout ?? 120000), plan, opts, { provider, voice: id })
}

async function cmdSay(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  const text = readTextInput(opts, opts._.slice(1))
  if (!text || !text.trim()) throw new Error('No text provided (pass text, -f file, or pipe stdin)')
  const voice = await selectVoice(provider, opts, resolveVoice(opts, cfg, provider))
  const plan = planAudio(audioOutputOptions(opts), { voice })
  const client = makeClient(cfg, provider, opts)
  let result
  if (provider === 'doubao') {
    const onPcm = streamPcm(plan)
    result = await client.synth(text, { ...doubaoSynthOptions(opts, cfg, voice), onPcm })
    if (onPcm) return
  } else {
    result = await client.say(text, { voice, modelType: opts.model || 'default', format: 'pcm', timeout: opts.timeout })
  }
  return outputAudio(result.raw, plan, opts, { provider, voice, meta: result.meta })
}

async function cmdRead(opts, cfg) {
  const provider = resolveProvider(opts, cfg)
  if (provider !== 'deepseek-app') throw new Error('read/last only applies to deepseek-app')
  if (!opts.session) throw new Error('Missing --session <chat_session_id>')
  const client = makeClient(cfg, provider, opts)
  const voice = resolveVoice(opts, cfg, provider)
  const plan = planAudio(audioOutputOptions(opts), { voice })
  if (opts.voice || cfgProvider(cfg, provider).voice) await client.setVoice(voice)
  let messageId = opts.message
  if (!messageId) {
    const m = await client.lastMessage(opts.session)
    messageId = m.message_id
    if (opts.verbose) console.error(`picked message ${messageId}`)
  }
  const result = await client.synthesize({ sessionId: opts.session, messageId, format: 'pcm', timeout: opts.timeout })
  return outputAudio(result.raw, plan, opts, { provider, voice, meta: { ...result.meta, sessionId: opts.session, messageId } })
}

async function cmdLogin(opts, cfg) {
  const provider = providerName(opts._[1] || opts.provider || 'deepseek-app')
  let token = opts.token || opts._[2]
  if (!token || token === '-') token = fs.readFileSync(0, 'utf8')
  token = token.trim()
  if (!token) throw new Error('Missing token or cookie (pass as argument or stdin)')
  if (provider === 'doubao') {
    setPath(cfg, 'doubao.cookie', token)
    writeConfig(cfg)
    try {
      const c = new DoubaoClient({ cookie: token, baseUrl: opts['base-url'] || cfg.doubao?.baseUrl, verbose: !!opts.verbose })
      const r = await c.voices()
      console.log(`logged in: doubao cookie saved, voices=${r.voices.length}`)
    } catch (e) { console.error(`cookie saved, verification failed: ${e.message}`) }
  } else {
    token = token.replace(/^Bearer\s+/i, '')
    setPath(cfg, 'deepseekApp.token', token)
    writeConfig(cfg)
    try {
      const c = new DeepSeekAppClient({ token, baseUrl: opts['base-url'] || cfg.deepseekApp.baseUrl, verbose: !!opts.verbose })
      const r = await c.voices()
      console.log(`logged in: deepseek-app token saved, voices=${r.voices.length}`)
    } catch (e) { console.error(`token saved, verification failed: ${e.message}`) }
  }
}

function cmdConfig(opts, cfg) {
  const sub = opts._[1] || 'list'
  const display = (value, key) => displayConfig(value, key, opts['show-secrets'])
  if (sub === 'list' || sub === 'show') return jsonPrint(display(cfg))
  if (sub === 'get') {
    const key = opts._[2]
    const v = display(getPath(cfg, key), key)
    return console.log(v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v))
  }
  if (sub === 'set') {
    const k = opts._[2], v = opts._[3]
    if (!k || v === undefined) throw new Error('Usage: aitts config set <key> <value>')
    let val = v
    if (v === 'true') val = true; else if (v === 'false') val = false; else if (/^\d+$/.test(v)) val = Number(v)
    setPath(cfg, k, val); writeConfig(cfg)
    return console.log(`${k}=${displayConfig(val, k)}`)
  }
  if (sub === 'unset') {
    const k = opts._[2]
    if (!k) throw new Error('Usage: aitts config unset <key>')
    unsetPath(cfg, k); writeConfig(cfg)
    return console.log(`unset ${k}`)
  }
  throw new Error('Usage: aitts config <path|list|get|set|unset> ...')
}

async function cmdUpdate(opts) {
  if (opts._.length > 2) throw new Error('用法：aitts update [remote] [--check]')
  const out = await updateInstallation({ remote: opts._[1], check: opts.check, timeout: opts.timeout, verbose: opts.verbose })
  if (opts.json) return jsonPrint(out)
  if (out.kind === 'npm') {
    const head = out.remoteHead.slice(0, 7)
    if (out.updated) return console.log(`已更新全局安装至 ${head}`)
    if (out.upToDate) return console.log(`已是最新：${head}`)
    if (out.current) return console.log(`可更新至 ${head}（当前 ${out.current.slice(0, 7)}）`)
    return console.log(`远程版本：${head}；当前安装无提交记录，运行 aitts update 同步`)
  }
  const branch = `${out.remote}/${out.remoteBranch}`
  if (out.updated) console.log(`已更新至 ${branch} ${out.after.slice(0, 7)}（${out.commits.length} 个提交）`)
  else if (out.state === 'diverged') console.log(`已分叉：本地领先 ${out.ahead} 个提交，落后 ${out.behind} 个提交`)
  else if (out.behind) console.log(`可更新：落后 ${branch} ${out.behind} 个提交`)
  else if (out.ahead) console.log(`无需更新：本地领先 ${branch} ${out.ahead} 个提交`)
  else console.log(`已是最新：${branch} ${out.remoteHead.slice(0, 7)}`)
}

function publicOrigin(value) {
  try { return new URL(value).origin } catch { return 'invalid URL' }
}

async function cmdDoctor(opts, cfg) {
  const out = { config: CONFIG_PATH, providers: {} }
  const app = cfgProvider(cfg, 'deepseek-app')
  const db = cfgProvider(cfg, 'doubao')
  out.providers['doubao'] = { login: !!db.cookie, voice: db.voice || DOUBAO_DEFAULT_VOICE, endpoint: publicOrigin(db.baseUrl) }
  out.providers['deepseek-app'] = { token: !!app.token, voice: app.voice || null, endpoint: publicOrigin(app.baseUrl) }
  if (opts.offline) out.offline = true
  else {
    const probe = async (target, key, run) => {
      try { target[key] = await run() } catch (e) { target[key] = `error: ${e.message}` }
    }
    const options = { ...opts, timeout: opts.timeout ?? 20000 }
    await Promise.all([
      probe(out.providers.doubao, 'live', async () => {
        const r = await makeClient(cfg, 'doubao', options).synth('你好', doubaoSynthOptions(options, cfg, db.voice || DOUBAO_DEFAULT_VOICE))
        return `ok (${r.raw.length} bytes pcm)`
      }),
      probe(out, 'demoCdn', async () => {
        const r = await fetch('https://cdn.deepseek.com/chat/tts/voice-demos/mira_zh.79e34098.mp3', { method: 'HEAD', signal: AbortSignal.timeout(opts.timeout ?? 10000) })
        return r.ok ? `ok (${r.status})` : `http ${r.status}`
      }),
      app.token && probe(out.providers['deepseek-app'], 'live', async () => {
        const r = await makeClient(cfg, 'deepseek-app', options).voices()
        out.providers['deepseek-app'].voices = r.voices.map(v => ({ id: v.id, name: v.name, languages: v.languages.length, demos: Object.keys(v.demos) }))
        return `ok (${r.voices.length} voices, current=${r.currentVoiceId})`
      }),
    ])
  }
  jsonPrint(out)
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  const cmd = opts._[0]
  if (opts.version || cmd === 'version') {
    const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return console.log(`aitts ${version}`)
  }
  if (opts.help || opts._.length === 0) return console.log(HELP)
  if (opts.timeout !== undefined) opts.timeout = numberOption(opts.timeout, '--timeout', 1, 2_147_483_647, true)
  if (opts.split !== undefined) opts.split = numberOption(opts.split, '--split', 1, Number.MAX_SAFE_INTEGER, true)
  if (cmd === 'providers') return cmdProviders()
  if (cmd === 'config' && opts._[1] === 'path') return console.log(CONFIG_PATH)
  if (cmd === 'update') return cmdUpdate(opts)
  const cfg = readConfig()
  if (cmd === 'voices') {
    const args = opts._.slice(1)
    if (providerAlias(args[0]) && !opts.provider) opts.provider = args.shift()
    opts.keyword = args.join(' ')
    return cmdVoices(opts, cfg)
  }
  if (cmd === 'voice') return cmdVoice(opts, cfg)
  if (cmd === 'mix') return cmdMix(opts, cfg)
  if (cmd === 'demo') {
    const args = opts._.slice(1)
    if (providerAlias(args[0]) && !opts.provider) opts.provider = args.shift()
    return cmdDemo(opts, cfg, args[0])
  }
  if (cmd === 'say') return cmdSay(opts, cfg)
  if (cmd === 'read' || cmd === 'last') return cmdRead(opts, cfg)
  if (cmd === 'login') return cmdLogin(opts, cfg)
  if (cmd === 'config') return cmdConfig(opts, cfg)
  if (cmd === 'doctor') return cmdDoctor(opts, cfg)
  throw new Error(`Unknown command: ${cmd}\nRun: aitts --help`)
}
