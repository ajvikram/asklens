import { logger, sensors, type IMUComponent, type IMULease } from 'rapp'
import { messageOf } from './assistant'

// Lights the dark lens when the head goes up. RayNeo's own head-up wake cannot light a lens that this app
// has made dark, and apps get no event for it, so this reads the glasses' accelerometer meanwhile. On the
// iO only the raw stream works. The SDK does not say which way the axes point: on real glasses y rose
// whenever the head went up, and stayed or fell when it went down or sideways.

type Axes = { x: number; y: number; z: number }

const FREQUENCY_HZ = 5
// samples can come faster than asked for
const SAMPLE_MS = 180
// how far the head must go up from its usual position; with the smoothing that takes a lift of about 15
const UP_DEGREES = 11
// How much of each sample goes into the usual position. It follows the head down faster than up: otherwise
// each lift that was too small would raise it, and the next one would need to be larger.
const REST_UP_SHARE = 0.04
const REST_DOWN_SHARE = 0.1
// and how much goes into the current position
const NOW_SHARE = 0.5
// samples until the usual position is known
const SETTLE_SAMPLES = 6
// samples in a row that must show the lift
const HOLD_SAMPLES = 2
const GRAVITY = 9.8
// a sample this far from gravity is a step or a shake, which says nothing about the tilt
const SHAKE = 2.5
const SILENT_MS = 10_000
// after this many failures in a row the sensor is left alone, and the crown still lights the lens
const MAX_FAILURES = 3

let onUp: () => void = () => {}
let checking = false
let wanted = false
let starting = false
let failures = 0
let lease: IMULease | undefined
let lastAt = 0
let samples = 0
let held = 0
let usual: Axes = { x: 0, y: 0, z: 0 }
let now: Axes = { x: 0, y: 0, z: 0 }

// For each lens page: after a lost link there is a new one, and the sensor may work again.
export function initHeadWake(wake: () => void): void {
  onUp = wake
  failures = 0
  if (!checking) setInterval(check, SILENT_MS)
  checking = true
}

export function watchHead(on: boolean): void {
  wanted = on
  if (on) void start()
  else stop()
}

// Starts the sensor for a moment, so that the phone asks for the permission while it is in the hand.
export async function trySensor(): Promise<boolean> {
  failures = 0
  await start()
  return failures === 0
}

async function start(): Promise<void> {
  if (lease || starting || failures >= MAX_FAILURES) return
  starting = true
  samples = held = 0
  try {
    lease = await sensors.imu.start({ target: 'glasses', components: ['accelerometer'], frequencyHz: FREQUENCY_HZ, coordinateFrame: 'sensor' })
    lastAt = Date.now()
    // the lens was lit meanwhile, or this was only a try
    if (!wanted) stop()
  } catch (e) {
    failed(messageOf(e))
  } finally {
    starting = false
  }
}

function stop(): void {
  const ended = lease
  lease = undefined
  ended?.stop().catch(e => logger.warn(`head: ${messageOf(e)}`))
}

function failed(problem: string): void {
  failures = problem.startsWith('PERMISSION') ? MAX_FAILURES : failures + 1
  logger.warn(`head: ${problem}`)
}

// The phone ends the stream without a word when the app goes to the background.
function check(): void {
  if (lease && Date.now() - lastAt > SILENT_MS) {
    failed('no motion samples')
    stop()
  }
  if (wanted) void start()
}

export function moved(sample: IMUComponent | undefined): void {
  const at = Date.now()
  if (!lease || !sample || (samples && at - lastAt < SAMPLE_MS)) return
  lastAt = at
  failures = 0
  if (Math.abs(Math.hypot(sample.x, sample.y, sample.z) - GRAVITY) > SHAKE) return
  if (++samples === 1) usual = now = sample
  now = mix(now, sample, NOW_SHARE)
  const up = pitch(now) - pitch(usual)
  held = samples > SETTLE_SAMPLES && up > UP_DEGREES ? held + 1 : 0
  if (held >= HOLD_SAMPLES) return onUp()
  // during a lift the usual position stays, or it would follow the head and hide the lift
  if (!held) usual = mix(usual, sample, up < 0 ? REST_DOWN_SHARE : REST_UP_SHARE)
}

function mix(a: Axes, b: Axes, share: number): Axes {
  return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share, z: a.z + (b.z - a.z) * share }
}

// how far the head is up, in degrees
function pitch({ x, y, z }: Axes): number {
  return Math.atan2(y, Math.hypot(x, z)) * 180 / Math.PI
}
