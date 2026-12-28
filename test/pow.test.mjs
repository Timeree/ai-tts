import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { solvePow } from '../src/pow.mjs'
import { wavFromPcm, parseArgs } from '../src/util.mjs'

test('solvePow finds preimage for DeepSeekHashV1', () => {
  const salt = 'abc123'
  const signature = 'sig456'
  const answer = 137
  const target = crypto.createHash('sha3-256').update(`${salt}_${signature}_${answer}`).digest('hex')
  const got = solvePow({ algorithm: 'DeepSeekHashV1', challenge: target, salt, signature, difficulty: 1000 })
  assert.equal(got, answer)
})

test('wavFromPcm writes valid RIFF header', () => {
  const pcm = Buffer.alloc(480)
  const wav = wavFromPcm(pcm, 24000, 1, 16)
  assert.equal(wav.length, 44 + 480)
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF')
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.equal(wav.readUInt16LE(34), 16)
})

test('parseArgs handles flags and positionals', () => {
  const o = parseArgs(['say', '-v', 'echo', '--format=wav', '-o', 'x.wav', 'hello', 'world'])
  assert.equal(o.voice, 'echo')
  assert.equal(o.format, 'wav')
  assert.equal(o.out, 'x.wav')
  assert.deepEqual(o._, ['say', 'hello', 'world'])
})
