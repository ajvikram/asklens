import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The app waits for pauses in speech, so its clock runs faster in the tests.
const SPEED = 10
const { setTimeout: later, setInterval: every } = globalThis
const { now } = Date
const startedAt = now()
let started = 0
let skipped = 0

const here = path => fileURLToPath(new URL(path, import.meta.url))
export const built = { baseUrl: 'https://llm.example.com/v1', model: 'demo', hosts: ['llm.example.com'] }

function speedUp() {
  globalThis.setTimeout = (f, ms = 0, ...args) => later(f, ms / SPEED, ...args)
  globalThis.setInterval = (f, ms, ...args) => every(f, ms / SPEED, ...args)
  Date.now = () => startedAt + (now() - startedAt) * SPEED + skipped
}

export const wait = seconds => new Promise(resolve => later(resolve, (seconds * 1000) / SPEED))

// Moves the clock on without the wait; timers that already run do not notice.
export function skip(seconds) {
  skipped += seconds * 1000
}

export async function until(what, check, seconds = 60) {
  for (let i = 0; i < seconds * 10; i++) {
    if (check()) return
    await wait(0.1)
  }
  throw new Error(`never happened: ${what}`)
}

// The app as it runs on the phone, with its own state, connected to a server.
export async function startApp(server, saved = {}, { place, stored = {} } = {}) {
  // one for each process, because test files run at the same time
  const local = here(`../build/test/local-${process.pid}.ts`)
  const outfile = here(`../build/test/app-${process.pid}-${++started}.mjs`)
  await mkdir(here('../build/test'), { recursive: true })
  await writeFile(local, `export const built = ${JSON.stringify(built)}\n`)
  await build({
    entryPoints: [here('app.entry.ts')], outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'error',
    alias: { rapp: here('phone.mjs') },
    // the tests need no setup, and must not use the address of a real one
    plugins: [{ name: 'local', setup: b => b.onResolve({ filter: /^\.\/local$/ }, () => ({ path: local })) }],
    banner: { js: 'const fetch = (url, options) => globalThis.fetch(String(url).replace(/^https:\\/\\/(llm\\.example\\.com|api\\.open-meteo\\.com|api\\.weather\\.gov)/, phone.server), options);' },
  })
  speedUp()
  const app = await import(pathToFileURL(outfile))
  app.phone.server = server
  app.phone.saved = { ...stored, settings: saved }
  app.phone.place = place
  await app.main([])
  return {
    ...app,
    get lens() { return app.phone.lens },
    buttons: () => app.phone.lens.actions.map(({ label }) => label),
    press: label => {
      const { lens } = app.phone
      const slot = lens.actions.findIndex(action => action.label === label)
      if (slot < 0) throw new Error(`no ${label} among ${lens.actions.map(a => a.label)}`)
      lens.tap(slot)
    },
  }
}

// A silent WAV file at 32,000 bytes a second, with filler before the format as macOS writes it.
export function wavFile(seconds, filler = 0) {
  const part = (name, body) => {
    const head = Buffer.alloc(8, name)
    head.writeUInt32LE(body.length, 4)
    return Buffer.concat([head, body])
  }
  const format = Buffer.alloc(16)
  format.writeUInt16LE(1, 0)
  format.writeUInt16LE(1, 2)
  format.writeUInt32LE(16_000, 4)
  format.writeUInt32LE(32_000, 8)
  format.writeUInt16LE(2, 12)
  format.writeUInt16LE(16, 14)
  return part('RIFF', Buffer.concat([Buffer.from('WAVE'), ...(filler ? [part('JUNK', Buffer.alloc(filler))] : []), part('fmt ', format), part('data', Buffer.alloc(seconds * 32_000))]))
}

// Three days of quiet weather, hour by hour. changes: {part: {hour: value}}
function forecastHours(changes) {
  const first = Math.floor(Date.now() / 3_600_000) * 3600
  const quiet = { weather_code: 1, wind_gusts_10m: 10, rain: 0, showers: 0, snowfall: 0, apparent_temperature: 20 }
  const parts = Object.entries(quiet).map(([part, usual]) => [part, Array.from({ length: 72 }, (_, hour) => changes[part]?.[hour] ?? usual)])
  return { time: Array.from({ length: 72 }, (_, hour) => first + hour * 3600), ...Object.fromEntries(parts) }
}

// An OpenAI-compatible server. reply gets the request body and returns the pieces of the answer, or
// {status, body}; a null piece cuts the connection there. speech: false gives no voice.
// The weather comes from it as well: hours changes the forecast, and alerts returns official ones or a status.
export async function startServer({ reply = () => ['Hello ', 'there.'], hours = {}, alerts = () => [], speech = true, wav = wavFile(0.1) } = {}) {
  const asked = []
  const forecasts = []
  const points = []
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const body = text && JSON.parse(text)
    if (req.url.startsWith('/v1/forecast?')) {
      forecasts.push(new URL(req.url, 'http://x').searchParams)
      return res.end(JSON.stringify({ current: { temperature_2m: 61.6, weather_code: 65 }, daily: { temperature_2m_max: [63.2], temperature_2m_min: [55.9], precipitation_probability_max: [100] }, hourly: forecastHours(hours) }))
    }
    if (req.url.startsWith('/alerts/active?')) {
      points.push(new URL(req.url, 'http://x').searchParams.get('point'))
      const found = alerts()
      return Array.isArray(found) ? res.end(JSON.stringify({ features: found.map(properties => ({ properties })) })) : res.writeHead(found).end('{}')
    }
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'demo' }] }))
    if (req.url === '/v1/audio/speech' && speech) return res.end(wav)
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    asked.push({ ...body, headers: req.headers })
    const answer = reply(body)
    if (!Array.isArray(answer)) return res.writeHead(answer.status).end(answer.body)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const content of answer) {
      if (content === null) return res.destroy()
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      await wait(0.3)
    }
    res.end('data: [DONE]\n\n')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, port: server.address().port, asked, forecasts, points, close: () => server.close() }
}
