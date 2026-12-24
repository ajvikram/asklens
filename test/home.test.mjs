import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skip, startApp, startServer, until, wait } from './harness.mjs'

const place = { latitude: 40.712776, longitude: -74.005974 }

// Says a command into the open mic and waits for its answer.
async function tell(app, text) {
  await until('an open mic', () => app.menuOn.get() && app.phone.mic)
  let done = false
  const stop = app.assistant.mode.subscribe(mode => { done ||= mode === 'idle' })
  app.say(text)
  await until(`an answer to "${text}"`, () => done)
  stop()
  return app.assistant.answer.get()
}

test('durations as people say them', async () => {
  const { duration, spoken } = await startApp('')
  const known = {
    '5 minutes': 300, 'five minutes': 300, '5-minute': 300, 'an hour': 3600, hour: 3600, 'half an hour': 1800, 'an hour and a half': 5400,
    'one and a half minutes': 90, '2.5 hours': 9000, 'twenty five minutes': 1500, 'forty-five seconds': 45, '1 hour 20 minutes': 4800, 'one hour and ten minutes': 4200, '90 secs': 90,
  }
  for (const [text, seconds] of Object.entries(known)) assert.equal(duration(text), seconds * 1000, text)
  for (const text of ['', 'pasta', '5', 'minutes ago', 'zero minutes', 'five minutes for pasta', 'twenty twenty minutes', 'ten five minutes']) assert.equal(duration(text), undefined, text)
  assert.equal(spoken(5_400_000), '1 hour 30 minutes')
  assert.equal(spoken(61_000), '1 minute 1 second')
})

test('the home screen has the weather for about where the phone is', async () => {
  const server = await startServer()
  const app = await startApp(server.url, {}, { place })
  assert.ok(app.lens.homeHeight.get() > 0)
  await until('the weather', () => app.weather.get())
  assert.equal(app.weather.get(), '62° rain\n56° to 63°')
  const [query] = server.forecasts
  assert.deepEqual([query.get('latitude'), query.get('longitude'), query.get('temperature_unit')], ['40.71', '-74.01', 'fahrenheit'])
  assert.match(await tell(app, "What's the weather like today?"), /^Now 62°, rain\. Today 56° to 63°, 100% chance/)
  assert.equal(server.asked.length, 0)
  assert.equal(app.lens.homeHeight.get(), 0, 'the answer takes the place of the home screen')
  assert.equal(await tell(app, 'Go home.'), '')
  assert.ok(app.lens.homeHeight.get() > 0)
  assert.equal(server.forecasts.length, 1)
  skip(31 * 60)
  await until('newer weather', () => server.forecasts.length === 2)
})

test('without the location there is no weather, and the model gets the question', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { language: 'de-DE' })
  skip(3600)
  await wait(12)
  assert.equal(app.weather.get(), '')
  assert.equal(app.phone.log.filter(line => line.includes('weather')).length, 1, 'it asks for the location once')
  await tell(app, 'What is the weather?')
  assert.equal(server.asked.length, 1)
  app.phone.place = place
  app.refreshWeather()
  await until('the weather', () => app.weather.get())
  assert.equal(server.forecasts[0].get('temperature_unit'), 'celsius')
})

test('with the weather off, the phone is not asked where it is', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { weather: false }, { place })
  await wait(12)
  assert.equal(server.forecasts.length, 0)
  assert.equal(app.weather.get(), '')
  await app.settings.saveSettings({ ...app.settings.currentSettings(), weather: true })
  app.refreshWeather()
  await until('the weather', () => app.weather.get())
  await app.settings.saveSettings({ ...app.settings.currentSettings(), weather: false })
  await until('no weather', () => !app.weather.get())
})

test('old weather leaves the lens', async () => {
  const server = await startServer()
  const app = await startApp(server.url, {}, { place })
  await until('the weather', () => app.weather.get())
  app.phone.server = 'http://127.0.0.1:1'
  skip(4 * 3600)
  await until('no weather', () => !app.weather.get())
})

test('a timer counts down, beeps and waits for OK', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  assert.equal(await tell(app, 'Set a timer for 5 minutes.'), 'Timer set for 5 minutes.')
  assert.equal(server.asked.length, 0)
  assert.equal(app.home.timersLine.get(), 'Timer: 5 min')
  assert.equal(await tell(app, 'How much time is left?'), 'Timer: 5 min')
  await tell(app, 'go home')
  assert.equal(app.lens.homeTitle.get(), 'Timer: 5 min')
  skip(270)
  await until('the last seconds', () => / s$/.test(app.home.timersLine.get()))
  assert.equal(app.phone.played, 0)
  await until('the alarm', () => app.home.alarm.get(), 40)
  assert.equal(app.lens.homeTitle.get(), "Time's up: 5 minutes")
  assert.deepEqual(app.buttons().slice(0, 2), ['OK', 'Ask'])
  await until('the sound', () => app.phone.played === 1, 5)
  app.press('OK')
  assert.equal(app.home.alarm.get(), '')
  assert.equal(app.buttons()[0], 'Ask')
  assert.deepEqual(app.phone.saved.timers, [])
})

