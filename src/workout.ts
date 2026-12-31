import { mode, press } from './assistant'
import { flat, gpsAdvice, gpsLost, seenFrom, startGps, stopGps, type Fix } from './gps'
import { hideMap, showMap } from './map'
import { pageState } from './page'
import { currentSettings, usUnits } from './settings'
import { sayAloud, speaking } from './speech'
import { translating } from './translate'

// Tracks a walk, run, hike or ride from the phone's position. Nothing of it leaves the phone, and nothing is
// kept once its page is closed.

export type Sport = 'Walk' | 'Run' | 'Hike' | 'Ride'
export const sports: Sport[] = ['Walk', 'Run', 'Hike', 'Ride']

type Workout = {
  sport: Sport
  finishedAt: number | undefined
  // the time before the last pause, and when it went on after it
  before: number
  since: number | undefined
  meters: number
  trail: [number, number][]
  heading: number
  steps: { at: number; meters: number }[]
  height: number | undefined
  low: number
  climbed: number
  // whole miles or kilometers told, and the time at the last one
  told: number
  toldAt: number
}

const CHECK_MS = 1000
// faster than this, in meters a second, is a wrong position
const FASTEST: Record<Sport, number> = { Walk: 5, Run: 9, Hike: 5, Ride: 25 }
// a position wanders by a few meters while the wearer stands still, so only longer steps count
const STEP_METERS = 10
const VAGUE_METERS = 35
// positions are smoothed, or their wander would add to the distance; after a gap the next one counts as it is
const SPOT_SHARE = 0.25
const GAP_SECONDS = 5
// further off than the wearer can have come is wrong; after this many in a row, the last good one was wrong
const WRONG_METERS = 30
const WRONG_FIXES = 5
// pace is taken over this long, and unknown before this distance
const PACE_MS = 60_000
const PACE_METERS = 40
// GPS heights jump about: smoothed, and a climb counts from this many meters
const HEIGHT_SHARE = 0.1
const CLIMB_METERS = 4
// the map does not need more points than this
const DRAWN = 150
// a finished workout gives way to the home screen after this long
const LEAVE_MS = 10 * 60_000
const FEET_PER_METER = 3.28084
const METERS_PER_MILE = 1609.34

const NAME = '(?:run|running|jog|jogging|walk|walking|hike|hiking|(?:bike |bicycle )?ride|riding|cycling|biking)'
const WORKOUT = '(?:workout|exercise)'
const ARTICLE = '(?:a |an |my |the |this )?(?:new )?'
const START = new RegExp(`^(?:(?:i(?:['’]m| am) |let['’]?s )?(?:start|begin|track|record|(?:go|going)(?: out)?(?: for| on)?)) ${ARTICLE}(?:${NAME}|${WORKOUT})(?: ${WORKOUT})?(?: now)?$`, 'i')
const PAUSE = new RegExp(`^(pause|resume|continue) ${ARTICLE}(?:${WORKOUT}|${NAME})$`, 'i')
const FINISH = new RegExp(`^(?:stop|end|finish) ${ARTICLE}(?:${WORKOUT}|${NAME})$`, 'i')

export const workoutPage = pageState()

let workout: Workout | undefined
let wrong = 0
let smooth: [number, number] | undefined

export function initWorkout(): void {
  setInterval(() => {
    if (workout?.finishedAt && Date.now() - workout.finishedAt > LEAVE_MS) closeWorkout()
    // the clock runs
    else if (workout?.since !== undefined) show()
  }, CHECK_MS)
}

// What to do or say for a command, or undefined when it is none.
export function workoutCommand(said: string): string | (() => void) | undefined {
  const goesOn = workout && !workout.finishedAt
  if (START.test(said)) {
    if (goesOn) return `Your ${workout?.sport.toLowerCase()} is still going on. Finish it first.`
    const sport = sportIn(said)
    return sport ? () => startWorkout(sport) : 'Say what it is: "Start a walk", a run, a hike or a ride.'
  }
  if (!workout) return undefined
  const [, change] = PAUSE.exec(said) ?? []
  if (change) return change.toLowerCase() === 'pause' ? pauseWorkout : goOn
  return goesOn && FINISH.test(said) ? finishWorkout : undefined
}

function sportIn(said: string): Sport | undefined {
  if (/run|jog/i.test(said)) return 'Run'
  if (/walk/i.test(said)) return 'Walk'
  if (/hik/i.test(said)) return 'Hike'
  return /rid|cycl|bik/i.test(said) ? 'Ride' : undefined
}

export function startWorkout(sport: Sport): void {
  if (workout && !workout.finishedAt) return
  workout = { sport, finishedAt: undefined, before: 0, since: undefined, meters: 0, trail: [], heading: 0, steps: [], height: undefined, low: 0, climbed: 0, told: 0, toldAt: 0 }
  hideMap()
  goOn()
  tell(`${sport} started.`)
}

// Also after Finish, when it was pressed by mistake.
function goOn(): void {
  if (!workout || workout.since !== undefined) return
  workout.finishedAt = undefined
  workout.since = Date.now()
  workout.steps = []
  wrong = 0
  // the way covered during a pause does not count
  smooth = undefined
  startGps(moved)
  show()
}

function pauseWorkout(): void {
  if (!workout) return
  workout.before = elapsed()
  workout.since = undefined
  stopGps()
  show()
}

function finishWorkout(): void {
  if (!workout) return
  pauseWorkout()
  workout.finishedAt = Date.now()
  show()
  tell(`${workout.sport} finished. ${distance(workout.meters)}.`)
}

