import { logger, speechRecognition, state } from 'rapp'
import { ChatError, streamChat, type ChatMessage, type ChatStream } from './chat'
import { limit } from './limit'
import { currentSettings, loadSettings, validateSettings } from './settings'
import { initSpeech, quiet, startVoice, stopSpeaking, type Voice } from './speech'

type Phase = 'idle' | 'starting' | 'listening' | 'thinking' | 'answering'

// Last four exchanges: enough for follow-up questions without the prompt growing forever.
const HISTORY_LIMIT = 8
// finish() can hang for about 20 s and then fail, while the live words are already complete; past this
// wait the live words are used instead.
const FINISH_WAIT_MS = 4000
// After such a hang the phone still holds the mic, so a new start() fails with BUSY until it lets go.
const BUSY_WAIT_MS = 25_000
const BUSY_RETRY_MS = 500
const START_LIMIT_MS = 8000
// this often in one question the phone's speech recognition may fail before the user is told
const MAX_DROPPED = 3
// The crown can deliver one push as two presses.
const PRESS_GAP_MS = 400
// Hands-free sends the question after a pause this long.
const PAUSE_MS = 2000
// This long after an answer left the lens by itself, a question still belongs to that conversation.
const FOLLOW_UP_MS = 10 * 60_000

export const status = state('Ready')
// the Phase, for screens that offer different buttons at each step
export const mode = state('idle')
export const hasHistory = state(false)
export const question = state('')
export const answer = state('')
// an answer that is there all at once is read from its start; the others follow their words
export const fromTop = state(false)
// why the last question failed
export const problem = state('')

let phase: Phase = 'idle'
let history: ChatMessage[] = []
// when the lens went back to the start screen by itself
let leftAt = 0
let sessionId: string | undefined
let endedId: string | undefined
let lastPress = 0
let chat: ChatStream | undefined
let pause: ReturnType<typeof setTimeout> | undefined
let dropped = 0
let busyUntil = 0
// the glasses lost the phone and came back, and the mic has not worked since
let micInDoubt = false
// goes up with every question and every Stop, so a step that was still waiting knows it is over
let turn = 0
// answers what needs no model: a text, '' for the home screen, something to do there, or undefined to ask the model
let command: (text: string) => string | (() => void) | undefined = () => undefined
// a session that failed before its start had answered
const early = new Map<string, { code: string; message: string }>()
const segments = new Map<string, { revision: number; text: string }>()

const MIC_GONE = 'The glasses came back without their mic. Close AskLens on the phone and open it again.'
const SPEECH_DOWN = "RayNeo's speech recognition is not answering. Check the phone's internet and try again."
// what the phone answers while another session is still letting go of the mic
const MIC_NOT_YET = new Set(['BUSY', 'UNAVAILABLE', 'ASR_FAILED', 'SOURCE_UNAVAILABLE', 'TIMEOUT'])
// counts only when it is all that was said
const NEW_CHAT = /^((start a )?new chat|start over)$/i

export function setCommand(run: typeof command): void {
  command = run
}

export async function initAssistant(): Promise<void> {
  await loadSettings()
  initSpeech()
  speechRecognition.onResult(result => {
    adoptSession(result.sessionId)
    if (result.sessionId !== sessionId) return
    const seen = segments.get(result.segmentId)
    if (seen && seen.revision > result.revision) return
    segments.set(result.segmentId, { revision: result.revision, text: result.text })
    question.set([...segments.values()].map(s => s.text).join(' '))
    waitForPause(result.sessionId)
  })
  speechRecognition.onState(session => {
    if (phase === 'starting' && ['completed', 'cancelled'].includes(session.state)) early.set(session.sessionId, { code: 'ASR_FAILED', message: 'Speech recognition stopped' })
    adoptSession(session.sessionId)
    if (session.sessionId !== sessionId) return
    if (session.state === 'completed') finishListening().catch(fail)
    else if (session.state === 'cancelled' && phase === 'listening') fail('Listening stopped')
  })
  speechRecognition.onError(error => {
    if (phase === 'starting') early.set(error.sessionId, error)
    // after Send, finishListening owns the outcome and falls back to the live words
    if (error.sessionId !== sessionId || phase !== 'listening') return
    const heard = question.get().trim()
    if (heard && error.code !== 'BUSY') {
      dropSession()
      setPhase('thinking', 'Recognizing')
      handle(heard).catch(fail)
      return
    }
    if (MIC_NOT_YET.has(error.code) && listenAgain(error.code)) return
    fail(error.code === 'ASR_NO_SPEECH' ? "Didn't catch that" : error, 'Speech')
  })
}

// The phone's speech recognition sometimes drops a session or is still busy with the last one, which
// shows only after the start. False when that went on for too long.
function listenAgain(code: string): boolean {
  if (code === 'BUSY' ? Date.now() >= busyUntil : ++dropped > MAX_DROPPED) return false
  dropSession()
  setPhase('starting', code === 'BUSY' ? 'Mic busy, waiting' : 'Starting again')
  const mine = turn
  setTimeout(() => void listen(mine), BUSY_RETRY_MS)
  return true
}

