// Writes manifest.json and src/local.ts for your server. RayNeo's app only lets an rApp reach hosts that
// were in its manifest when it was built, so the address has to be known before the build.
//
//   npm run setup
//   npm run setup -- --url https://my-mac.example.ts.net/v1 --model llama3.2 --also api.openai.com
//
// To test a server that needs a key, put it in LLM_API_KEY. It is not saved; type it in the phone app.
import { readFile, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const root = new URL('..', import.meta.url)
const MODELS_SHOWN = 30
const TEST_MS = 60_000

// The address as the app needs it, or an error that says what is wrong with it.
export function endpoint(text) {
  const typed = text.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  const url = URL.parse(typed.includes('://') ? typed : `https://${typed}`)
  if (!url) throw new Error(`"${text}" is not an address`)
  if (url.protocol !== 'https:') throw new Error('The iPhone only allows https. See "A model on your own computer" in the README.')
  if (url.port) throw new Error(`RayNeo only allows port 443, so ":${url.port}" cannot work. Put it behind https on the usual port.`)
  if (url.username || url.search) throw new Error('Leave keys out of the address. The key goes in the phone app.')
  if (url.hostname === 'localhost' || url.hostname.startsWith('127.')) throw new Error('On the phone, localhost is the phone itself. Use an address that it can reach.')
  return { host: url.hostname, baseUrl: `https://${url.hostname}${url.pathname === '/' ? '/v1' : url.pathname}` }
}

async function call(baseUrl, path, body) {
  const key = process.env.LLM_API_KEY
  const res = await fetch(baseUrl + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TEST_MS),
  })
  const text = await res.text()
  if (res.ok) return text
  if (res.status === 401) throw new Error('HTTP 401: it needs a key. For this test, set LLM_API_KEY.')
  if (res.status === 403 && !text) throw new Error('HTTP 403. Ollama says this to names other than localhost: run "npm run proxy" in front of it (see the README).')
  throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`)
}

async function models(baseUrl) {
  return (JSON.parse(await call(baseUrl, '/models')).data ?? []).map(({ id }) => id)
}

// The same kind of request as the app's, so a server that cannot stream shows up here.
async function tryModel(baseUrl, model) {
  const startedAt = Date.now()
  const reply = await call(baseUrl, '/chat/completions', { ...(model && { model }), stream: true, messages: [{ role: 'user', content: 'Say hello in three words.' }] })
  if (!reply.includes('data:')) throw new Error('it answered without streaming, which the app needs')
  return ((Date.now() - startedAt) / 1000).toFixed(1)
}

async function main() {
  const { values } = parseArgs({ options: { url: { type: 'string' }, model: { type: 'string' }, also: { type: 'string', multiple: true }, 'no-test': { type: 'boolean' } } })
  const ask = values.url === undefined ? createInterface({ input: process.stdin, output: process.stdout }) : undefined
  try {
    const { host, baseUrl } = endpoint(values.url ?? await ask.question('Server address, such as https://api.openai.com/v1: '))
    let model = values.model
    if (!values['no-test']) {
      try {
        const names = await models(baseUrl)
        console.log(`Reached ${host}. Models: ${names.slice(0, MODELS_SHOWN).join(', ')}${names.length > MODELS_SHOWN ? ', ...' : ''}`)
        if (model === undefined && names.length === 1) model = names[0]
        model ??= (await ask?.question('Model: '))?.trim()
        console.log(`It answered in ${await tryModel(baseUrl, model)} s.`)
      } catch (e) {
        console.log(`The test failed: ${e.cause?.message ?? e.message}`)
        console.log('The files are still written, so you can fix the server and build.')
      }
    }
    model ??= (await ask?.question('Model (blank for the server\'s own): '))?.trim() ?? ''
    const hosts = [...new Set([host, ...(values.also ?? []).map(text => endpoint(text).host)])]
    const manifest = JSON.parse(await readFile(new URL('manifest.template.json', root), 'utf8'))
    await writeFile(new URL('manifest.json', root), `${JSON.stringify({ ...manifest, networkHosts: [...new Set([...hosts, ...manifest.networkHosts])] }, null, 2)}\n`)
    await writeFile(new URL('src/local.ts', root), `// Written by npm run setup.\nexport const built = ${JSON.stringify({ baseUrl, model, hosts }, null, 2)}\n`)
    console.log(`Wrote manifest.json and src/local.ts for ${hosts.join(', ')}. Next: npm run build`)
  } finally {
    ask?.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    console.error(e.message)
    process.exitCode = 1
  })
}
