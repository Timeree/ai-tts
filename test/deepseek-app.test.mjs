import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { DeepSeekAppClient } from '../src/providers/deepseek-app.mjs'

function challenge() {
  const salt = 'salt', signature = 'signature'
  return { algorithm: 'DeepSeekHashV1', challenge: crypto.createHash('sha3-256').update(`${salt}_${signature}_0`).digest('hex'), salt, signature, difficulty: 1 }
}

test('SSE parsing handles split UTF-8, CRLF, multiline data and final event without newline', async t => {
  const client = new DeepSeekAppClient({ token: 'secret' })
  const chunks = [
    'event: ready\r\ndata: {"request_message_id":"request-1",\r\ndata: "response_message_id":"response-1"}\r\n\r\n',
    'event: delta\r\ndata: {"content":"caf',
    'é 😀"}\r\n\r\nevent: finish\ndata: {"code":0}',
  ]
  t.mock.method(client, 'powChallenge', async () => challenge())
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), { headers: { 'content-type': 'text/event-stream' } }))

  const result = await client.complete({ sessionId: 'session', prompt: 'read me' })
  assert.equal(result.requestMessageId, 'request-1')
  assert.equal(result.responseMessageId, 'response-1')
  assert.equal(result.text, 'café 😀')
})

test('SSE error and empty completion responses fail with useful errors', async t => {
  const client = new DeepSeekAppClient({ token: 'secret' })
  t.mock.method(client, 'powChallenge', async () => challenge())
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('event: finish\ndata: {"code":9,"msg":"blocked"}\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }))
  await assert.rejects(client.complete({ sessionId: 'session', prompt: 'read me' }), /blocked/)
  fetch.mock.mockImplementation(async () => new Response('data: {"content":"missing ready"}\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  await assert.rejects(client.complete({ sessionId: 'session', prompt: 'read me' }), /message IDs/)
  await assert.rejects(client.complete({ sessionId: 'session', prompt: ' ' }), /non-empty prompt/)
})
