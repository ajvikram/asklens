import { audioPlayback, files, logger, state, storage } from 'rapp'
import { messageOf, setCommand } from './assistant'
import { beeps } from './beep'
import { duration, spoken } from './duration'
import { speaking } from './speech'
import { translateCommand } from './translate'
import { initWeather, warningsText, weatherSentence } from './weather'
import { workoutCommand } from './workout'

// What the home screen shows besides the clock: timers and a to-do list. They live on the phone and work
// by voice, in English, without asking the model.

type Timer = { endsAt: number; length: string }

const TIMERS_KEY = 'timers'
const TODO_KEY = 'todo'
const TICK_MS = 1000
const LONGEST_MS = 24 * 60 * 60_000
// a finished timer stays on the lens this long
const ALARM_MS = 2 * 60_000
// one that ended while the app was closed is still worth a word for this long
const MISSED_MS = 60 * 60_000
const BEEP_FILE = 'timer.wav'

const TIMER = /^(?:(set|start|make|create) )?(?:(?:an?|another|the|my) )?(?:(.+?) )?timer(?: (?:for |of |to )?(.+))?$/i
const TIMER_OFF = /^(?:cancel|stop|clear|delete|remove|turn off) (?:all )?(?:the |my )?timers?$/i
const TIMER_LEFT = /^(?:how (?:much time|long) (?:is |do i have )?left.*|(?:show|check) (?:me )?(?:the |my )?timers?)$/i
const LIST = '(?:to[- ]?do |shopping |grocery )?list'
const ADD = new RegExp(`^(?:add|put) (.+) (?:to|on|onto|in) (?:my |the )?${LIST}$`, 'i')
const DONE = new RegExp(`^(?:remove|delete|take|cross|check|tick) (?:off )?(.+?) (?:off )?(?:from|off|on|of) (?:my |the )?${LIST}$`, 'i')
const CLEAR = new RegExp(`^(?:clear|empty|delete) (?:my |the )?${LIST}$`, 'i')
const SHOW = new RegExp(`^(?:(?:what(?:'s|’s| is) on|show|read|open) (?:me )?)?(?:my |the )?${LIST}$`, 'i')
const WEATHER = /^(?:(?:what|how)(?:'s|’s| is) (?:the )?|(?:show|tell) (?:me )?(?:the )?|the )?weather(?: (?:like|today|now|right now|outside|here))*$/i
const WARNINGS = /^(?:(?:(?:are|is) there|show|read|what are) )?(?:me )?(?:any |the )?(?:weather|storm) (?:warnings?|alerts?)$/i
const HOME = /^(?:(?:show|open|go to|go) (?:me )?)?(?:my |the )?(?:dashboard|home|home screen)$/i

export const timersLine = state('')
export const todoLine = state('')
// a timer that just ended, or an urgent weather warning
export const alarm = state('')

let timers: Timer[] = []
let todo: string[] = []
let alarmEndsAt = 0

export async function initHome(): Promise<void> {
  setCommand(run)
  try {
    const [savedTimers, savedTodo] = await Promise.all([storage.get(TIMERS_KEY), storage.get(TODO_KEY)])
    // what was said while these were loading is newer
    if (Array.isArray(savedTimers)) timers = [...(savedTimers as Timer[]).filter(t => Date.now() - t.endsAt < MISSED_MS), ...timers]
    if (Array.isArray(savedTodo)) todo = [...savedTodo as string[], ...todo]
  } catch (e) {
    logger.warn(`home: ${messageOf(e)}`)
  }
  showTodo()
  tick()
  setInterval(tick, TICK_MS)
  initWeather(ring)
}

export function dismissAlarm(): void {
  alarm.set('')
}

function save(key: string, value: Timer[] | string[]): void {
  storage.set(key, value).catch(e => logger.warn(`saving ${key} failed: ${messageOf(e)}`))
}

// The answer to a command, '' to go to the home screen, what to do there, or undefined when it is a question
// for the model.
function run(text: string): string | (() => void) | undefined {
  const said = text.trim().replace(/[.,!?]+(?=\s|$)/g, '').replace(/^(please|can you|could you) /i, '').replace(/ please$/i, '')
  if (HOME.test(said)) return ''
  if (WEATHER.test(said)) return weatherSentence() || undefined
  if (WARNINGS.test(said)) return warningsText()
  if (TIMER_OFF.test(said)) return cancelTimers()
  if (TIMER_LEFT.test(said)) return timers.length ? timersLine.get() : 'No timer is running.'
  const timer = TIMER.exec(said)
  if (timer) return startTimer(timer[2] ?? timer[3] ?? '', timer[1] !== undefined)
  if (CLEAR.test(said)) return clearTodo()
  const [, added] = ADD.exec(said) ?? []
  if (added) return addTodo(added)
  const [, done] = DONE.exec(said) ?? []
  if (done) return removeTodo(done)
  if (SHOW.test(said)) return todo.length ? todo.map((item, i) => `${i + 1}. ${item}`).join('\n') : 'Your list is empty.'
  return translateCommand(said) ?? workoutCommand(said)
}

function startTimer(length: string, asked: boolean): string | undefined {
  const ms = duration(length)
  if (ms === undefined) return asked ? 'For how long? Say "Set a timer for 5 minutes".' : undefined
  if (ms > LONGEST_MS) return 'A timer can run for up to 24 hours.'
  timers = [...timers, { endsAt: Date.now() + ms, length: spoken(ms) }].sort((a, b) => a.endsAt - b.endsAt)
  save(TIMERS_KEY, timers)
  tick()
  return `Timer set for ${spoken(ms)}.`
}

function cancelTimers(): string {
  const count = timers.length
  dismissAlarm()
  timers = []
  save(TIMERS_KEY, timers)
  tick()
  return count ? `${count === 1 ? 'Timer' : `${count} timers`} cancelled.` : 'No timer is running.'
}

function tick(): void {
  const now = Date.now()
  const over = timers.filter(t => t.endsAt <= now)
  if (over.length) {
    timers = timers.filter(t => t.endsAt > now)
    save(TIMERS_KEY, timers)
    ring(`Time's up: ${over.map(t => t.length).join(', ')}`)
  } else if (alarm.get() && now > alarmEndsAt) dismissAlarm()
  timersLine.set(timers.length ? `Timer: ${timers.map(t => left(t.endsAt - now)).join(', ')}` : '')
}

// Shows a text until OK, or for a while. One that is still there stays in front of it.
function ring(text: string): void {
  alarm.set([alarm.get(), text].filter(Boolean).join('. '))
  alarmEndsAt = Date.now() + ALARM_MS
  void beep()
}

// Seconds only at the end, so the lens is not redrawn every second for an hour.
function left(ms: number): string {
  const seconds = Math.ceil(ms / 1000)
  if (seconds <= 60) return `${seconds} s`
  const minutes = Math.ceil(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

async function beep(): Promise<void> {
  // it would cut the voice off
  if (speaking.get()) return
  try {
    await files.promises.writeFile(BEEP_FILE, beeps())
    await audioPlayback.playFile({ path: BEEP_FILE, targets: ['phone'], conflict: 'interrupt', onTargetLoss: 'stopAll' })
  } catch (e) {
    logger.warn(`alarm sound failed: ${messageOf(e)}`)
  }
}

function changeTodo(next: string[]): void {
  todo = next
  save(TODO_KEY, todo)
  showTodo()
}

function showTodo(): void {
  todoLine.set(todo.join(', '))
}

function addTodo(item: string): string {
  if (!todo.some(known => known.toLowerCase() === item.toLowerCase())) changeTodo([...todo, item])
  return `On your list: ${todo.join(', ')}.`
}

function removeTodo(item: string): string {
  const named = item.toLowerCase().replace(/^(?:the|my) /, '')
  const at = Math.max(todo.findIndex(known => known.toLowerCase() === named), todo.findIndex((_, i) => named === `${i + 1}` || named === `number ${i + 1}`))
  if (at < 0) return todo.length ? `"${item}" is not on your list: ${todo.join(', ')}.` : 'Your list is empty.'
  const gone = todo[at]
  changeTodo(todo.filter((_, i) => i !== at))
  return `Done: ${gone}.${todo.length ? ` Still to do: ${todo.join(', ')}.` : ' Your list is empty.'}`
}

function clearTodo(): string {
  if (!todo.length) return 'Your list is empty.'
  const gone = todo.join(', ')
  changeTodo([])
  return `Cleared: ${gone}.`
}
