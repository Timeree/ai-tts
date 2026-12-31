import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { replaceFile } from './util.mjs'

const INSTALL_ROOT = fileURLToPath(new URL('../', import.meta.url))

function runner(cwd, timeout) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key]
  return (cmd, ...args) => {
    try {
      return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, env }).trim()
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error(`更新需要安装 ${cmd}`)
      if (e.code === 'ETIMEDOUT') throw new Error(`${cmd} ${args[0]} 超时（${timeout} ms）`)
      const reason = String(e.stderr || e.message).trim().replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[已隐藏]@')
      throw new Error(`${cmd} ${args[0]} 失败: ${reason}`)
    }
  }
}

export function updateRepo({ repo = INSTALL_ROOT, remote, check = false, timeout = 120000, verbose = false } = {}) {
  repo = path.resolve(repo)
  if (!fs.existsSync(path.join(repo, '.git'))) throw new Error('当前安装不是 Git 源码检出，无法更新')
  const run = runner(repo, timeout)
  const git = (...args) => run('git', ...args)

  const branch = git('branch', '--show-current')
  if (!branch) throw new Error('当前处于 detached HEAD，无法自动更新')
  const before = git('rev-parse', '--verify', 'HEAD')
  const assertClean = () => {
    if (git('status', '--porcelain=v1', '--ignore-submodules=none')) {
      throw new Error('工作区有未提交修改，请先提交或用 git stash 暂存后再更新')
    }
  }
  if (!check) assertClean()

  const [upstream, upstreamRef] = git('for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`).split('\0')
  remote ||= upstream || 'origin'
  if (!git('remote').split('\n').includes(remote)) throw new Error(`未找到 Git 远程仓库: ${remote}`)
  const branchRef = (upstream === remote && upstreamRef) || `refs/heads/${branch}`
  const remoteBranch = branchRef.replace(/^refs\/heads\//, '')

  if (verbose) console.error(`→ git fetch ${remote} ${remoteBranch}`)
  git('fetch', '--no-tags', '--no-recurse-submodules', '--', remote, branchRef)
  const remoteHead = git('rev-parse', '--verify', 'FETCH_HEAD^{commit}')
  const [ahead, behind] = git('rev-list', '--left-right', '--count', `${before}...${remoteHead}`).split(/\s+/).map(Number)
  const state = ahead ? (behind ? 'diverged' : 'ahead') : (behind ? 'behind' : 'current')
  const info = { repo, remote, branch, remoteBranch, remoteHead, ahead, behind, state }
  if (check) return { ...info, current: before, upToDate: behind === 0 }
  if (state === 'diverged') throw new Error(`本地与 ${remote}/${remoteBranch} 已分叉，请手动处理；未修改工作区`)
  if (state !== 'behind') return { ...info, before, after: before, updated: false, commits: [] }

  if (git('branch', '--show-current') !== branch || git('rev-parse', 'HEAD') !== before) throw new Error('更新期间本地分支已变化，请重试')
  assertClean()
  if (verbose) console.error(`→ git merge --ff-only ${remoteHead.slice(0, 7)}`)
  git('merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--', remoteHead)
  const after = git('rev-parse', 'HEAD')
  return { ...info, before, after, updated: after !== before, commits: git('log', '--oneline', `${before}..${after}`).split('\n').filter(Boolean) }
}

function npmPrefix(repo) {
  const modules = path.dirname(repo)
  if (path.basename(modules) !== 'node_modules') return null
  const parent = path.dirname(modules)
  if (process.platform === 'win32') return parent
  return path.basename(parent) === 'lib' ? path.dirname(parent) : null
}

async function npmTarget(source, run, timeout) {
  const url = new URL(source.slice(4))
  const github = url.origin === 'https://github.com' && url.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)\.git$/)
  if (github) {
    const [, owner, name] = github
    const archive = `https://codeload.github.com/${owner}/${name}`
    const res = await fetch(`${archive}/legacy.tar.gz/HEAD`, {
      method: 'HEAD', signal: AbortSignal.timeout(timeout),
    })
    if (!res.ok) throw new Error(`GitHub 更新检查失败：HTTP ${res.status}`)
    const sha = res.headers.get('content-disposition')?.match(/-([0-9a-f]{7,40})\.tar\.gz\b/)?.[1]
    return { sha, spec: `${archive}/tar.gz/${sha}` }
  }
  const sha = run('git', 'ls-remote', '--exit-code', '--', source.slice(4), 'HEAD').split(/\s+/)[0]
  return { sha, spec: `${source}#${sha}` }
}

export async function updateInstallation(options = {}) {
  const { remote, check = false, timeout = 120000, verbose = false } = options
  const repo = path.resolve(options.repo ?? INSTALL_ROOT)
  if (fs.existsSync(path.join(repo, '.git'))) return { kind: 'git', ...updateRepo({ ...options, repo }) }

  const prefix = npmPrefix(repo)
  if (!prefix) throw new Error('未找到全局 npm 安装，请从原安装位置重新安装 aitts')
  if (remote) throw new Error('全局 npm 安装使用 package.json 中的仓库，不接受远程名称')
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'))
  const source = pkg.repository?.url
  if (typeof source !== 'string' || !/^git\+(?:https|file):\/\//.test(source)) throw new Error('package.json 中没有可用的 Git 仓库地址')

  const run = runner(prefix, timeout)
  const record = path.join(repo, '.aitts-revision')
  const sha = /^[0-9a-f]{7,40}$/
  const current = [pkg.gitHead, fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim() : null].find(v => sha.test(v)) ?? null
  const { sha: remoteHead, spec } = await npmTarget(source, run, timeout)
  if (!sha.test(remoteHead)) throw new Error('无法识别远程仓库的 HEAD')
  const upToDate = current === null ? null : current.startsWith(remoteHead) || remoteHead.startsWith(current)
  const info = { kind: 'npm', repo, prefix, current, remoteHead, upToDate }
  if (check || info.upToDate) return { ...info, updated: false }

  if (verbose) console.error(`→ npm install -g (${prefix}) ${remoteHead.slice(0, 7)}`)
  const args = ['install', '--global', '--prefix', prefix, '--prefer-online', '--no-audit', '--no-fund', spec]
  if (process.platform === 'win32') {
    const npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    run(process.execPath, npm, ...args)
  } else run('npm', ...args)
  replaceFile(record, temp => fs.writeFileSync(temp, `${remoteHead}\n`))
  return { ...info, updated: true, after: remoteHead }
}
