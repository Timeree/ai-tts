import test from 'node:test'
import assert from 'node:assert/strict'
import { splitText, VOICES } from '../src/providers/doubao.mjs'

test('splitText splits long text into bounded chunks without losing content', () => {
  const text = '长文本自动分段合成测试。'.repeat(50)
  const chunks = splitText(text, 100)
  assert.ok(chunks.length > 1)
  for (const c of chunks) assert.ok(c.length <= 100)
  assert.equal(chunks.join(''), text)
})

test('splitText hard-splits text without punctuation', () => {
  const text = '啊'.repeat(250)
  const chunks = splitText(text, 100)
  assert.deepEqual(chunks.map(c => c.length), [100, 100, 50])
  assert.equal(chunks.join(''), text)
})

test('分段保留内部空白，不把一个 Unicode 字符切成两段', () => {
  const text = '甲。 乙。\n 丙XYZ😀再见。'
  const chunks = splitText(text, 4)
  assert.equal(chunks.join(''), text)
  assert.ok(chunks.every(chunk => chunk.isWellFormed() && [...chunk].length <= 4))
  assert.deepEqual(splitText('你好😀再见。', 3), ['你好😀', '再见。'])
  assert.throws(() => splitText(text, 0), /正整数/)
})

test('doubao voice table has unique verified ids', () => {
  const ids = VOICES.map(v => v.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.includes('zh_female_wenroutaozi_uranus_bigtts'))
  assert.ok(ids.includes('ICL_e6bae51d37fe'))
  assert.ok(VOICES.some(v => v.name === '撩人御姐' && v.id === 'ICL_e6bae51d37fe'))
  assert.ok(ids.length >= 370)
  for (const v of VOICES) {
    assert.ok(v.id && v.name && v.gender && v.voiceId)
    assert.ok(Array.isArray(v.languages) && v.languages.length)
  }
})
