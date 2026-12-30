import { VOICES } from './doubao-voices.mjs'

function resolveVoice(input) {
  const id = String(input.styleId ?? input.id ?? '').trim()
  if (!id) throw new Error('混音音色不能为空')
  const key = id.toLowerCase()
  const matches = VOICES.filter(v => v.name.toLowerCase() === key || v.name.toLowerCase().split(' / ').includes(key))
  const known = VOICES.find(v => v.id === id) || (matches.length === 1 ? matches[0] : null)
  if (!known && (matches.length > 1 || !/^[\w.-]+$/.test(id))) {
    throw new Error(`无法唯一识别音色「${id}」，请使用 aitts voices doubao 查询 style_id`)
  }
  return { voice_id: String(input.voiceId ?? known?.voiceId ?? ''), style_id: known?.id ?? id }
}

function percentages(weights) {
  const max = Math.max(...weights)
  const scaled = weights.map(w => w / max)
  const sum = scaled.reduce((a, b) => a + b, 0)
  const exact = scaled.map(w => w * 100 / sum)
  const shares = exact.map(Math.floor)
  const left = 100 - shares.reduce((a, b) => a + b, 0)
  // 豆包只接受整数百分比；把余量按小数部分从大到小分配。
  const ranked = exact.map((value, i) => ({ i, remainder: value - shares[i] }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i)
  for (const { i } of ranked.slice(0, left)) shares[i]++
  if (shares.some(p => p === 0)) throw new Error('混音权重差距过大，取整后每个音色至少占 1%')
  return shares
}

export function buildMixRequest({ voices, pitch = 0, speechRate = 1, language = 'zh' }) {
  if (!Array.isArray(voices) || voices.length < 2 || voices.length > 3) throw new Error('豆包混音需要 2 到 3 个音色')
  const items = voices.map(v => resolveVoice(v ?? {}))
  if (new Set(items.map(v => v.style_id)).size !== items.length) throw new Error('混音音色不能重复')

  const equal = voices.every(v => v.percentage === undefined)
  const weights = equal ? voices.map(() => 1) : voices.map(({ id, styleId, percentage }) => {
    const valid = typeof percentage === 'number' || (typeof percentage === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(percentage.trim()))
    const weight = valid ? Number(percentage) : NaN
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`音色「${styleId ?? id}」权重必须为正数；也可以全部省略以均分`)
    return weight
  })
  const shares = percentages(weights)

  const pitchF64 = Number(pitch)
  const rateF64 = Number(speechRate)
  if (!Number.isFinite(pitchF64) || pitchF64 < -3 || pitchF64 > 3) throw new Error('混音音调必须在 -3 到 3 之间')
  if (!Number.isFinite(rateF64) || rateF64 < 0.7 || rateF64 > 2) throw new Error('混音语速必须在 0.7 到 2 之间')
  return {
    voice_list: items.map((item, i) => ({ ...item, percentage: shares[i] })),
    pitch_f64: pitchF64,
    speech_rate_f64: rateF64,
    bot_language: language || 'zh',
  }
}
