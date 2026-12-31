import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skip, startApp, startServer, until, wait } from './harness.mjs'

const place = { latitude: 40, longitude: -74 }
const METER = 1 / 111_200
const page = app => app.workout.workoutPage.get()

async function start(sport = 'Walk', saved = {}) {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false, weather: false, ...saved }, { place })
  app.workout.startWorkout(sport)
  await until('the GPS', () => app.phone.watch)
  return { app, server }
}

let at = 0
// Goes on for some seconds, north or, with a turn, east; more is added to each position.
async function go(app, seconds, speed, { east = false, more = {}, from = at } = {}) {
  at = from
  for (let i = 0; i < seconds; i++) {
    if (i || from) at += speed
    app.phone.watch.onUpdate.fire({ latitude: place.latitude + (east ? 0 : at * METER), longitude: place.longitude + (east ? at * METER / Math.cos(40 * Math.PI / 180) : 0), accuracyMeters: 5, altitudeMeters: null, ...more })
    skip(0.9)
    await wait(0.1)
  }
}

const meters = app => Number(page(app).text.split(' ')[0]) * 1000

test('a walk shows distance, time, pace and the trail', async () => {
  const { app } = await start('Walk', { language: 'en-GB' })
  assert.equal(app.lens.header.get(), 'Walk')
  assert.match(app.lens.hint.get(), /Looking for your position/)
  assert.equal(app.lens.mapShown.get(), false)
  await go(app, 200, 1.5, { from: 0 })
  assert.ok(Math.abs(meters(app) - 290) <= 20, app.lens.shown.get())
  assert.match(app.lens.shown.get(), /^0\.\d\d km\n3:\d\d$/)
  assert.match(app.lens.hint.get(), /^1[01]:\d\d a km now\n1[012]:\d\d a km average$/)
  assert.equal(app.lens.mapShown.get(), true)
  assert.equal(app.lens.textWidth.get(), 540 - 16 - 190)
  const [trail, [x, y]] = app.drawMap()
  assert.ok(trail.length > 20)
  assert.ok(trail.every(([x, y]) => x >= 0 && x <= 190 && y >= 0 && y <= 138), 'all of it is on the map')
  assert.ok(y > trail.at(-1)[1], 'it began behind the wearer')
  assert.ok(Math.abs(x - trail.at(-1)[0]) < 1)
})

test('standing still, vague and wrong positions add nothing', async () => {
  const { app } = await start('Walk', { language: 'de-DE' })
  await go(app, 40, 0, { from: 0 })
  assert.equal(meters(app), 0)
  await go(app, 5, 0, { more: { latitude: 41 } , from: 0 })
  await go(app, 5, 0, { from: 0 })
  assert.equal(meters(app), 0, 'a jump of 100 km')
  await go(app, 10, 5, { more: { accuracyMeters: 90 }, from: 0 })
  assert.equal(meters(app), 0, 'vague')
})

test('a pause does not count, and Finish keeps the numbers until Close', async () => {
  const { app } = await start('Run', { language: 'en-GB' })
  await go(app, 60, 3, { from: 0 })
  app.press('Pause')
  const before = page(app).text
  assert.equal(app.phone.watch, undefined, 'the GPS is off')
  assert.equal(app.lens.header.get(), 'Run, paused')
  skip(300)
  await wait(2)
  assert.equal(page(app).text, before)
  app.press('Go on')
  await until('the GPS', () => app.phone.watch)
  await go(app, 3, 0, { from: 900 })
  assert.ok(Math.abs(meters(app) - parseFloat(before) * 1000) < 11, 'the way during the pause')
  app.press('Finish')
  assert.equal(app.lens.header.get(), 'Run finished')
  assert.deepEqual(app.buttons(), ['Close', 'Go on'])
  assert.equal(app.phone.watch, undefined)
  await wait(1)
  app.press('Close')
  assert.ok(app.lens.homeHeight.get() > 0)
  assert.equal(app.lens.mapShown.get(), false)
})

test('a finished workout leaves by itself, a running one does not', async () => {
  const { app } = await start()
  skip(3600)
  await wait(3)
  assert.ok(page(app))
  app.press('Finish')
  skip(605)
  await until('the home screen', () => app.lens.homeHeight.get() > 0, 5)
})

