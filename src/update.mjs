import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function updateRepo({ repo = fileURLToPath(new URL('../', import.meta.url)), remote, check = false, timeout = 120000, verbose = false } = {}) {
  repo = path.resolve(repo)
  if (!fs.existsSync(path.join(repo, '.git'))) throw new Error('当前安装不是 Git 源码检出，无法更新')
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key]
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, env }).trim()
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('更新需要安装 Git')
      if (e.code === 'ETIMEDOUT') throw new Error(`git ${args[0]} 超时（${timeout} ms）`)
      const reason = String(e.stderr || e.message).trim().replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[已隐藏]@')
      throw new Error(`git ${args[0]} 失败: ${reason}`)
    }
  }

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
