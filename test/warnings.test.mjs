import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skip, startApp, startServer, until, wait } from './harness.mjs'

const place = { latitude: 40.712776, longitude: -74.005974 }
const HOUR = 3_600_000

const alert = (event, from, until, more = {}) => ({
  event, status: 'Actual', messageType: 'Alert', description: `* WHAT...${event} text\nhere.\n\n* WHERE...Around.`,
  effective: new Date(Date.now()).toISOString(), onset: new Date(Date.now() + from * HOUR).toISOString(),
  ends: new Date(Date.now() + until * HOUR).toISOString(), expires: new Date(Date.now() + until * HOUR).toISOString(), ...more,
})
const day = hours => new Date(Date.now() + hours * HOUR).toLocaleDateString('en-US', { weekday: 'long' })

async function weatherApp(server, saved = {}) {
  const app = await startApp(server.url, { handsFree: false, ...saved }, { place })
  await until('the alerts', () => server.points.length)
  await wait(2)
  return app
}

test('an official warning shows on the home screen and is read out on request', async () => {
  const server = await startServer({ alerts: () => [alert('Flood Watch', 30, 40), alert('Wind Advisory', -1, 5)] })
  const app = await weatherApp(server)
  assert.deepEqual(server.points[0], '40.71,-74.01')
  assert.equal(app.warningLine.get(), `Flood Watch ${day(30)}, and 1 more`)
  assert.equal(app.lens.header.get(), app.warningLine.get())
  assert.equal(app.home.alarm.get(), '', 'no alarm for these')
  app.assistant.submit('Are there any weather warnings?')
  assert.match(app.assistant.answer.get(), new RegExp(`^Flood Watch ${day(30)}\\. From ${day(30)} .+ until ${day(40)} .+\\. Flood Watch text here\\.\\nWind Advisory .+Until`))
  app.assistant.submit("What's the weather?")
  assert.match(app.assistant.answer.get(), /rain\. .*Flood Watch/)
  assert.equal(server.asked.length, 0)
})

test('an urgent warning beeps once, waits for OK, and leaves when it is over', async () => {
  let alerts = []
  const server = await startServer({ alerts: () => alerts })
  const app = await weatherApp(server)
  app.assistant.submit('Any weather warnings?')
  assert.match(app.assistant.answer.get(), /^No weather warnings/)
  app.assistant.submit('go home')
  alerts = [alert('Wind Advisory', -1, 5), alert('Tornado Warning', 0, 1)]
  skip(200)
  await until('the alarm', () => app.home.alarm.get(), 10)
  assert.equal(app.lens.homeTitle.get(), `Tornado Warning ${day(0)}`)
  await until('the sound', () => app.phone.played === 1, 5)
  app.press('OK')
  assert.equal(app.home.alarm.get(), '')
  assert.match(app.warningLine.get(), /^Tornado Warning .+, and 1 more$/)
  const asked = server.points.length
  skip(200)
  await until('the next look', () => server.points.length > asked, 10)
  await wait(2)
  assert.equal(app.home.alarm.get(), '', 'the same one does not ring again')
  alerts = []
  skip(200)
  await until('no warning', () => !app.warningLine.get(), 10)
})

test('tests, cancelled, past, far off and sea alerts are left out', async () => {
  const { warnings } = await startApp('')
  const of = (...all) => warnings.officialWarnings({ features: all.map(properties => ({ properties })) }).map(({ name }) => name)
  assert.deepEqual(of(
    alert('Flood Warning', 0, 5, { status: 'Test' }), alert('Heat Advisory', 0, 5, { messageType: 'Cancel' }), alert('Snow Squall Warning', -5, -1),
    alert('Winter Storm Watch', 80, 90), alert('Small Craft Advisory', 0, 5), alert('Special Weather Statement', 0, 5),
    alert('Flood Warning', 0, 5), alert('Flood Warning', 0, 9), alert('Ice Storm Warning', 0, 5, { onset: null, ends: null, description: null }),
  ), ['Flood Warning', 'Ice Storm Warning'])
})

test('the forecast warns in other countries, in metric units', async () => {
  const server = await startServer({ alerts: () => 400, hours: { wind_gusts_10m: { 30: 90 }, rain: { 31: 28 }, snowfall: { 32: 3 }, weather_code: { 33: 66, 34: 96 }, apparent_temperature: { 35: 39, 36: -20 } } })
  const app = await weatherApp(server, { language: 'de-DE' })
  const text = app.warningsText()
  for (const part of ['Gusts up to 90 km/h', 'About 28 mm of rain', 'About 3 cm of snow', 'icy', 'hail', 'Feels like 39°', 'Feels like -20°']) assert.ok(text.includes(part), `${part} in ${text}`)
  assert.equal(app.home.alarm.get(), '')
  skip(200)
  await wait(10)
  assert.equal(server.points.length, 1, 'the Weather Service is not asked again there')
})

test('in the United States it uses inches and miles, and an official alert takes the place of the forecast', async () => {
  const hours = { wind_gusts_10m: { 30: 90 }, rain: { 30: 30 }, apparent_temperature: { 30: 99 } }
  const server = await startServer({ alerts: () => [alert('Flood Watch', 20, 60)], hours })
  const app = await weatherApp(server)
  assert.match(app.warningsText(), /Gusts up to 56 mph, most around/)
  assert.doesNotMatch(app.warningsText(), /inches|Feels/)
  const { warnings } = app
  const hourly = { time: [Date.now() / 1000 + 3600], weather_code: [1], wind_gusts_10m: [10], rain: [30], showers: [null], snowfall: [null], apparent_temperature: [null] }
  assert.match(warnings.forecastWarnings(hourly, [], [], true)[0].text, /^About 1\.2 inches of rain/)
})

test('a warning near the limit stays, but would not come new', async () => {
  const { warnings } = await startApp('')
  const hourly = { time: [Date.now() / 1000 + 3600], weather_code: [1], wind_gusts_10m: [65], rain: [0], showers: [0], snowfall: [0], apparent_temperature: [20] }
  assert.deepEqual(warnings.forecastWarnings(hourly, [], [], false), [])
  assert.equal(warnings.forecastWarnings(hourly, [], [`High wind ${day(1)}`], false).length, 1)
})

test('without the Weather Service the forecast still warns, and known alerts stay until they end', async () => {
  let alerts = 500
  const server = await startServer({ alerts: () => alerts, hours: { wind_gusts_10m: { 5: 100 } } })
  const app = await weatherApp(server)
  assert.match(app.warningLine.get(), /^High wind/)
  alerts = [alert('Heat Advisory', 0, 1)]
  skip(200)
  await until('the alert', () => /^Heat Advisory/.test(app.warningLine.get()), 10)
  alerts = 500
  const asked = server.points.length
  skip(200)
  await until('the next look', () => server.points.length > asked, 10)
  await wait(1)
  assert.match(app.warningLine.get(), /^Heat Advisory/)
  skip(3600)
  await until('its end', () => /^High wind/.test(app.warningLine.get()), 20)
})

test('with the weather off nobody is asked and no warning stays', async () => {
  const server = await startServer({ alerts: () => [alert('Flood Watch', 0, 40)] })
  const app = await weatherApp(server)
  assert.ok(app.warningLine.get())
  await app.settings.saveSettings({ ...app.settings.currentSettings(), weather: false })
  await until('no warning', () => !app.warningLine.get())
  const asked = server.points.length
  skip(400)
  await wait(10)
  assert.equal(server.points.length, asked)
})
