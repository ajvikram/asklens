// Stands in for the 'rapp' module: a phone and glasses that the tests control through `phone`.
export const phone = {
  // where requests to the app's server go
  server: '',
  mic: undefined,
  // the phone never answers a request for the mic, as after it lost the glasses
  silent: false,
  // the glasses came back without their mic
  micGone: false,
  // how often, from 0 to 1, the phone's speech recognition misbehaves, and the dice for it
  flaky: 0,
  random: Math.random,
  // the lens page, how many there were, and whether the glasses turn a new one down
  lens: undefined,
  lenses: 0,
  refusesLens: false,
  locked: false,
  // the glasses' motion sensor: whether it may be used, and whether it runs
  sensorDenied: false,
  sensorOn: false,
  playMs: 1500,
  saved: {},
  // {latitude, longitude}; without one the phone refuses to tell
  place: undefined,
  // what follows the position, if anything, and the lens page's drawing
  watch: undefined,
  drawing: undefined,
  // sessions opened, clips played, and errors logged
  sessions: 0,
  played: 0,
  playing: undefined,
  // clips that another one ended
  cutShort: 0,
  log: [],
}

export const State = made => made
export const state = value => {
  const listeners = new Set()
  return {
    get: () => value,
    set: next => {
      if (next === value) return
      value = next
      for (const listener of [...listeners]) listener(next)
    },
    update: change => {
      change(value)
      for (const listener of [...listeners]) listener(value)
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
const FAILURES = ['ASR_FAILED', 'UNAVAILABLE', 'BUSY', 'ASR_NO_SPEECH']
const bad = () => phone.random() < phone.flaky

function lose(sessionId) {
  if (phone.mic?.sessionId === sessionId) phone.mic = undefined
  if (phone.random() < 0.2) speechRecognition.onState.fire({ sessionId, state: 'cancelled', text: '' })
  else speechRecognition.onError.fire({ sessionId, code: FAILURES[Math.floor(phone.random() * FAILURES.length)], message: 'flaky' })
}

export const speechRecognition = {
  onResult: event(),
  onState: event(),
  onError: event(),
  capabilities: async () => ({ available: true, sources: ['glasses'], defaultSource: 'phone' }),
  async start({ language }) {
    if (phone.silent) return new Promise(() => {})
    if (phone.micGone) throw { code: 'SOURCE_UNAVAILABLE' }
    if (phone.mic) throw { code: 'BUSY' }
    const sessionId = `s${++phone.sessions}`
    phone.mic = { sessionId, text: '', language }
    // lost before the start has answered, or a little later
    if (bad()) lose(sessionId)
    else if (bad()) setTimeout(() => lose(sessionId), phone.random() * 3000)
    if (bad()) await new Promise(resolve => setTimeout(resolve, phone.random() * 10_000))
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
    // it hangs with the mic held, and then fails
    if (bad()) {
      await new Promise(resolve => setTimeout(resolve, 20_000))
      await speechRecognition.cancel(id)
      throw { code: 'HOST_ERROR' }
    }
    await speechRecognition.cancel(id)
    return { text }
  },
}

// Says something to the glasses. False when no mic is open.
// segment: a longer text for the same one replaces what it was.
export function say(text, segment = 1) {
  if (!phone.mic) return false
  phone.mic.text = text
  speechRecognition.onResult.fire({ sessionId: phone.mic.sessionId, segmentId: segment, revision: Date.now(), text })
  return true
}

export const sensors = {
  imu: {
    async start() {
      if (phone.sensorDenied) throw { code: 'PERMISSION_DENIED' }
      phone.sensorOn = true
      return { stop: async () => { phone.sensorOn = false } }
    },
  },
}

// Holds the head up by this many degrees for some samples; pull is the size of gravity.
export async function holdHead(degrees, count, pull = 9.8) {
  const angle = degrees * Math.PI / 180
  for (let i = 0; i < count; i++) {
    phone.lens.onInputEvent(new IMUEvent({ x: pull * Math.cos(angle), y: pull * Math.sin(angle), z: 0 }))
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export const location = {
  phone: {
    async getCurrentPosition() {
      if (!phone.place) throw { code: 'PERMISSION_DENIED' }
      return phone.place
    },
    async watchPosition() {
      if (!phone.place) throw { code: 'PERMISSION_DENIED' }
      const watch = { onUpdate: event(), onError: event(), stop: async () => { if (phone.watch === watch) phone.watch = undefined } }
      phone.watch = watch
      return watch
    },
  },
}

export const audioPlayback = {
  onState: event(),
  async playFile() {
    if (phone.locked) throw { code: 'UNSUPPORTED' }
    const requestId = `p${++phone.played}`
    if (phone.playing) phone.cutShort++
    phone.playing = requestId
    setTimeout(() => {
      if (phone.playing === requestId) phone.playing = undefined
      audioPlayback.onState.fire({ requestId, state: 'completed' })
    }, phone.playMs)
    return { requestId }
  },
  async stop() {
    phone.playing = undefined
  },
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

export class IMUEvent {
  constructor(accelerometer) {
    this.accelerometer = accelerometer
  }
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
const visible = { glasses: false, phone: false }
export const appContext = {
  onSceneVisibilityChanged: event(),
  isSceneVisible: target => visible[target],
  async runScene(Scene, { on }) {
    if (on !== 'glasses') return
    if (phone.refusesLens) throw { code: 'UNAVAILABLE', message: 'Glasses are waiting for an rApp launch or a screen wake' }
    phone.lens = new Scene()
    phone.lens.onCreate()
    phone.lenses++
    show('glasses', true)
  },
}
// Shows or hides a page, as when the glasses lose the phone or the user locks it.
export function show(target, now) {
  if (visible[target] === now) return
  visible[target] = now
  appContext.onSceneVisibilityChanged.fire({ target, visible: now })
}
export const phoneShell = { onBack() {}, setPage: async () => {} }
// the tests read the screens' state, not their layout
const ui = () => new Proxy({}, { get: () => () => ui() })

export class PathBuilder {
  points = []
  moveTo(x, y) {
    this.points.push([x, y])
    return this
  }
  lineTo(x, y) {
    return this.moveTo(x, y)
  }
  close() {
    return this
  }
  build() {
    return this.points
  }
}
export function Custom(options) {
  phone.drawing = options
  return ui()
}
// Draws the lens page's map and returns every line and circle on it.
export function drawMap(width = 190, height = 138) {
  phone.lens.buildContent()
  const drawn = []
  const canvas = { drawPath: (_, points) => drawn.push(points), drawCircle: (_, ...circle) => drawn.push(circle) }
  phone.drawing.draw({ context: phone.drawing.bind.get(), canvas, rect: { x: 0, y: 0, width, height } })
  return drawn
}
export { ui as Button, ui as Column, ui as Row, ui as Scroll, ui as Space, ui as Text, ui as TextField }