function closeWorkout(): void {
  stopGps()
  workout = undefined
  hideMap()
  workoutPage.set(undefined)
}

function elapsed(): number {
  return workout ? workout.before + (workout.since === undefined ? 0 : Date.now() - workout.since) : 0
}

function moved(fix: Fix, since: number): void {
  if (!workout || (fix.accuracyMeters ?? 0) > VAGUE_METERS) return
  const spot: [number, number] = [fix.latitude, fix.longitude]
  if (smooth && flat(spot, smooth).length > FASTEST[workout.sport] * since + WRONG_METERS) {
    if (++wrong < WRONG_FIXES) return
    smooth = undefined
  }
  wrong = 0
  climb(workout, fix.altitudeMeters)
  if (!smooth) {
    smooth = spot
    workout.trail.push(spot)
    return
  }
  const share = since > GAP_SECONDS ? 1 : SPOT_SHARE
  smooth = [smooth[0] + (spot[0] - smooth[0]) * share, smooth[1] + (spot[1] - smooth[1]) * share]
  const { east, north, length } = flat(smooth, workout.trail[workout.trail.length - 1])
  if (length < STEP_METERS) return
  const now = Date.now()
  workout.trail.push(smooth)
  workout.meters += length
  workout.heading = Math.atan2(east, north) * 180 / Math.PI
  workout.steps.push({ at: now, meters: workout.meters })
  while (workout.steps.length > 2 && now - workout.steps[0].at > PACE_MS) workout.steps.shift()
  tellUnit(workout)
  drawTrail(workout)
}

function climb(of: Workout, altitude: number | null | undefined): void {
  if (altitude === null || altitude === undefined) return
  if (of.height === undefined) of.height = of.low = altitude
  of.height += (altitude - of.height) * HEIGHT_SHARE
  if (of.height < of.low) of.low = of.height
  if (of.height - of.low < CLIMB_METERS) return
  of.climbed += of.height - of.low
  of.low = of.height
}

function drawTrail({ trail, heading }: Workout): void {
  if (trail.length < 2) return
  const here = trail[trail.length - 1]
  const every = Math.ceil(trail.length / DRAWN)
  const drawn = trail.filter((_, i) => i % every === 0 || i === trail.length - 1)
  showMap(drawn.flatMap(spot => seenFrom(spot, here, heading)), seenFrom(trail[0], here, heading))
}

// Each whole mile or kilometer, with the time it took.
function tellUnit(of: Workout): void {
  const whole = Math.floor(inUnits(of.meters))
  if (whole <= of.told) return
  const time = elapsed()
  const seconds = Math.round((time - of.toldAt) / 1000)
  const unit = usUnits() ? 'mile' : 'kilometer'
  tell(`${whole} ${unit}${whole === 1 ? '' : 's'}. The last one took ${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds.`)
  of.told = whole
  of.toldAt = time
}

function tell(text: string): void {
  if (currentSettings().speakAnswers && mode.get() === 'idle' && !speaking.get() && !translating.get()) sayAloud(text)
}

function inUnits(meters: number): number {
  return meters / (usUnits() ? METERS_PER_MILE : 1000)
}

function distance(meters: number): string {
  return `${inUnits(meters).toFixed(2)} ${usUnits() ? 'miles' : 'km'}`
}

function height(meters: number): string {
  return usUnits() ? `${Math.round(meters * FEET_PER_METER)} feet` : `${Math.round(meters)} m`
}

function clock(ms: number): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const all = Math.floor(ms / 1000)
  const hours = Math.floor(all / 3600)
  const minutes = Math.floor(all / 60) % 60
  return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(all % 60)}`
}

// Speed for a ride, else the time for a mile or kilometer; '' while it is not known.
function rate(sport: Sport, meters: number, ms: number): string {
  if (meters < PACE_METERS || ms <= 0) return ''
  if (sport === 'Ride') return `${Math.round(inUnits(meters) / (ms / 3_600_000))} ${usUnits() ? 'mph' : 'km/h'}`
  return `${clock(ms / inUnits(meters))} ${usUnits() ? 'a mile' : 'a km'}`
}

function current({ sport, steps }: Workout): string {
  const first = steps[0]
  const last = steps[steps.length - 1]
  // standing still
  if (!first || Date.now() - last.at > PACE_MS / 2) return ''
  return rate(sport, last.meters - first.meters, last.at - first.at)
}

function details(of: Workout): string {
  if (of.since !== undefined && gpsLost()) return `No GPS. ${gpsAdvice()}`
  const now = of.since === undefined ? '' : current(of)
  const mean = rate(of.sport, of.meters, elapsed())
  return [
    now && `${now} now`,
    mean && `${mean} average`,
    of.climbed ? `${height(of.climbed)} climbed` : '',
    !of.trail.length && of.since !== undefined ? 'Looking for your position' : '',
  ].filter(Boolean).join('\n')
}

function show(): void {
  if (!workout) return
  const { sport, since, finishedAt, meters } = workout
  const finish = { label: 'Finish', run: finishWorkout }
  workoutPage.set({
    title: `${sport}${finishedAt ? ' finished' : since === undefined ? ', paused' : ''}`,
    text: `${distance(meters)}\n${clock(elapsed())}`,
    hint: details(workout),
    actions: finishedAt ? [{ label: 'Close', run: closeWorkout }, { label: 'Go on', run: goOn }]
      : since === undefined ? [{ label: 'Go on', run: goOn }, finish]
      : [{ label: 'Ask', run: press }, { label: 'Pause', run: pauseWorkout }, finish],
  })
}
