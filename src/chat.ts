import { http } from 'rapp'
import { apiUrl, authHeaders, type Settings } from './settings'

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type ChatStream = {
  // the whole answer
  done: Promise<string>
  cancel(): void
}

export class ChatError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

const THINK = '<think>'

// Some local servers send a model's reasoning inside the answer, as <think>...</think> at its start,
// and others leave blank lines there.
export function withoutThinking(reply: string): string {
  const text = reply.trimStart()
  if (text.length < THINK.length && THINK.startsWith(text)) return ''
  if (!text.startsWith(THINK)) return text
  const end = text.indexOf('</think>')
  return end < 0 ? '' : text.slice(end + '</think>'.length).trimStart()
}

// POST /chat/completions with stream: true and hand each new piece of the answer to onDelta.
// http.openSse only does GET, so the SSE framing is parsed here from the raw byte stream.
export function streamChat(settings: Settings, messages: ChatMessage[], onDelta: (text: string) => void): ChatStream {
  const extra: Record<string, unknown> = settings.extraJson ? JSON.parse(settings.extraJson) : {}
  const task = http.stream({
    url: apiUrl('/chat/completions', settings.baseUrl),
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...authHeaders(settings.apiKey) },
    // some servers use the model they have loaded when none is named
    body: JSON.stringify({ ...(settings.model && { model: settings.model }), ...extra, messages, stream: true }),
  })

  const decoder = new TextDecoder()
  let status = 0
  let pending = ''
  let errorBody = ''
  let received = ''
  let shown = ''
  let settled = false
  let rejectDone: (reason: ChatError) => void = () => {}

  const done = new Promise<string>((resolve, reject) => {
    const finish = (error?: ChatError) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(shown)
    }
    rejectDone = error => {
      finish(error)
      void task.close()
    }

    task.onHead(head => {
      status = head.status
    })
    task.onChunk(bytes => {
      if (settled) return
      const text = decoder.decode(bytes, { stream: true })
      if (status >= 400) {
        errorBody += text
        return
      }
      const parsed = http.parseSseChunk(pending, text)
      pending = parsed.rest
      try {
        for (const event of parsed.events) {
          if (event.data === '[DONE]') continue
          received += contentOf(event.data)
          const visible = withoutThinking(received)
          if (visible.length > shown.length) onDelta(visible.slice(shown.length))
          shown = visible
        }
      } catch (e) {
        rejectDone(e instanceof ChatError ? e : new ChatError('BAD_RESPONSE', `The server's reply was not understood: ${String(e)}`))
      }
    })
    task.onEnd(() => {
      if (status >= 400) finish(new ChatError(`HTTP_${status}`, httpProblem(status, errorBody)))
      else if (!shown.trim()) finish(new ChatError('NO_ANSWER', 'The model sent no answer'))
      else finish()
    })
    task.onError(error => {
      // the host sometimes adds a message beyond the declared code
      const detail = 'message' in error && typeof error.message === 'string' ? `${error.code}: ${error.message}` : error.code
      finish(new ChatError(error.code, detail))
    })
  })

  return { done, cancel: () => rejectDone(new ChatError('CANCELLED', 'Stopped')) }
}

export function httpProblem(status: number, body = ''): string {
  if (status === 401) return 'The API key is missing or wrong. Set it in the phone app.'
  let detail = body
  try {
    const { error } = JSON.parse(body) as { error?: string | { message?: string } }
    detail = (typeof error === 'string' ? error : error?.message) ?? body
  } catch {
    // not JSON: shown as it came
  }
  return `HTTP ${status}${detail ? `: ${detail.slice(0, 160)}` : ''}`
}

function contentOf(data: string): string {
  const chunk = JSON.parse(data) as {
    choices?: { delta?: { content?: unknown } }[]
    error?: string | { message?: unknown }
  }
  if (chunk.error) {
    const message = typeof chunk.error === 'string' ? chunk.error : chunk.error.message
    throw new ChatError('LLM_ERROR', typeof message === 'string' ? message : 'LLM error')
  }
  // reasoning models also stream reasoning or reasoning_content; only the answer goes on the lens
  const content = chunk.choices?.[0]?.delta?.content
  return typeof content === 'string' ? content : ''
}