// Events can arrive before start() resolves with the session id, or late from the previous session.
function adoptSession(id: string): void {
  if (sessionId === undefined && phase === 'starting' && id !== endedId) sessionId = id
}

// A hands-free session that ended, so its late events are not taken for the next question.
export function ignoreSession(id: string): void {
  endedId = id
}

function waitForPause(id: string): void {
  clearTimeout(pause)
  if (currentSettings().handsFree) pause = setTimeout(() => sendAfterPause(id), PAUSE_MS)
}

function sendAfterPause(id: string): void {
  if (phase === 'listening' && id === sessionId && question.get().trim()) finishListening().catch(fail)
}

function cancelSpeech(id: string): void {
  speechRecognition.cancel(id).catch(e => logger.warn(`speech cancel failed: ${messageOf(e)}`))
}

function dropSession(): void {
  if (sessionId === undefined) return
  cancelSpeech(sessionId)
  endedId = sessionId
  sessionId = undefined
}

// One button drives the whole turn: Ask, Send, Stop.
export function press(): void {
  const now = Date.now()
  if (now - lastPress < PRESS_GAP_MS) return
  lastPress = now
  if (phase === 'listening') finishListening().catch(fail)
  else if (phase === 'idle') startListening().catch(fail)
  else cancel()
}

export function cancel(): void {
  if (phase === 'idle') return
  if (chat) return chat.cancel()
  // the question has not gone out yet, so there are only the steps towards it to end
  turn++
  dropSession()
  setPhase('idle', 'Stopped')
}

// On real glasses the mic often stays away after a lost link, until the app is opened again.
export function linkCameBack(): void {
  micInDoubt = true
}

// Takes an old answer off the lens. A question soon after still follows on from it.
export function leaveAnswer(): void {
  if (phase !== 'idle') return
  if (hasHistory.get()) leftAt = Date.now()
  hasHistory.set(false)
  question.set('')
  answer.set('')
  problem.set('')
  status.set('Ready')
}

export function clearConversation(): void {
  turn++
  chat?.cancel()
  stopSpeaking()
  dropSession()
  history = []
  hasHistory.set(false)
  question.set('')
  answer.set('')
  problem.set('')
  setPhase('idle', 'Ready')
}

async function startListening(): Promise<void> {
  const problem = validateSettings(currentSettings())
  if (problem) return fail(`Set up in phone app: ${problem}`)
  stopSpeaking()
  turn++
  fromTop.set(false)
  setPhase('starting', 'Starting mic')
  busyUntil = Date.now() + BUSY_WAIT_MS
  dropped = 0
  await listen(turn)
}

// Still waiting for the mic for this question, neither cancelled nor asked anew.
const waiting = (mine: number) => mine === turn && phase === 'starting'

async function listen(mine: number): Promise<void> {
  try {
    await openMic(mine)
  } catch (e) {
    if (mine === turn) fail(e)
  }
}

async function openMic(mine: number): Promise<void> {
  if (!waiting(mine)) return
  const caps = await limit(speechRecognition.capabilities(), START_LIMIT_MS)
  if (!waiting(mine)) return
  if (!caps.available) return fail(micInDoubt ? MIC_GONE : 'Speech recognition is unavailable')

  segments.clear()
  question.set('')
  early.clear()
  const session = await openSession(mine, {
    source: caps.sources.includes('glasses') ? 'glasses' : caps.defaultSource,
    language: currentSettings().language,
  })
  if (!session) return
  sessionId = session.sessionId
  const lost = early.get(session.sessionId)
  if (lost) {
    if (MIC_NOT_YET.has(lost.code) && listenAgain(lost.code)) return
    return fail(lost, 'Speech')
  }
  micInDoubt = false
  setPhase('listening', 'Listening')
  // words can come before the start has answered
  if (question.get()) waitForPause(session.sessionId)
}

// Waits while the mic is still held from an earlier question. Returns undefined once cancelled.
async function openSession(mine: number, options: Parameters<typeof speechRecognition.start>[0]) {
  while (waiting(mine)) {
    try {
      const session = await limit(speechRecognition.start(options), START_LIMIT_MS, late => cancelSpeech(late.sessionId))
      if (waiting(mine)) return session
      cancelSpeech(session.sessionId)
    } catch (e) {
      if (!waiting(mine)) return undefined
      if (!(MIC_NOT_YET.has(codeOf(e) ?? '') || micBusy(e)) || Date.now() >= busyUntil) throw e
      status.set('Mic busy, waiting')
      await new Promise<void>(resolve => setTimeout(resolve, BUSY_RETRY_MS))
    }
  }
  return undefined
}

