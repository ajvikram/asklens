import { audioPlayback, files, logger, state } from 'rapp'
import { httpProblem } from './chat'
import { apiUrl, authHeaders, currentSettings } from './settings'

// Reads answers aloud through the phone, if the server makes speech (POST /audio/speech). The glasses
// have no speaker, and RayNeo's app plays on the iPhone's own speaker even with AirPods connected.

// one is written while the other plays
const FILES = ['answer-0.wav', 'answer-1.wav']
// for a sound file that does not say how many bytes make a second
const USUAL_RATE = 48_000
// the phone sometimes refuses the first try
const PLAY_RETRY_MS = 800
// long enough that the next piece is ready before this one has been said
const PIECE_CHARS = 120
const FIRST_CHARS = 20
const QUIET_WAIT_MS = 3000

// from asking for the voice until it has finished playing
export const speaking = state(false)
// true after the phone refused to play an answer, as it does while it is locked
export const voiceRefused = state(false)

// goes up with every new voice or stop, so a reply still being fetched for an old turn is never played
let turn = 0
let playing: string | undefined
let playEnded: () => void = () => {}
// the audio download still running, if any
let downloading: Promise<unknown> = Promise.resolve()

export type Voice = {
  add(text: string): void
  // resolves when everything has been heard, and rejects when the voice failed
  end(): Promise<void>
}

export function initSpeech(): void {
  audioPlayback.onState(event => {
    if (event.requestId === playing && !['queued', 'playing', 'paused'].includes(event.state)) playEnded()
  })
}

export function stopSpeaking(): void {
  turn++
  speaking.set(false)
  playEnded()
  if (playing === undefined) return
  audioPlayback.stop(playing).catch(e => logger.warn(`stop speaking failed: ${String(e)}`))
  playing = undefined
}

// Stops the voice and waits a moment for its download to end: the phone can refuse a request to a
// server that is still sending it sound.
export async function quiet(): Promise<void> {
  stopSpeaking()
  await Promise.race([downloading, new Promise(resolve => setTimeout(resolve, QUIET_WAIT_MS))])
}

// Says an answer while it is still being written: the first sentence as soon as it is there, then
// the rest in pieces, each made while the one before it plays.
export function startVoice(): Voice {
  stopSpeaking()
  const mine = turn
  voiceRefused.set(false)
  let unsaid = ''
  let ended = false
  let pieces = 0
  let making = false
  let played: Promise<void> = Promise.resolve()
  let written: () => void = () => {}
  const wholeAnswer = new Promise<void>(resolve => { written = resolve })

  const next = (): void => {
    if (making || mine !== turn) return
    const size = pieceSize(unsaid, pieces ? PIECE_CHARS : FIRST_CHARS, ended)
    const text = unsaid.slice(0, size).trim()
    unsaid = unsaid.slice(size)
    if (!text) return
    const file = FILES[pieces++ % FILES.length] as string
    making = true
    speaking.set(true)
    // the phone may refuse a second request while the answer is still coming in
    const clip = download(text).catch(async e => {
      if (ended) throw e
      await wholeAnswer
      if (mine !== turn) throw e
      return download(text)
    })
    downloading = clip.catch(() => {})
    void downloading.then(() => {
      making = false
      next()
    })
    const before = played
    played = clip.then(async audio => {
      await before
      if (mine === turn) await playClip(audio, file, mine)
    })
    played.catch(() => {})
  }

  const finish = async (): Promise<void> => {
    try {
      // next() adds to played while pieces are left
      for (let seen; seen !== played;) {
        seen = played
        await seen
        await downloading
      }
      if (mine === turn) speaking.set(false)
    } catch (e) {
      if (mine !== turn) return
      stopSpeaking()
      throw e
    }
  }

  return {
    add: text => {
      unsaid += text
      next()
    },
    end: () => {
      ended = true
      written()
      next()
      return finish()
    },
  }
}

// For what is not an answer. Without a voice the lens still shows it.
export function sayAloud(text: string): void {
  const voice = startVoice()
  voice.add(text)
  voice.end().catch(e => logger.warn(`voice failed: ${String(e)}`))
}

// How much of the text to say next: whole sentences, at least least characters when there are more.
function pieceSize(text: string, least: number, ended: boolean): number {
  for (const end of text.matchAll(/[.!?]["')\]]*\s+|\n+/g)) {
    const size = end.index + end[0].length
    if (size >= least) return size
  }
  return ended ? text.length : 0
}

async function download(input: string): Promise<Uint8Array> {
  const { voiceModel, voice } = currentSettings()
  const res = await fetch(apiUrl('/audio/speech'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ model: voiceModel, voice, input, response_format: 'wav' }),
  })
  if (res.status === 404) throw new Error('this server makes no speech')
  if (!res.ok) throw new Error(httpProblem(res.status, await res.text()))
  return new Uint8Array(await res.arrayBuffer())
}

// Some servers put filler before the format of their WAV files, so the format is looked for.
function secondsOf(audio: Uint8Array): number {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  let rate = 0
  // after RIFF, the file's size and WAVE come the parts, each a name of 4 bytes and a size
  for (let at = 12; at + 8 <= audio.byteLength;) {
    const name = String.fromCharCode(...audio.subarray(at, at + 4))
    const size = view.getUint32(at + 4, true)
    if (name === 'fmt ' && at + 20 <= audio.byteLength) rate = view.getUint32(at + 16, true)
    if (name === 'data') return Math.min(size, audio.byteLength - at - 8) / (rate || USUAL_RATE)
    at += 8 + size + (size % 2)
  }
  return audio.byteLength / (rate || USUAL_RATE)
}

// Resolves when the clip has been played, or was stopped.
async function playClip(audio: Uint8Array, file: string, mine: number): Promise<void> {
  await files.promises.writeFile(file, audio)
  if (mine !== turn) return
  const start = () => audioPlayback.playFile({ path: file, targets: ['phone'], conflict: 'interrupt', onTargetLoss: 'stopAll' })
  const over = new Promise<void>(resolve => { playEnded = resolve })
  const started = await start().catch(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, PLAY_RETRY_MS))
    return start().catch(e => {
      if (mine === turn) voiceRefused.set(true)
      throw e
    })
  })
  if (mine !== turn) {
    audioPlayback.stop(started.requestId).catch(e => logger.warn(`stop speaking failed: ${String(e)}`))
    return
  }
  playing = started.requestId
  // in case the player never says that it ended
  const seconds = secondsOf(audio)
  await Promise.race([over, new Promise<void>(resolve => setTimeout(resolve, (seconds + 2) * 1000))])
}