test('a timer that ends during an answer leaves the answer alone', async () => {
  const server = await startServer({ reply: () => Array(60).fill('word ') })
  const app = await startApp(server.url, { handsFree: false })
  app.assistant.submit('Set a timer for 3 seconds')
  app.assistant.submit('Tell me a story')
  await until('the alarm', () => app.home.alarm.get())
  assert.equal(app.assistant.mode.get(), 'answering')
  assert.match(app.lens.header.get(), /^Time's up/)
  await until('the whole answer', () => app.assistant.hasHistory.get())
  assert.match(app.assistant.answer.get(), /^word word/)
  assert.deepEqual(app.buttons().slice(0, 2), ['OK', 'Ask'])
  await until('the alarm to leave by itself', () => !app.home.alarm.get(), 130)
})

test('several timers, one cancel, and what is no timer', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  const say = text => (app.assistant.submit(text), app.assistant.answer.get())
  say('Start a ten minute timer')
  say('set a timer for an hour and a half')
  assert.equal(app.home.timersLine.get(), 'Timer: 10 min, 1 h 30 min')
  assert.equal(say('Cancel the timers.'), '2 timers cancelled.')
  assert.equal(say('cancel timer'), 'No timer is running.')
  assert.match(say('Set a timer'), /For how long/)
  assert.match(say('Set a timer for 25 hours'), /24 hours/)
  assert.equal(server.asked.length, 0)
  app.assistant.submit('Who invented the egg timer?')
  await until('the question', () => server.asked.length === 1)
})

test('the to-do list by voice, also after a restart', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  const say = text => (app.assistant.submit(text), app.assistant.answer.get())
  assert.equal(say("What's on my list?"), 'Your list is empty.')
  say('Add milk to my list')
  say('Please add mac and cheese to the shopping list.')
  assert.equal(say('Put call Sam on my to-do list'), 'On your list: milk, mac and cheese, call Sam.')
  say('add Milk to my list')
  assert.equal(say('show my list'), '1. milk\n2. mac and cheese\n3. call Sam')
  assert.equal(say('Remove number 2 from my list'), 'Done: mac and cheese. Still to do: milk, call Sam.')
  assert.match(say('Check off eggs from my list'), /not on your list: milk, call Sam/)
  assert.equal(say('Cross milk off my list'), 'Done: milk. Still to do: call Sam.')
  assert.equal(server.asked.length, 0)
  app.assistant.leaveAnswer()
  assert.deepEqual([app.lens.homeTitle.get(), app.lens.homeRest.get()], ['To do', 'call Sam'])
  const again = await startApp(server.url, { handsFree: false }, { stored: { todo: app.phone.saved.todo } })
  assert.equal(again.lens.homeRest.get(), 'call Sam')
  again.assistant.submit('clear my list')
  assert.equal(again.assistant.answer.get(), 'Cleared: call Sam.')
  assert.deepEqual(again.phone.saved.todo, [])
})

test('a long list is shown from its start, by voice and with hands-free off', async () => {
  const server = await startServer()
  const todo = Array.from({ length: 12 }, (_, i) => `thing ${i}`)
  const app = await startApp(server.url, {}, { stored: { todo } })
  await tell(app, 'Hello there')
  assert.equal(app.lens.follow.get(), true)
  for (let i = 0; i < 2; i++) {
    assert.match(await tell(app, 'Show my list'), /^1\. thing 0\n/)
    assert.equal(app.lens.follow.get(), false)
  }
  await app.settings.saveSettings({ ...app.settings.currentSettings(), handsFree: false })
  app.closeMenu()
  await wait(1)
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('show my list')
  await wait(1)
  app.press('Send')
  await until('the list', () => app.assistant.mode.get() === 'idle')
  assert.equal(app.lens.follow.get(), false)
})

test('after a restart, running timers go on and one that was just missed is told', async () => {
  const now = Date.now()
  const timers = [{ endsAt: now - 7200_000, length: '1 minute' }, { endsAt: now - 60_000, length: '3 minutes' }, { endsAt: now + 600_000, length: '20 minutes' }]
  const app = await startApp('', { handsFree: false }, { stored: { timers } })
  assert.equal(app.home.alarm.get(), "Time's up: 3 minutes")
  assert.match(app.home.timersLine.get(), /^Timer: \d+ min$/)
})

test('a command does not join the chat, and a follow-up still works', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  app.assistant.submit('Who are you?')
  await until('the answer', () => app.assistant.hasHistory.get())
  app.assistant.submit('Set a timer for 1 hour')
  app.assistant.submit('And then?')
  await until('the follow-up', () => server.asked.length === 2)
  assert.deepEqual(server.asked[1].messages.slice(1).map(m => m.content), ['Who are you?', 'Hello there.', 'And then?'])
  await until('its answer', () => app.assistant.mode.get() === 'idle')
  app.assistant.leaveAnswer()
  skip(601)
  app.assistant.submit('show my list')
  app.assistant.leaveAnswer()
  app.assistant.submit('Something else')
  await until('the new question', () => server.asked.length === 3)
  assert.equal(server.asked[2].messages.length, 2, 'a command does not bring back an old chat')
})

test('a command is read aloud when the voice is on', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { speakAnswers: true })
  await tell(app, 'Add milk to my list')
  await until('the voice', () => app.speaking.get())
  await until('its end', () => !app.speaking.get())
  assert.ok(app.phone.played > 0)
})