async function finishListening(): Promise<void> {
  if (phase !== 'listening' || sessionId === undefined) return
  const id = sessionId
  const mine = turn
  setPhase('thinking', 'Recognizing')
  const heard = question.get().trim()
  let text = heard
  let failure: unknown
  try {
    text = (await finishWithin(id, FINISH_WAIT_MS)).trim() || heard
  } catch (e) {
    failure = e
    logger.warn(`speech finish failed: ${messageOf(e)}`)
  }
  // Stop or New was pressed while recognizing, and the next question may have begun
  if (mine !== turn) return
  endedId = id
  sessionId = undefined
  // with words on the lens already, those are used
  if (failure && !text) {
    const code = codeOf(failure) ?? ''
    return fail(['ASR_NO_SPEECH', 'HOST_ERROR'].includes(code) ? "Didn't catch that" : failure, 'Speech')
  }
  if (!text) return fail("Didn't catch that")
  await handle(text)
}

// Words that hands-free heard while nothing else was going on.
export function submit(text: string): void {
  if (phase !== 'idle') return
  const problem = validateSettings(currentSettings())
  if (problem) return fail(`Set up in phone app: ${problem}`)
  turn++
  fromTop.set(false)
  handle(text).catch(fail)
}

async function handle(text: string): Promise<void> {
  if (NEW_CHAT.test(text.replace(/[.,!?]/g, '').trim())) return clearConversation()
  question.set(text)
  const reply = command(text)
  if (reply === undefined) return ask(text)
  // hands-free opens the mic again when an answer is complete
  answer.set('')
  setPhase('thinking', 'Ready')
  fromTop.set(true)
  answer.set(typeof reply === 'string' ? reply : '')
  setPhase('idle', 'Ready')
  if (!reply) return leaveAnswer()
  if (typeof reply === 'function') {
    leaveAnswer()
    return reply()
  }
  if (!currentSettings().speakAnswers) return
  const voice = startVoice()
  voice.add(reply)
  endVoice(voice)
}

function endVoice(voice: Voice): void {
  voice.end().catch(e => {
    logger.warn(`voice failed: ${messageOf(e)}`)
    if (phase === 'idle') status.set(`No voice: ${messageOf(e)}`)
  })
}

function finishWithin(id: string, ms: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const finished = speechRecognition.finish(id).then(session => session.text)
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ChatError('ASR_NO_SPEECH', 'speech finish timed out'))
      cancelSpeech(id)
    }, ms)
  })
  // the losing promise may still reject later; that outcome no longer matters
  finished.catch(() => {})
  return Promise.race([finished, timedOut]).finally(() => clearTimeout(timer))
}

async function ask(text: string): Promise<void> {
  const mine = turn
  answer.set('')
  setPhase('thinking', 'Thinking')
  await quiet()
  if (mine !== turn) return
  const settings = currentSettings()
  if (!hasHistory.get() && Date.now() - leftAt > FOLLOW_UP_MS) history = []
  const asked: ChatMessage[] = [...history, { role: 'user' as const, content: text }].slice(-HISTORY_LIMIT)
  const messages: ChatMessage[] = settings.systemPrompt ? [{ role: 'system', content: settings.systemPrompt }, ...asked] : asked
  const voice = settings.speakAnswers ? startVoice() : undefined
  const stream = streamChat(settings, messages, delta => {
    if (mine !== turn) return
    if (phase === 'thinking') setPhase('answering', settings.model || 'Answering')
    answer.set(answer.get() + delta)
    voice?.add(delta)
  })
  chat = stream
  try {
    const reply = await stream.done
    if (mine !== turn) return
    history = [...asked, { role: 'assistant', content: reply }]
    hasHistory.set(true)
    setPhase('idle', 'Ready')
    if (voice) endVoice(voice)
  } catch (e) {
    if (mine !== turn) return
    stopSpeaking()
    fail(e, 'LLM')
  } finally {
    if (chat === stream) chat = undefined
  }
}

function setPhase(next: Phase, message: string): void {
  phase = next
  if (next !== 'idle') problem.set('')
  status.set(message)
  mode.set(next)
}

function fail(reason: unknown, stage?: string): void {
  dropSession()
  const code = codeOf(reason)
  if (code === 'CANCELLED') return setPhase('idle', 'Stopped')
  const detail = messageOf(reason)
  logger.error(`${stage ?? 'app'}: ${detail}`)
  const message = code === 'NETWORK_ERROR' ? "Can't reach the server. Is it running, and is the VPN on?"
    : micInDoubt && MIC_NOT_YET.has(code ?? '') ? MIC_GONE
    : code === 'ASR_FAILED' ? SPEECH_DOWN
    : stage ? `${stage}: ${detail}` : detail
  problem.set(message)
  setPhase('idle', message)
}

export function codeOf(reason: unknown): string | undefined {
  if (reason && typeof reason === 'object' && 'code' in reason && typeof reason.code === 'string') return reason.code
  return undefined
}

// Another session still has the mic. The phone says so in more than one way.
export function micBusy(reason: unknown): boolean {
  return codeOf(reason) === 'BUSY' || /^BUSY|already has a capture/.test(messageOf(reason))
}

export function messageOf(reason: unknown): string {
  if (typeof reason === 'string') return reason
  if (reason instanceof Error) return reason.message
  // the phone's errors are plain objects with a code and, sometimes, a message
  if (reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string') {
    return [codeOf(reason), reason.message].filter(Boolean).join(': ')
  }
  return codeOf(reason) ?? String(reason)
}
