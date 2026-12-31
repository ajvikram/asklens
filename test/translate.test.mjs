import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skip, startApp, startServer, until, wait } from './harness.mjs'

const words = { Hola: 'Hello', '¿Dónde está la estación?': 'Where is the station?', 'Está cerca.': 'It is near.' }
const lastOf = body => body.messages.at(-1).content
const translated = body => [words[lastOf(body)] ?? `<${lastOf(body)}>`]
const page = app => app.translate.translatePage.get()
const hears = (app, language) => until(`a mic for ${language}`, () => app.phone.mic?.language === language)

async function translator(server, saved = {}, language = 'Spanish') {
  const app = await startApp(server.url, saved)
  app.assistant.submit(`Translate ${language}`.trim())
  await until('the page', () => page(app))
  return app
}

test('what others say is translated after each pause', async () => {
  const server = await startServer({ reply: translated })
  const app = await translator(server)
  await hears(app, 'es-ES')
  assert.deepEqual(app.buttons(), ['Pause', 'Close'])
  assert.equal(app.lens.header.get(), 'Spanish to English')
  app.say('Ho')
  app.say('Hola')
  assert.equal(app.lens.header.get(), 'Hola')
  await until('the first line', () => app.lens.shown.get() === 'Hello')
  const { sessions } = app.phone
  app.say('Hola ¿Dónde está la estación?')
  await until('the second line', () => app.lens.shown.get() === 'Hello\nWhere is the station?')
  app.say('Está cerca.', 2)
  await until('the third line', () => app.lens.shown.get().endsWith('It is near.'))
  assert.equal(app.phone.sessions, sessions, 'all in one session')
  assert.equal(server.asked.length, 3)
  assert.deepEqual(server.asked[2].messages.slice(1).map(m => m.content), ['Hola', 'Hello', '¿Dónde está la estación?', 'Where is the station?', 'Está cerca.'])
  assert.match(server.asked[0].messages[0].content, /from Spanish into English/)
  app.press('Close')
  assert.ok(app.lens.homeHeight.get() > 0)
  assert.equal(app.phone.mic, undefined)
})

test('a later full stop is no new sentence, and long talk goes in pieces', async () => {
  const server = await startServer({ reply: translated })
  const app = await translator(server)
  await hears(app, 'es-ES')
  app.say('Hola')
  await until('the line', () => app.lens.shown.get() === 'Hello')
  app.say('Hola.')
  await wait(4)
  assert.equal(server.asked.length, 1)
  app.say('uno dos tres '.repeat(20), 2)
  await until('the long piece', () => server.asked.length === 2, 1)
})

test('what is said while the model answers goes along with the next piece', async () => {
  const server = await startServer({ reply: body => [...translated(body), ...Array(12).fill('')] })
  const app = await translator(server)
  await hears(app, 'es-ES')
  app.say('Hola', 1)
  await until('the first question', () => server.asked.length === 1)
  app.say('uno', 2)
  await wait(1.5)
  app.say('dos', 3)
  await until('the next question', () => server.asked.length === 2)
  assert.equal(lastOf(server.asked[1]), 'uno dos')
})

test('silence opens the mic again, and after five minutes it pauses', async () => {
  const server = await startServer({ reply: translated })
  const app = await translator(server)
  await until('a third session', () => app.phone.sessions >= 3)
  assert.equal(page(app).hint, '')
  skip(300)
  await until('the pause', () => app.buttons()[0] === 'Go on', 30)
  assert.match(app.lens.hint.get(), /nobody spoke/)
  await wait(3)
  assert.equal(app.phone.mic, undefined)
  app.press('Go on')
  await hears(app, 'es-ES')
})

test('Pause keeps the text and still translates the last words', async () => {
  const server = await startServer({ reply: translated })
  const app = await translator(server)
  await hears(app, 'es-ES')
  app.say('Hola')
  app.press('Pause')
  await until('the line', () => app.lens.shown.get() === 'Hello')
  await wait(30)
  assert.equal(app.phone.mic, undefined, 'hands-free stays out of it')
  assert.equal(app.lens.shown.get(), 'Hello')
  app.press('Close')
  assert.equal(page(app), undefined)
})

test('a failed answer is shown, and the next piece is translated', async () => {
  let broken = true
  const server = await startServer({ reply: body => broken ? { status: 500, body: 'broken' } : translated(body) })
  const app = await translator(server)
  await hears(app, 'es-ES')
  app.say('uno')
  await until('the problem', () => app.lens.shown.get() === '(HTTP 500: broken)')
  broken = false
  app.say('Hola', 2)
  await until('the line', () => app.lens.shown.get().endsWith('\nHello'))
  assert.equal(server.asked[1].messages.length, 2, 'the failed piece is not sent again')
})

test('a mic that keeps failing is told, and Go on tries again', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false })
  app.phone.micGone = true
  app.translate.openTranslate()
  await until('the reason', () => /mic stopped/.test(app.lens.hint.get()), 30)
  app.phone.micGone = false
  app.press('Go on')
  await hears(app, 'es-ES')
})

test('the language comes from the command or from the settings', async () => {
  const server = await startServer()
  const app = await startApp(server.url, { handsFree: false, translateFrom: 'pt-BR' })
  for (const [text, language] of [['Translate.', 'pt-BR'], ['Translate from French', 'fr-FR'], ['start translating Mandarin', 'zh-CN'], ['Translate Japanese to English', 'ja-JP']]) {
    app.assistant.submit(text)
    await hears(app, language)
    app.press('Close')
    await wait(1)
  }
  assert.equal(server.asked.length, 0)
  app.assistant.submit('Translate English')
  await until('the hint', () => /already speak English/.test(app.lens.hint.get()))
  app.press('Close')
  for (const text of ['Translate good morning into French', 'Translate Spanish to French']) {
    const before = server.asked.length
    app.assistant.submit(text)
    await until('the model', () => server.asked.length === before + 1)
    await until('the answer', () => app.assistant.mode.get() === 'idle')
  }
})

test('a question on the phone ends the translation, and gets the mic', async () => {
  const server = await startServer()
  const app = await translator(server, { handsFree: false })
  await hears(app, 'es-ES')
  app.assistant.press()
  await hears(app, 'en-US')
  assert.equal(app.translate.translating.get(), false)
  await until('listening', () => app.assistant.mode.get() === 'listening')
})

test('Close drops an answer that is still coming in', async () => {
  const server = await startServer({ reply: () => Array(20).fill('word ') })
  const app = await translator(server)
  await hears(app, 'es-ES')
  app.say('Hola')
  await until('the first words', () => app.lens.shown.get().startsWith('word'))
  app.press('Close')
  await wait(1)
  app.translate.openTranslate()
  await wait(5)
  assert.equal(app.lens.shown.get(), 'Listening for Spanish...')
  app.say('uno')
  await until('the next answer', () => app.lens.shown.get().startsWith('word'))
})

test('an alarm shows above the translation', async () => {
  const server = await startServer({ reply: translated })
  const app = await startApp(server.url, { handsFree: false })
  app.assistant.submit('Set a timer for 5 seconds')
  app.assistant.submit('Translate Spanish')
  await until('the alarm', () => app.home.alarm.get())
  assert.match(app.lens.header.get(), /^Time's up/)
  assert.deepEqual(app.buttons(), ['OK', 'Pause', 'Close'])
  app.press('OK')
  assert.deepEqual(app.buttons(), ['Pause', 'Close'])
})
