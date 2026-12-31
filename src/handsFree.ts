import { logger, speechRecognition, state } from 'rapp'
import { answer, cancel, ignoreSession, messageOf, micBusy, mode, status, submit } from './assistant'
import { limit } from './limit'
import { currentSettings } from './settings'
import { speaking, stopSpeaking } from './speech'
import { translating } from './translate'

// Hands-free: when the app opens and after each answer the mic listens for a while. The name of a button
// on the lens presses it, and anything else is asked. It closes by itself, so talk nearby is not sent on.

const WINDOW_MS = 20_000
const CHECK_MS = 500
// a pause this long ends a button's name, or a question
const CHOICE_PAUSE_MS = 900
const QUESTION_PAUSE_MS = 2000
const MAX_FAILURES = 2
const START_LIMIT_MS = 8000
// said as all there is, this closes the mic; said last, it ends an answer or its voice
const STOP = /^(please )?stop( it| now| listening| talking)?( please)?$/i
const MUTE = /^(please )?(mute|(mute|turn off)( the)? (mic|microphone))( please)?$/i
const ENDS_WITH_STOP = /\bstop( it| now| talking)?( please)?[.!]*$/i

// true while hands-free wants the mic
export const menuOn = state(false)
export const menuHeard = state('')
// after Mute the mic opens only for Ask, until Unmute or the next start of the app
export const muted = state(false)

type Chooser = { matches: (text: string) => boolean; choose: (text: string) => void }
let buttons: Chooser = { matches: () => false, choose: () => {} }

let due = false
let until = 0
let opening = false
// the open session waits only for "Stop" while the model answers
let stopOnly = false
let failures = 0
let sessionId: string | undefined
let endedId: string | undefined
let pause: ReturnType<typeof setTimeout> | undefined
const segments = new Map<string, { revision: number; text: string }>()

export function setButtons(chooser: Chooser): void {
  buttons = chooser
}

export function initHandsFree(): void {
  speechRecognition.onResult(result => {
    adopt(result.sessionId)
    if (result.sessionId !== sessionId) return
    const seen = segments.get(result.segmentId)
    if (seen && seen.revision > result.revision) return
    failures = 0
    segments.set(result.segmentId, { revision: result.revision, text: result.text })
    const text = [...segments.values()].map(s => s.text).join(' ').trim()
    if (stopOnly) {
      // the mic also hears the phone read an answer that has the word in it
      if (ENDS_WITH_STOP.test(text) && !/\bstop/i.test(answer.get())) stopAnswer()
      return
    }
    if (!text || text === menuHeard.get()) return
    menuHeard.set(text)
    clearTimeout(pause)
    pause = setTimeout(take, buttons.matches(text) || STOP.test(bare(text)) || MUTE.test(bare(text)) ? CHOICE_PAUSE_MS : QUESTION_PAUSE_MS)
  })
  speechRecognition.onState(session => {
    adopt(session.sessionId)
    if (session.sessionId !== sessionId) return
    if (session.state === 'completed') menuHeard.get() ? take() : endSession()
    else if (session.state === 'cancelled') stopOnly ? endSession() : closeMenu()
  })
  speechRecognition.onError(error => {
    // it can fail before the start has answered; open() then does not take that session
    if (sessionId === undefined && opening && error.sessionId !== endedId) endedId = error.sessionId
    else if (error.sessionId !== sessionId) return
    endSession()
    // these only end one session: the next check opens another while the time lasts
    if (error.code === 'ASR_NO_SPEECH' || error.code === 'BUSY' || stopOnly) return
    logger.warn(`hands-free: ${error.code} ${error.message}`)
    failed()
  })
  mode.subscribe(now => {
    if (now === 'idle') {
      // The voice often still speaks when the answer is complete; the mic then opens after it.
      // After Stop or Cancel the user wants quiet.
      if (status.get() !== 'Stopped') openMenu()
    } else if (!answering()) closeMenu()
  })
  setInterval(() => void check(), CHECK_MS)
  openMenu()
}

// Listens as soon as the spoken answer, if any, has ended.
export function openMenu(): void {
  due = listensByItself()
}

function listensByItself(): boolean {
  return currentSettings().handsFree && !muted.get() && !translating.get()
}

export function mute(): void {
  muted.set(true)
  closeMenu()
}

export function unmute(): void {
  muted.set(false)
  openMenu()
}

export function closeMenu(): void {
  due = false
  endSession()
  menuOn.set(false)
}

// The next check opens the mic again, unless it keeps failing.
function failed(): void {
  if (++failures > MAX_FAILURES) closeMenu()
}

function answering(): boolean {
  return listensByItself() && (speaking.get() || ['thinking', 'answering'].includes(mode.get()))
}

function bare(text: string): string {
  return text.replace(/[.,!?]/g, '').trim()
}

function stopAnswer(): void {
  endSession()
  if (['thinking', 'answering'].includes(mode.get())) cancel()
  stopSpeaking()
}

function adopt(id: string): void {
  if (sessionId === undefined && opening && id !== endedId) sessionId = id
}

function endSession(): void {
  clearTimeout(pause)
  segments.clear()
  menuHeard.set('')
  if (sessionId === undefined) return
  drop(sessionId)
  sessionId = undefined
}

function drop(id: string): void {
  endedId = id
  ignoreSession(id)
  speechRecognition.cancel(id).catch(e => logger.warn(`hands-free cancel failed: ${messageOf(e)}`))
}

async function check(): Promise<void> {
  const forStop = answering()
  if (sessionId !== undefined && stopOnly !== forStop) endSession()
  if (forStop) {
    if (sessionId === undefined && !opening) await open(true)
    return
  }
  if (due) {
    due = false
    until = Date.now() + WINDOW_MS
    failures = 0
    menuOn.set(true)
  }
  if (!menuOn.get() || opening) return
  if (Date.now() > until && !menuHeard.get()) return closeMenu()
  if (sessionId === undefined) await open(false)
}

async function open(forStop: boolean): Promise<void> {
  opening = true
  stopOnly = forStop
  try {
    const caps = await limit(speechRecognition.capabilities(), START_LIMIT_MS)
    if (!caps.available) return forStop ? undefined : closeMenu()
    const session = await limit(speechRecognition.start({
      source: caps.sources.includes('glasses') ? 'glasses' : caps.defaultSource,
      language: currentSettings().language,
    }), START_LIMIT_MS, late => drop(late.sessionId))
    // a button was pressed while the mic was starting
    if (forStop ? !answering() : !menuOn.get()) drop(session.sessionId)
    else if (session.sessionId !== endedId) sessionId = session.sessionId
  } catch (e) {
    // the mic is still being let go: the next check tries again
    if (micBusy(e)) return
    logger.warn(`hands-free: ${messageOf(e)}`)
    if (!forStop) failed()
  } finally {
    opening = false
  }
}

function take(): void {
  const text = menuHeard.get()
  closeMenu()
  // its button went away with the open mic
  if (MUTE.test(bare(text))) mute()
  else if (buttons.matches(text)) buttons.choose(text)
  else if (!STOP.test(bare(text))) submit(text)
}
