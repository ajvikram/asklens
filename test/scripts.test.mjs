import assert from 'node:assert/strict'
import { request } from 'node:http'
import { test } from 'node:test'
import { startProxy } from '../scripts/proxy.mjs'
import { endpoint } from '../scripts/setup.mjs'
import { startServer } from './harness.mjs'

test('setup understands the usual ways to write an address', () => {
  const openai = { host: 'api.openai.com', baseUrl: 'https://api.openai.com/v1' }
  for (const text of ['https://api.openai.com/v1', 'api.openai.com', ' https://API.openai.com/v1/ ', 'https://api.openai.com/v1/chat/completions', 'https://api.openai.com:443/v1']) {
    assert.deepEqual(endpoint(text), openai, text)
  }
  assert.equal(endpoint('https://openrouter.ai/api/v1').baseUrl, 'https://openrouter.ai/api/v1')
})

test('setup says why an address cannot work', () => {
  assert.throws(() => endpoint('http://192.168.1.5:11434/v1'), /https/)
  assert.throws(() => endpoint('https://my-mac.example.ts.net:8443'), /443/)
  assert.throws(() => endpoint('https://localhost/v1'), /phone itself/)
  assert.throws(() => endpoint('https://key@host.example.com/v1'), /key/)
  assert.throws(() => endpoint(''), /not an address/)
})

function get(port, host, path = '/v1/models') {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers: { host } }, async res => {
      let body = ''
      for await (const part of res) body += part
      resolve({ status: res.statusCode, body })
    }).on('error', reject).end()
  })
}

test('the proxy passes on only requests for its own names', async () => {
  const model = await startServer()
  const proxy = await startProxy(model.port, 0, ['my-mac.example.ts.net'])
  const { port } = proxy.address()
  assert.match((await get(port, 'my-mac.example.ts.net')).body, /demo/)
  assert.equal((await get(port, 'evil.example.com')).status, 403)
  assert.equal((await get(port, `127.0.0.1:${port}`)).status, 403)
  const dead = await startProxy(1, 0, ['my-mac.example.ts.net'])
  assert.equal((await get(dead.address().port, 'my-mac.example.ts.net')).status, 502)
})
