import { Custom, PathBuilder, Space, State, logger, state, type Canvas, type UI } from 'rapp'

// The trail of a workout beside its numbers, with the wearer's direction up. It is drawn as lines, since the
// SDK's street map (GeoMap) works only on the phone.

export const MAP_WIDTH = 190
const MARGIN = 12
const TRAIL = 4
const START_RADIUS = 7
// a short trail is not blown up to more than this many pixels per meter
const CLOSEST = 0.6

// Made with the first map and not while the app loads, where an error would keep the whole app from starting.
// All in meters from the wearer, right and ahead: x, y, x, y ...
function newSketch() {
  @State
  class Sketch {
    trail: number[] = []
    start: number[] = []
  }
  return state(new Sketch())
}

let sketch: ReturnType<typeof newSketch> | undefined
let failed = false
export const mapOn = state(false)

export function showMap(trail: number[], start: number[]): void {
  if (failed) return
  try {
    sketch ??= newSketch()
    sketch.update(draft => {
      draft.trail = trail
      draft.start = start
    })
    mapOn.set(true)
  } catch (e) {
    giveUp(e)
  }
}

export function hideMap(): void {
  mapOn.set(false)
}

// Without the map, a workout still shows its numbers.
function giveUp(e: unknown): void {
  if (failed) return
  failed = true
  logger.warn(`map: ${String(e)}`)
  // not while the page is being drawn
  setTimeout(hideMap, 0)
}

export function MapView(height: number): UI {
  try {
    sketch ??= newSketch()
    return drawing(sketch, height)
  } catch (e) {
    giveUp(e)
    return Space(0)
  }
}

function drawing(bind: ReturnType<typeof newSketch>, height: number): UI {
  return Custom({
    bind,
    draw: ({ context, canvas, rect }) => {
      try {
        draw(context, canvas, rect)
      } catch (e) {
        giveUp(e)
      }
    },
  }).style({ width: MAP_WIDTH, height })
}

type Box = { x: number; y: number; width: number; height: number }

function draw({ trail, start }: { readonly trail: readonly number[]; readonly start: readonly number[] }, canvas: Canvas, rect: Box | null): void {
  if (!rect || rect.width < MAP_WIDTH || trail.length < 4) return
  const { scale, x, y } = fit(trail, rect)
  const at = (points: readonly number[], i: number): [number, number] => [x + points[i] * scale, y - points[i + 1] * scale]
  const path = new PathBuilder().moveTo(...at(trail, 0))
  for (let i = 2; i < trail.length; i += 2) path.lineTo(...at(trail, i))
  canvas.drawPath({ color: 0xff8c8c8c, style: 'stroke', strokeWidth: TRAIL, strokeCap: 'round', strokeJoin: 'round' }, path.build())
  canvas.drawCircle({ color: 0xffffffff, style: 'stroke', strokeWidth: 2 }, ...at(start, 0), START_RADIUS)
  // a black edge keeps the wearer's arrow apart from the trail below it
  const arrow = new PathBuilder().moveTo(x, y - 10).lineTo(x + 8, y + 8).lineTo(x, y + 4).lineTo(x - 8, y + 8).close().build()
  canvas.drawPath({ color: 0xff000000, style: 'stroke', strokeWidth: 5, strokeJoin: 'round' }, arrow)
  canvas.drawPath({ color: 0xffffffff, style: 'fill' }, arrow)
}

// Fits the whole trail and the wearer, who is at 0, 0.
function fit(trail: readonly number[], rect: Box): { scale: number; x: number; y: number } {
  let [left, right, low, high] = [0, 0, 0, 0]
  for (let i = 0; i < trail.length; i += 2) {
    left = Math.min(left, trail[i])
    right = Math.max(right, trail[i])
    low = Math.min(low, trail[i + 1])
    high = Math.max(high, trail[i + 1])
  }
  const scale = Math.min(CLOSEST, (rect.width - 2 * MARGIN) / (right - left || 1), (rect.height - 2 * MARGIN) / (high - low || 1))
  return { scale, x: rect.x + rect.width / 2 - (left + right) / 2 * scale, y: rect.y + rect.height / 2 + (low + high) / 2 * scale }
}
