import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from '../src/util.mjs'
import { readConfig, writeConfig, getPath, setPath, displayConfig } from '../src/config.mjs'
import { main } from '../src/cli.mjs'

const bin = fileURLToPath(new URL('../bin/aitts', import.meta.url))

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aitts-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('参数拼写、缺失值和负数参数可区分', () => {
  assert.throws(() => parseArgs(['say', '-o', '--json']), /-o/)
  assert.throws(() => parseArgs(['say', '--formt=pcm']), /formt/)
  assert.throws(() => parseArgs(['say', '--play=false']), /play/)
  assert.deepEqual(parseArgs(['say', '--pitch', '-0.5', '-o', '-', '--', '-文字']), {
    _: ['say', '-文字'], pitch: '-0.5', out: '-',
  })
  assert.equal(parseArgs(['say', '--filter-markdown', '--no-filter-markdown'])['filter-markdown'], false)
})

test('损坏的配置不会被覆盖，版本号来自 package.json', t => {
  const config = join(workspace(t), 'config.json')
  writeFileSync(config, '{oops')
  const env = { ...process.env, AITTS_CONFIG: config }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const run = (args, input) => execFileSync(process.execPath, [bin, ...args], { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
  assert.equal(run(['--version']).trim(), `aitts ${pkg.version}`)
  assert.equal(run(['config', 'path']).trim(), config)
  assert.throws(() => run(['config', 'set', 'provider', 'doubao']), /配置文件/)
  assert.equal(readFileSync(config, 'utf8'), '{oops')
})

test('配置写入限制文件权限；只读取自身字段', t => {
  const file = join(workspace(t), 'config.json')
  writeFileSync(file, '{}', { mode: 0o644 })
  readConfig(file)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  writeConfig({ doubao: { voice: 'demo' } }, file)
  assert.deepEqual(readConfig(file), { doubao: { voice: 'demo' } })
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(getPath({}, 'toString'), undefined)
  assert.throws(() => setPath({}, 'doubao..voice', 'demo'), /配置键/)
  assert.throws(() => setPath({}, 'constructor.prototype.polluted', true), /配置键/)
  assert.deepEqual(displayConfig({ nested: { access_token: 'private', caption: 'public' } }), {
    nested: { access_token: '[已隐藏]', caption: 'public' },
  })
})

test('登录可显式读取 stdin；配置默认不显示凭证', t => {
  const env = { ...process.env, AITTS_CONFIG: join(workspace(t), 'config.json') }
  const run = (args, input) => execFileSync(process.execPath, [bin, ...args], { env, input, encoding: 'utf8' })
  run(['login', 'deepseek-api', '-'], 'fake-test-key\n')
  assert.doesNotMatch(run(['config', 'list']), /fake-test-key/)
  assert.doesNotMatch(run(['config', 'get', 'deepseekApi']), /fake-test-key/)
  assert.equal(run(['config', 'get', 'deepseekApi.key', '--show-secrets']).trim(), 'fake-test-key')
})

test('合成前验证输出，文件后缀决定音频类型，JSON 报告实际字节数', async t => {
  const dir = workspace(t)
  const pcm = Buffer.from([0, 0, 1, 0, 2, 0, 3, 0])
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(pcm, { headers: { 'Content-Type': 'audio/pcm' } }))
  const log = t.mock.method(process.stdout, 'write', () => true)
  const args = ['say', '-p', 'deepseek-api', '--key', 'test-key', '测试']
  await assert.rejects(main([...args, '-o', '-', '--json']), /stdout/)
  await assert.rejects(main([...args, '-o', 'out.wav', '--format', 'pcm']), /format.*pcm|pcm.*wav/i)
  await assert.rejects(main([...args, '--timeout', '0']), /timeout/)
  assert.equal(fetch.mock.callCount(), 0)
  const file = join(dir, 'sub', 'out.pcm')
  await main([...args, '-o', file, '--json'])
  const json = JSON.parse(log.mock.calls.at(-1).arguments[0])
  assert.deepEqual(readFileSync(file), pcm)
  assert.equal(json.format, 'pcm')
  assert.equal(json.bytes, pcm.length)
  await main([...args, '-o', '-'])
  const output = log.mock.calls.at(-1).arguments[0]
  assert.equal(output.toString('ascii', 0, 4), 'RIFF')
  assert.deepEqual(output.subarray(44), pcm)
})

test('损坏的上游音频不会覆盖已有文件', async t => {
  const dir = workspace(t)
  const file = join(dir, 'out.wav')
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, '原文件')
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'no audio' }))
  await assert.rejects(main(['say', '-p', 'deepseek-api', '--key', 'test-key', '测试', '-o', file]), /音频|audio|PCM/)
  assert.equal(readFileSync(file, 'utf8'), '原文件')
})

test('离线音色目录与自检不发网络请求', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network access') })
  const log = t.mock.method(process.stdout, 'write', () => true)
  await main(['voices', 'doubao', '撩人御姐', '--offline', '--json'])
  assert.equal(JSON.parse(log.mock.calls.at(-1).arguments[0]).voices[0].id, 'ICL_e6bae51d37fe')
  await main(['doctor', '--offline'])
  assert.equal(fetch.mock.callCount(), 0)
})
