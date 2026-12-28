import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skip, startApp, startServer, until, wait, wavFile } from './harness.mjs'

const idle = app => app.assistant.mode.get() === 'idle'

async function askByVoice(app, text) {
  await until('an open mic', () => app.menuOn.get() && app.phone.mic)
  // an error can come back before the next look at the mode
  let asked = false
  const stop = app.assistant.mode.subscribe(mode => { asked ||= mode === 'thinking' })
  app.say(text)
  await until('the question', () => asked)
  await until('the answer', () => idle(app))
  stop()
}

async function askAfterPress(app) {
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('Who are you?')
  await until('the answer', () => app.assistant.hasHistory.get())
}

test('a spoken question is answered, and the mic opens for the next one', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await askByVoice(app, 'Who are you?')
  assert.equal(app.assistant.answer.get(), 'Hello there.')
  assert.equal(server.asked[0].model, 'demo')
  assert.equal(server.asked[0].stream, true)
  assert.equal(server.asked[0].headers.authorization, undefined)
  await askByVoice(app, 'And then?')
  assert.deepEqual(server.asked[1].messages.slice(1).map(m => m.content), ['Who are you?', 'Hello there.', 'And then?'])
})

test('Ask, Send and New with the crown, hands-free off', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false, apiKey: 'secret' })
  await wait(3)
  assert.equal(app.phone.sessions, 0)
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('What time is it?')
  await wait(5)
  assert.equal(server.asked.length, 0, 'a pause sends nothing')
  app.press('Send')
  await until('the answer', () => app.assistant.hasHistory.get())
  assert.equal(server.asked[0].headers.authorization, 'Bearer secret')
  await wait(1)
  app.press('New')
  assert.equal(app.assistant.answer.get(), '')
  assert.deepEqual(app.buttons(), ['Ask'])
})

test('saying a button presses it, and after Cancel the mic stays closed', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await until('an open mic', () => app.phone.mic)
  app.say('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.press('Cancel')
  await wait(2)
  assert.equal(app.phone.mic, undefined)
  assert.equal(server.asked.length, 0)
})

test('"stop" closes the mic', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await until('an open mic', () => app.phone.mic)
  app.say('Stop.')
  await until('a closed mic', () => !app.phone.mic)
  assert.equal(server.asked.length, 0)
})

test('Mute closes the open mic until Unmute, and Ask still works', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { speakAnswers: true })
  await until('an open mic', () => app.phone.mic)
  assert.deepEqual(app.buttons(), ['Ask', 'Mute'])
  app.press('Mute')
  assert.deepEqual(app.buttons(), ['Ask', 'Unmute'])
  assert.equal(app.lens.header.get(), 'Muted')
  await wait(5)
  assert.equal(app.phone.mic, undefined)
  const { sessions } = app.phone
  await askAfterPress(app)
  await until('the voice', () => app.speaking.get())
  await until('the end of the voice', () => !app.speaking.get())
  await wait(5)
  assert.equal(app.phone.sessions, sessions + 1, 'only Ask opened the mic')
  assert.deepEqual(app.buttons(), ['Ask', 'New', 'Unmute'])
  app.press('New')
  await wait(3)
  assert.equal(app.phone.mic, undefined)
  app.press('Unmute')
  await askByVoice(app, 'And now?')
  await until('an open mic', () => app.menuOn.get() && app.phone.mic)
  assert.deepEqual(app.buttons(), ['Ask', 'New', 'Mute'])
  await until('the mic to close by itself', () => !app.menuOn.get())
  assert.deepEqual(app.buttons(), ['Ask', 'New'])
})

test('"mute" works by voice, and without hands-free there is nothing to mute', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await until('an open mic', () => app.phone.mic)
  app.say('Mute.')
  await until('muted', () => app.muted.get())
  await wait(3)
  assert.equal(server.asked.length, 0)
  const byCrown = await startApp(server.url, { handsFree: false })
  assert.deepEqual(byCrown.buttons(), ['Ask'])
})

test('after a lost link the app opens a new lens page once the glasses take it', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await askByVoice(app, 'Who are you?')
  const old = app.lens
  app.phone.refusesLens = true
  app.show('glasses', false)
  await wait(20)
  assert.equal(app.phone.lenses, 1)
  app.phone.refusesLens = false
  await until('a new page', () => app.phone.lenses === 2)
  await wait(10)
  assert.equal(app.phone.lenses, 2, 'one new page is enough')
  assert.equal(app.lens.shown.get(), 'Hello there.', 'the answer is still there')
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('And then?')
  await until('the second answer', () => server.asked.length === 2 && idle(app))
  old.shown.set('')
  app.assistant.answer.set('changed')
  assert.equal(app.lens.shown.get(), 'changed')
  assert.equal(old.shown.get(), '', 'the old page no longer listens')
})

test('with the phone page open, or the lens restored there, no new page is made', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  app.show('phone', true)
  app.show('glasses', false)
  await wait(20)
  assert.equal(app.phone.lenses, 1)
  app.show('glasses', true)
  app.show('phone', false)
  await wait(20)
  assert.equal(app.phone.lenses, 1)
})