test('a ride in miles, with each mile read aloud', async () => {
  const { app } = await start('Ride', { speakAnswers: true })
  await until('the start', () => app.phone.played === 1)
  await until('quiet', () => !app.speaking.get())
  await go(app, 200, 9, { from: 0 })
  assert.match(app.lens.hint.get(), /^(19|20|21) mph now\n(19|20|21) mph average$/)
  assert.match(app.lens.shown.get(), /^1\.\d\d miles/)
  await until('the first mile', () => app.phone.played >= 2)
})

test('a hike shows the climb', async () => {
  const { app } = await start('Hike', { language: 'fr-FR' })
  for (let up = 0; up <= 60; up += 1) await go(app, 1, 1, { more: { altitudeMeters: 100 + up }, from: at })
  assert.match(app.lens.hint.get(), /[345]\d m climbed/)
})

test('lost and refused positions are told, and a silent GPS is started again', async () => {
  const { app } = await start()
  await go(app, 3, 1, { from: 0 })
  const first = app.phone.watch
  skip(10)
  await until('the loss', () => /No GPS\. Keep the RayNeo app open/.test(app.lens.hint.get()), 5)
  await until('a new start', () => app.phone.watch && app.phone.watch !== first, 20)
  await go(app, 2, 1)
  await wait(1.5)
  assert.doesNotMatch(app.lens.hint.get(), /No GPS/)
  app.press('Finish')
  await wait(1)
  app.press('Close')
  app.phone.place = undefined
  app.workout.startWorkout('Run')
  await until('the reason', () => /Allow location/.test(app.lens.hint.get()), 5)
})

test('a question during a workout, and Back to it', async () => {
  const { app, server } = await start()
  await wait(1)
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('How far is a marathon?')
  await wait(1)
  app.press('Send')
  await until('the answer', () => app.assistant.hasHistory.get())
  assert.equal(server.asked.length, 1)
  assert.equal(app.lens.shown.get(), 'Hello there.')
  assert.equal(app.lens.mapShown.get(), false)
  await wait(1)
  app.press('Back')
  assert.deepEqual(app.buttons(), ['Ask', 'Pause', 'Finish'])
})

test('workouts by voice', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false, weather: false }, { place })
  const say = text => (app.assistant.submit(text), app.assistant.answer.get())
  for (const [text, sport] of [['Start a run.', 'Run'], ["I'm going for a walk", 'Walk'], ['track my hike', 'Hike'], ["Let's go for a bike ride", 'Ride'], ['start running', 'Run'], ['start a cycling workout', 'Ride']]) {
    say(text)
    assert.equal(page(app)?.title, sport, text)
    assert.match(say('start a walk'), /still going on/)
    say('go home')
    say('pause the workout')
    assert.equal(page(app).title, `${sport}, paused`)
    say('resume my workout')
    assert.equal(page(app).title, sport)
    say('finish my workout')
    assert.equal(page(app).title, `${sport} finished`)
  }
  assert.match(say('Start a workout'), /Start a walk/)
  assert.equal(server.asked.length, 0)
  app.press('Back')
  await wait(1)
  app.press('Close')
  for (const text of ['Is it good to go for a run every day?', 'pause the run', 'finish the hike']) {
    const before = server.asked.length
    say(text)
    await until('the model', () => server.asked.length === before + 1)
    await until('the answer', () => app.assistant.mode.get() === 'idle')
  }
})

test('the translation covers a workout, which goes on behind it', async () => {
  const { app } = await start()
  app.translate.openTranslate('es-ES')
  assert.equal(app.buttons().at(-1), 'Close')
  await go(app, 30, 1.5, { from: 0 })
  assert.equal(app.lens.mapShown.get(), false)
  app.press('Close')
  assert.equal(app.lens.header.get(), 'Walk')
  assert.ok(meters(app) > 0)
  assert.equal(app.lens.mapShown.get(), true)
})

test('the workout is still there on a new lens page', async () => {
  const { app } = await start()
  await go(app, 30, 1.5, { from: 0 })
  app.show('glasses', false)
  await until('a new page', () => app.phone.lenses === 2)
  assert.equal(app.lens.header.get(), 'Walk')
  assert.equal(app.lens.mapShown.get(), true)
})
