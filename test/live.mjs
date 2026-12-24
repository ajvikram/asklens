// Asks a real server a question through the app: node test/live.mjs http://127.0.0.1:11434 llama3.2
// The address goes without /v1. LLM_API_KEY is used if it is set, and EXTRA_JSON joins the request.
import { startApp, until, wait } from './harness.mjs'

const [server, model = ''] = process.argv.slice(2)
const app = await startApp(server, { model, apiKey: process.env.LLM_API_KEY ?? '', extraJson: process.env.EXTRA_JSON ?? '' })
for (const text of ['What is the capital of France?', 'How many people live there?']) {
  await until('an open mic', () => app.menuOn.get() && app.phone.mic)
  app.say(text)
  await until('the question', () => app.assistant.mode.get() !== 'idle')
  await until('the answer', () => app.assistant.mode.get() === 'idle', 1200)
  console.log(`${text}\n  ${app.assistant.problem.get() || app.assistant.answer.get()}`)
  await wait(1)
}
process.exit(app.assistant.problem.get() ? 1 : 0)