test('a mic that stays away after a lost link says to open the app again', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  app.show('glasses', false)
  await until('a new page', () => app.phone.lenses === 2)
  await wait(6)
  app.phone.micGone = true
  app.press('Ask')
  await until('the reason', () => app.assistant.problem.get())
  assert.match(app.assistant.problem.get(), /open it again/)
  app.phone.micGone = false
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('Who are you?')
  await wait(1)
  app.press('Send')
  await until('the answer', () => app.assistant.hasHistory.get())
  assert.equal(app.assistant.problem.get(), '')
})

for (const handsFree of [true, false]) {
  test(`Stop ends the voice after the answer is complete, hands-free ${handsFree ? 'on' : 'off'}`, async () => {
    const server = await startServer({ reply: () => ['It is 60 degrees outside right now. ', 'The wind is calm.'] })
    const app = await startApp(server.url, { speakAnswers: true, handsFree })
    app.phone.playMs = 20_000
    app.closeMenu()
    app.assistant.submit('How is the weather?')
    await until('the whole answer', () => app.assistant.hasHistory.get() && idle(app))
    assert.ok(app.speaking.get())
    assert.deepEqual(app.buttons(), ['Stop', 'New'])
    app.press('Stop')
    assert.equal(app.speaking.get(), false)
    assert.deepEqual(app.buttons(), ['Ask', 'New'])
    assert.match(app.assistant.answer.get(), /calm/, 'the answer stays on the lens')
    await wait(5)
    assert.equal(app.phone.mic, undefined, 'the mic stays closed')
    assert.equal(app.speaking.get(), false)
  })
}

test('"stop" ends a running answer', async () => {
  const server = await startServer({ reply: () => Array(100).fill('word ') })
  const app = await startApp(server.url)
  await until('an open mic', () => app.phone.mic)
  app.say('Tell me a story')
  await until('the start of the answer', () => app.assistant.answer.get().length > 20 && app.phone.mic)
  app.say('stop')
  await until('the end', () => idle(app))
  assert.equal(app.assistant.status.get(), 'Stopped')
})

test('Stop while the words are still recognized sends nothing', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('Never mind')
  await wait(1)
  app.press('Send')
  app.assistant.cancel()
  await wait(5)
  assert.equal(server.asked.length, 0)
  assert.ok(idle(app))
})

test('the mic opens again after a long spoken answer', async () => {
  const server = await startServer({ reply: () => ['It is 60 degrees outside right now. ', 'The wind is calm.'] })
  const app = await startApp(server.url, { speakAnswers: true })
  await askByVoice(app, 'How is the weather?')
  assert.ok(app.speaking.get())
  await until('the end of the voice', () => !app.speaking.get())
  assert.equal(app.phone.played, 2)
  await until('an open mic', () => app.menuOn.get() && app.phone.mic, 5)
})

test('a sound file with filler before its format is played to its end', async () => {
  const server = await startServer({ reply: () => ['It is 60 degrees outside right now. ', 'The wind is calm.'], wav: wavFile(3, 28) })
  const app = await startApp(server.url, { speakAnswers: true })
  app.phone.playMs = 3000
  await askByVoice(app, 'How is the weather?')
  await until('the end of the voice', () => !app.speaking.get())
  assert.equal(app.phone.played, 2)
  assert.equal(app.phone.cutShort, 0)
  assert.equal(app.phone.playing, undefined)
})

test('a server without a voice still answers in text', async () => {
  const server = await startServer({ speech: false })
  const app = await startApp(server.url, { speakAnswers: true })
  await askByVoice(app, 'Hello?')
  await until('the reason', () => /makes no speech/.test(app.assistant.status.get()))
  assert.equal(app.assistant.answer.get(), 'Hello there.')
  assert.equal(app.speaking.get(), false)
})

test('reasoning inside the answer stays off the lens', async () => {
  const server = await startServer({ reply: () => ['<th', 'ink>Hmm, let me ', 'see.</thi', 'nk>\n\nFour', '.'] })
  const app = await startApp(server.url)
  const seen = new Set()
  app.assistant.answer.subscribe(text => seen.add(text))
  await askByVoice(app, 'Two plus two?')
  assert.deepEqual([...seen], ['Four', 'Four.'])
})

test('blank lines before the answer are dropped', async () => {
  const server = await startServer({ reply: () => ['\n\n', '\nParis', ' it is.'] })
  const app = await startApp(server.url)
  await askByVoice(app, 'Where?')
  assert.equal(app.assistant.answer.get(), 'Paris it is.')
})

test('errors say what to do', async () => {
  const answers = [{ status: 401, body: '' }, { status: 404, body: '{"error":{"message":"model \'demo\' not found"}}' }, []]
  const server = await startServer({ reply: () => answers.shift() })
  const app = await startApp(server.url)
  await askByVoice(app, 'One')
  assert.match(app.assistant.problem.get(), /API key/)
  await askByVoice(app, 'Two')
  assert.match(app.assistant.problem.get(), /model 'demo' not found/)
  await askByVoice(app, 'Three')
  assert.match(app.assistant.problem.get(), /no answer/)
  app.phone.server = 'http://127.0.0.1:1'
  await askByVoice(app, 'Four')
  assert.match(app.assistant.problem.get(), /Can't reach the server/)
})

test('a phone that never opens the mic does not hang the app', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  app.closeMenu()
  await until('a free mic', () => !app.phone.mic)
  app.phone.silent = true
  app.press('Ask')
  await wait(3)
  app.phone.silent = false
  await until('listening', () => app.assistant.mode.get() === 'listening')
  app.say('Still there?')
  await until('the answer', () => app.assistant.hasHistory.get())
})

