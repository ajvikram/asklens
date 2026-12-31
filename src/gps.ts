import { location, logger, type PositionWatcher } from 'rapp'
import { codeOf, messageOf } from './assistant'

// Follows the phone's position for one workout at a time. RayNeo's app gives positions only while it is open
// on the unlocked phone.

export type Fix = {
  latitude: number; longitude: number
  accuracyMeters: number | null; altitudeMeters?: number | null
}

const FIX_MS = 1000
const CHECK_MS = 1000
// without a position for this long, what the lens shows is no longer true
const LOST_MS = 8000
// a silent GPS is started again this often
const RESTART_MS = 15_000
const METERS_PER_DEGREE = 111_200

// since: seconds from the position before this one
type Listener = (fix: Fix, since: number) => void

let listener: Listener | undefined
let watcher: PositionWatcher | undefined
let starting = false
let startedAt = 0
let lastFixAt = 0
let problem = ''
// goes up with every start and stop, so that a late start for an old one is dropped
let watches = 0

export function initGps(): void {
  setInterval(() => {
    if (!listener || !gpsLost() || Date.now() - startedAt < RESTART_MS) return
    stopWatch()
    void watch()
  }, CHECK_MS)
}

export function startGps(onFix: Listener): void {
  stopGps()
  listener = onFix
  lastFixAt = Date.now()
  problem = ''
  void watch()
}

export function stopGps(): void {
  listener = undefined
  stopWatch()
}

export function gpsLost(): boolean {
  return problem === 'PERMISSION_DENIED' || Date.now() - lastFixAt > LOST_MS
}

export function gpsAdvice(): string {
  return problem === 'PERMISSION_DENIED' ? 'Allow location for the RayNeo app on the phone.' : 'Keep the RayNeo app open and the phone unlocked.'
}

async function watch(): Promise<void> {
  if (starting || watcher) return
  starting = true
  startedAt = Date.now()
  const mine = ++watches
  try {
    const next = await location.phone.watchPosition({ accuracy: 'precise', intervalMs: FIX_MS })
    // ended, or started again because this took too long
    if (mine !== watches) return void next.stop().catch(() => {})
    watcher = next
    next.onUpdate(fix => {
      if (watcher !== next) return
      problem = ''
      const since = (Date.now() - lastFixAt) / 1000
      lastFixAt = Date.now()
      listener?.(fix, since)
    })
    next.onError(error => {
      if (watcher === next) failed(error.code)
    })
  } catch (e) {
    if (mine === watches) failed(codeOf(e) ?? messageOf(e))
  } finally {
    if (mine === watches) starting = false
  }
}

function failed(code: string): void {
  if (problem !== code) logger.warn(`gps: ${code}`)
  problem = code
}

function stopWatch(): void {
  watcher?.stop().catch(e => logger.warn(`gps stop: ${messageOf(e)}`))
  watcher = undefined
  watches++
  starting = false
}

// Meters from b to a, on a flat map, which is close enough for a workout.
export function flat(a: readonly number[], b: readonly number[]): { east: number; north: number; length: number } {
  const north = (a[0] - b[0]) * METERS_PER_DEGREE
  const east = (a[1] - b[1]) * METERS_PER_DEGREE * Math.cos(b[0] * Math.PI / 180)
  return { east, north, length: Math.hypot(east, north) }
}

// Where a point is for someone who looks along heading: meters to the right, meters ahead.
export function seenFrom(point: readonly number[], from: readonly number[], heading: number): [number, number] {
  const { east, north } = flat(point, from)
  const [sin, cos] = [Math.sin(heading * Math.PI / 180), Math.cos(heading * Math.PI / 180)]
  return [east * cos - north * sin, north * cos + east * sin]
}
