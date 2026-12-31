import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startApp, startServer, until, wait } from './harness.mjs'

const isDark = app => app.lens.light.get() === 0
const goesDark = app => until('a dark lens', () => isDark(app) && app.phone.sensorOn)

async function darkApp(saved = {}) {
  const server = await startServer()
  const app = await startApp(server.url, { darkLens: true, handsFree: false, ...saved })
  return { app, server }
}

test('the lens stays lit unless Dark lens is on', async () => {
  const { app } = await darkApp({ darkLens: false })
  await wait(40)
  assert.equal(isDark(app), false)
  assert.equal(app.phone.sensorOn, false)
})

test('lifting the head lights the dark lens, other movements do not', async () => {
  const { app } = await darkApp()
  await wait(15)
  assert.equal(isDark(app), false)
  await goesDark(app)
  await app.holdHead(0, 10)
  await app.holdHead(-30, 3)
  await app.holdHead(0, 30)
  await app.holdHead(7, 10)
  await app.holdHead(30, 5, 14)
  assert.equal(isDark(app), true, 'down, a small lift and a shake')
  await app.holdHead(0, 30)
  await app.holdHead(25, 6)
  assert.equal(isDark(app), false)
  await until('the sensor to stop', () => !app.phone.sensorOn)
  await goesDark(app)
})

test('a press only lights the dark lens, and the next one asks', async () => {
  const { app } = await darkApp()
  await goesDark(app)
  app.press('Ask')
  assert.equal(isDark(app), false)
  assert.equal(app.assistant.mode.get(), 'idle')
  await wait(1)
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
})

test('a finished timer lights the lens and keeps it lit', async () => {
  const { app } = await darkApp()
  app.assistant.submit('Set a timer for 90 seconds')
  app.assistant.submit('go home')
  await goesDark(app)
  await until('the alarm', () => app.home.alarm.get(), 100)
  assert.equal(isDark(app), false)
  await wait(40)
  assert.equal(isDark(app), false)
})

test('an answer and the open mic keep the lens lit', async () => {
  const { app } = await darkApp({ handsFree: true })
  app.assistant.submit('Hello?')
  await until('the answer', () => app.assistant.hasHistory.get())
  await wait(50)
  assert.equal(isDark(app), false)
  await goesDark(app)
})

test('without the sensor the crown still works, and switching it off lights the lens', async () => {
  const { app } = await darkApp()
  app.phone.sensorDenied = true
  await until('a dark lens', () => isDark(app))
  app.lens.onInputEvent(new app.KeyEvent(13))
  assert.equal(isDark(app), false)
  await until('a dark lens', () => isDark(app))
  await app.settings.saveSettings({ ...app.settings.currentSettings(), darkLens: false })
  await until('a lit lens', () => !isDark(app))
})

test('a lens page that is opened again is lit, and goes dark again', async () => {
  const { app } = await darkApp()
  await goesDark(app)
  app.show('glasses', false)
  await until('a new page', () => app.phone.lenses === 2)
  assert.equal(isDark(app), false)
  await goesDark(app)
  await app.holdHead(0, 10)
  await app.holdHead(25, 6)
  assert.equal(isDark(app), false)
})

test('the switch on the phone asks for the sensor at once', async () => {
  const { app } = await darkApp({ darkLens: false })
  const page = new app.PhoneScene()
  page.onCreate()
  app.phone.sensorDenied = true
  await page.toggleDark()
  assert.match(page.darkProblem.get(), /only the crown/)
  await page.toggleDark()
  app.phone.sensorDenied = false
  await page.toggleDark()
  assert.equal(page.darkProblem.get(), '')
  assert.equal(app.settings.currentSettings().darkLens, true)
  assert.equal(app.phone.sensorOn, false)
})
