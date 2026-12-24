// Stands in for the 'rapp' module: a phone and glasses that the tests control through `phone`.
export const phone = {
  // where requests to the app's server go
  server: '',
  mic: undefined,
  // the phone never answers a request for the mic, as after it lost the glasses
  silent: false,
  locked: false,
  playMs: 1500,
  saved: {},
  // sessions opened, clips played, and errors logged
  sessions: 0,
  played: 0,
  log: [],
}

export const state = value => {
  const listeners = new Set()
  return {
    get: () => value,
    set: next => {
      if (next === value) return
      value = next
      for (const listener of [...listeners]) listener(next)
    },
    subscribe: listener => (listeners.add(listener), () => listeners.delete(listener)),
  }
}

const event = () => {
  const listeners = []
  const on = listener => (listeners.push(listener), () => {})
  on.fire = value => listeners.forEach(listener => listener(value))
  return on
}

const line = kind => text => phone.log.push(`${kind}: ${text}`)
export const logger = { info: line('info'), warn: line('warn'), error: line('error') }
export const storage = { get: async key => phone.saved[key], set: async (key, value) => { phone.saved[key] = value } }
export const files = { promises: { writeFile: async () => {} } }

// a real phone ends a session in which nobody speaks
const SILENCE_MS = 10_000
export const speechRecognition = {
  onResult: event(),
  onState: event(),
  onError: event(),
  capabilities: async () => ({ available: true, sources: ['glasses'], defaultSource: 'phone' }),
  async start() {
    if (phone.silent) return new Promise(() => {})
    if (phone.mic) throw { code: 'BUSY' }
    const sessionId = `s${++phone.sessions}`
    phone.mic = { sessionId, text: '' }
    setTimeout(() => {
      if (phone.mic?.sessionId !== sessionId || phone.mic.text) return
      phone.mic = undefined
      speechRecognition.onError.fire({ sessionId, code: 'ASR_NO_SPEECH', message: 'silence' })
    }, SILENCE_MS)
    return { sessionId }
  },
  async cancel(id) {
    if (phone.mic?.sessionId === id) phone.mic = undefined
  },
  async finish(id) {
    const text = phone.mic?.sessionId === id ? phone.mic.text : ''
    await speechRecognition.cancel(id)
    return { text }
  },
}

// Says something to the glasses. False when no mic is open.
export function say(text) {
  if (!phone.mic) return false
  phone.mic.text = text
  speechRecognition.onResult.fire({ sessionId: phone.mic.sessionId, segmentId: 1, revision: Date.now(), text })
  return true
}

export const audioPlayback = {
  onState: event(),
  async playFile() {
    if (phone.locked) throw { code: 'UNSUPPORTED' }
    const requestId = `p${++phone.played}`
    setTimeout(() => audioPlayback.onState.fire({ requestId, state: 'completed' }), phone.playMs)
    return { requestId }
  },
  async stop() {},
}

const toServer = url => phone.server + new URL(url).pathname
export const http = {
  stream({ url, method, headers, body }) {
    const stop = new AbortController()
    let head, chunk, end, error
    void (async () => {
      try {
        const res = await fetch(toServer(url), { method, headers, body, signal: stop.signal })
        head({ status: res.status })
        for await (const bytes of res.body) chunk(bytes)
        end()
      } catch {
        if (!stop.signal.aborted) error({ code: 'NETWORK_ERROR' })
      }
    })()
    return { onHead: f => { head = f }, onChunk: f => { chunk = f }, onEnd: f => { end = f }, onError: f => { error = f }, close: () => stop.abort() }
  },
  parseSseChunk(pending, text) {
    const blocks = (pending + text).split(/\r?\n\r?\n/)
    const rest = blocks.pop()
    return { rest, events: blocks.map(block => ({ data: block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n') })).filter(({ data }) => data) }
  },
}

export class KeyEvent {
  repeat = false
  constructor(code) {
    this.code = code
  }
}
export class UIScene {
  setFocusWrapEnabled() {}
  onResize() {}
}
export const scrollController = () => ({ scrollTo() {}, scrollBy() {} })
export const Dimension = { percent: part => part }
export const appContext = {}
export const phoneShell = { onBack() {}, setPage: async () => {} }
// the tests read the screens' state, not their layout
const ui = () => new Proxy({}, { get: () => () => ui() })
export { ui as Button, ui as Column, ui as Row, ui as Scroll, ui as Space, ui as Text, ui as TextField }
