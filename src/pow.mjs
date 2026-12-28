import crypto from 'node:crypto'

export function solvePow(challenge) {
  const { algorithm = 'DeepSeekHashV1', challenge: target, salt, difficulty, signature } = challenge
  if (algorithm !== 'DeepSeekHashV1') throw new Error(`Unsupported PoW algorithm: ${algorithm}`)
  const prefix = `${salt}_${signature}_`
  const max = Number(difficulty || 0)
  if (!Number.isSafeInteger(max) || max <= 0) throw new Error('Invalid PoW difficulty')
  for (let i = 0; i < max; i++) {
    if (crypto.createHash('sha3-256').update(prefix + i).digest('hex') === target) return i
  }
  throw new Error('No PoW solution found')
}
