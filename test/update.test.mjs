import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { updateRepo } from '../src/update.mjs'

test('更新跟踪上游，只快进，不覆盖本地内容', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitts-update-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const remote = path.join(dir, 'remote')
  const repo = path.join(dir, 'local')
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=AITTS', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  const commit = (cwd, file, text) => {
    fs.writeFileSync(path.join(cwd, file), text)
    git(cwd, 'add', '-f', '--', file)
    git(cwd, 'commit', '-m', `write ${file}`)
    return git(cwd, 'rev-parse', 'HEAD')
  }
  git(dir, 'init', '-b', 'release', remote)
  const initial = commit(remote, 'code.txt', 'base')
  git(dir, 'clone', '--origin', 'upstream', remote, repo)
  git(repo, 'branch', '-m', 'local-release')
  const target = commit(remote, 'code.txt', 'remote v2')

  const result = updateRepo({ repo, check: true })
  assert.deepEqual([result.remote, result.remoteBranch, result.state, result.behind], ['upstream', 'release', 'behind', 1])
  assert.equal(git(repo, 'rev-parse', 'HEAD'), initial)
  assert.equal(fs.readFileSync(path.join(repo, 'code.txt'), 'utf8'), 'base')
  fs.writeFileSync(path.join(repo, 'code.txt'), 'work in progress')
  assert.throws(() => updateRepo({ repo }), /未提交修改/)
  assert.equal(fs.readFileSync(path.join(repo, 'code.txt'), 'utf8'), 'work in progress')
  fs.writeFileSync(path.join(repo, 'code.txt'), 'base')
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'keep this file')
  assert.throws(() => updateRepo({ repo }), /未提交修改/)
  assert.equal(fs.readFileSync(path.join(repo, 'untracked.txt'), 'utf8'), 'keep this file')
  fs.unlinkSync(path.join(repo, 'untracked.txt'))

  const updated = updateRepo({ repo })
  assert.deepEqual([updated.before, updated.after, updated.updated, updated.commits.length], [initial, target, true, 1])
  assert.equal(fs.readFileSync(path.join(repo, 'code.txt'), 'utf8'), 'remote v2')
  assert.equal(updateRepo({ repo }).state, 'current')

  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '\nlocal.txt\n')
  fs.writeFileSync(path.join(repo, 'local.txt'), 'keep my data')
  commit(remote, 'local.txt', 'remote data')
  assert.throws(() => updateRepo({ repo }), /git merge/)
  assert.equal(fs.readFileSync(path.join(repo, 'local.txt'), 'utf8'), 'keep my data')
  assert.equal(git(repo, 'rev-parse', 'HEAD'), target)

  const localCommit = commit(repo, 'local.txt', 'local commit')
  const diverged = updateRepo({ repo, check: true })
  assert.deepEqual([diverged.state, diverged.ahead, diverged.behind], ['diverged', 1, 1])
  assert.throws(() => updateRepo({ repo }), /已分叉/)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), localCommit)
  const installed = path.join(repo, 'installed')
  fs.mkdirSync(installed)
  assert.throws(() => updateRepo({ repo: installed }), /不是 Git 源码检出/)
})
