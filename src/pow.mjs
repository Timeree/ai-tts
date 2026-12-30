import crypto from 'node:crypto'

export function solvePow(challenge) {
  if (!challenge || typeof challenge !== 'object') throw new Error('Invalid PoW challenge')
  const { algorithm = 'DeepSeekHashV1', challenge: target, salt, difficulty, signature } = challenge
  if (algorithm !== 'DeepSeekHashV1') throw new Error(`Unsupported PoW algorithm: ${algorithm}`)
  if (typeof target !== 'string' || !/^[a-f\d]{64}$/i.test(target)) throw new Error('Invalid PoW target')
  if (typeof salt !== 'string' || !salt || typeof signature !== 'string' || !signature) throw new Error('Invalid PoW challenge fields')
  const prefix = `${salt}_${signature}_`
  const max = Number(difficulty || 0)
  if (!Number.isSafeInteger(max) || max <= 0 || max > 10_000_000) throw new Error('Invalid PoW difficulty')
  for (let i = 0; i < max; i++) {
    if (crypto.createHash('sha3-256').update(prefix + i).digest('hex') === target) return i
  }
  throw new Error('No PoW solution found')
}