test('a session that the phone cancels as it starts is opened again', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  // 0 loses the session, 0.1 says so as cancelled
  const dice = [0, 0.1, 1]
  app.phone.random = () => dice.shift() ?? 1
  app.phone.flaky = 0.3
  app.press('Ask')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  assert.ok(app.phone.mic)
})

test('a mic that opens late for a cancelled question is not taken for the next one', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  // the first start takes 5 s to answer, and by then its session is lost
  const dice = [1, 0, 0.5, 0, 0.5]
  app.phone.random = () => dice.shift() ?? 0.9
  app.phone.flaky = 0.3
  app.press('Ask')
  await wait(1)
  app.press('Cancel')
  app.phone.silent = true
  await wait(1)
  app.press('Ask')
  await wait(5)
  app.phone.silent = false
  assert.equal(app.assistant.mode.get(), 'starting')
  await until('listening', () => app.assistant.mode.get() === 'listening')
  assert.ok(app.phone.mic, 'the mic is open')
  app.say('Hello')
  await wait(1)
  app.press('Send')
  await until('the question', () => server.asked.length === 1)
})

test('words spoken while the mic still opens are sent', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await until('an open mic', () => app.phone.mic)
  // the next start takes 5 s to answer
  const dice = [1, 1, 0, 0.5]
  app.phone.random = () => dice.shift() ?? 0.9
  app.phone.flaky = 0.3
  app.press('Ask')
  await wait(1.5)
  assert.equal(app.assistant.mode.get(), 'starting')
  app.say('What time is it?')
  await until('the question', () => server.asked.length === 1)
  assert.equal(server.asked[0].messages.at(-1).content, 'What time is it?')
})

test('an answer nobody uses gives way to the start screen, and a question soon after follows on', async () => {
  const server = await startServer()
  const app = await startApp(server.url)
  await askByVoice(app, 'Who are you?')
  await wait(50)
  assert.equal(app.assistant.answer.get(), 'Hello there.')
  await wait(25)
  assert.equal(app.assistant.answer.get(), '')
  assert.deepEqual(app.buttons(), ['Ask'])
  assert.equal(app.lens.header.get(), 'Ready')
  assert.ok(!app.phone.mic, 'the mic stays closed')
  app.assistant.submit('And then?')
  await until('the follow-up', () => app.assistant.hasHistory.get())
  assert.equal(server.asked[1].messages.filter(m => m.role !== 'system').length, 3)
  skip(70)
  await until('the start screen', () => !app.assistant.hasHistory.get(), 10)
  skip(601)
  app.assistant.submit('Something else')
  await until('the new answer', () => app.assistant.hasHistory.get())
  assert.equal(server.asked[2].messages.filter(m => m.role !== 'system').length, 1)
})

test('turning the crown or a long text keeps an answer on the lens, and an error leaves too', async () => {
  let reply = () => ['Hello there.']
  const server = await startServer({ reply: () => reply() })
  const app = await startApp(server.url, { handsFree: false })
  app.assistant.submit('Short?')
  await until('the answer', () => app.assistant.hasHistory.get())
  skip(50)
  app.lens.onInputEvent(new app.KeyEvent(39))
  skip(50)
  await wait(6)
  assert.equal(app.assistant.answer.get(), 'Hello there.')
  reply = () => ['word '.repeat(300)]
  app.assistant.submit('Long?')
  await until('the long answer', () => app.assistant.mode.get() === 'idle')
  skip(120)
  await wait(6)
  assert.ok(app.assistant.answer.get())
  skip(30)
  await wait(6)
  assert.equal(app.assistant.answer.get(), '')
  reply = () => ({ status: 500, body: 'broken' })
  app.assistant.submit('Error?')
  await until('the error', () => app.assistant.problem.get())
  skip(65)
  await wait(6)
  assert.equal(app.assistant.problem.get(), '')
  assert.equal(app.lens.header.get(), 'Ready')
})

test('settings refuse hosts the build cannot reach, and a new build drops the old address', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { baseUrl: 'https://old.example.com/v1', apiKey: 'old', language: 'de-DE' })
  const s = app.settings.currentSettings()
  assert.deepEqual([s.baseUrl, s.apiKey, s.language], ['https://llm.example.com/v1', '', 'de-DE'])
  for (const baseUrl of ['http://llm.example.com/v1', 'https://api.openai.com/v1', 'https://llm.example.com.evil.com/v1', 'https://llm.example.com:8443/v1']) {
    assert.ok(app.settings.validateSettings({ ...s, baseUrl }), baseUrl)
  }
  assert.equal(app.settings.validateSettings(s), null)
})
