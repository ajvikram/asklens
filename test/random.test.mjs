import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { startApp, startServer, until, wait } from './harness.mjs'

// Presses and says things at random while the phone, the network and the server misbehave. Whatever
// happened, a plain question must work once they behave again.
const SEEDS = Number(process.env.SEEDS ?? 6)
const STEPS = 60
const WORDS = ['ask', 'stop', 'mute', 'new chat', 'cancel', 'next', 'What is the capital of France?', 'send', 'Set a timer for 20 seconds', 'cancel the timer', 'Add milk to my list', 'Remove milk from my list', 'go home', 'okay', 'Translate French', 'Pause', 'Go on', 'Close', 'Start a run', 'Finish', 'Back']

const at = hours => new Date(Date.now() + hours * 3_600_000).toISOString()
const tornado = { event: 'Tornado Warning', status: 'Actual', messageType: 'Alert', description: '', effective: at(-1), expires: at(1) }

function dice(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
}

describe('random use', { concurrency: SEEDS }, () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    test(`seed ${seed}`, async () => {
      const random = dice(seed)
      const pick = list => list[Math.floor(random() * list.length)]
      let broken = false
      const server = await startServer({ reply: () => broken ? { status: 500, body: 'broken' } : pick([['Paris.'], ['It is ', null], ['It is Paris. ', 'It lies on the Seine. ', 'It is large.']]), alerts: () => broken ? 500 : pick([[], [tornado]]) })
      const app = await startApp(server.url, { speakAnswers: random() < 0.5, darkLens: random() < 0.5 }, { place: random() < 0.5 ? { latitude: 40.7128, longitude: -74.006 } : undefined })
      app.phone.random = random
      for (let step = 0; step < STEPS; step++) {
        const roll = random()
        if (roll < 0.4) app.lens.tap(Math.floor(random() * Math.max(1, app.buttons().length)))
        else if (roll < 0.8) app.say(pick(WORDS))
        else if (roll < 0.85) app.phone.silent = !app.phone.silent
        else if (roll < 0.9) app.phone.locked = !app.phone.locked
        else if (roll < 0.93) broken = !broken
        else if (roll < 0.96) app.phone.flaky = app.phone.flaky ? 0 : 0.3
        else if (roll < 0.98) {
          app.show('glasses', false)
          app.phone.refusesLens = random() < 0.5
        } else app.phone.server = app.phone.server === server.url ? 'http://127.0.0.1:1' : server.url
        app.phone.watch?.onUpdate.fire({ latitude: 40.7 + random() / 1000, longitude: -74, accuracyMeters: 5, altitudeMeters: random() * 9 })
        await wait(random() * random() * 5)
      }
      broken = app.phone.silent = app.phone.locked = app.phone.refusesLens = false
      app.phone.flaky = 0
      app.phone.server = server.url
      await wait(60)
      assert.equal(app.assistant.mode.get(), 'idle')
      assert.equal(app.phone.mic, undefined, 'the mic is closed')
      assert.equal(app.speaking.get(), false)
      assert.equal(app.appContext.isSceneVisible('glasses'), true)
      // a dark lens takes the first press for itself
      if (app.lens.light.get() === 0) {
        app.press('Ask')
        await wait(1)
      }
      if (app.translate.translating.get()) app.press('Close')
      await wait(1)
      app.press('Ask')
      await until('listening', () => app.assistant.mode.get() === 'listening')
      app.say(`Last question ${seed}`)
      await until('the last question', () => server.asked.at(-1)?.messages.at(-1).content === `Last question ${seed}`)
      await until('its answer', () => app.assistant.mode.get() === 'idle' && app.assistant.answer.get())
    })
  }
})
