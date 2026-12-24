import { ChatError } from './chat'

// The phone sometimes never answers a request for the mic, which would block everything that waits for it.
// late gets an answer that comes after all, to undo what it started.
export function limit<T>(promise: Promise<T>, ms: number, late: (value: T) => void = () => {}): Promise<T> {
  return new Promise((resolve, reject) => {
    let over = false
    const timer = setTimeout(() => {
      over = true
      reject(new ChatError('TIMEOUT', `TIMEOUT: no answer from the phone in ${ms / 1000} s`))
    }, ms)
    promise.then(value => {
      clearTimeout(timer)
      if (over) late(value)
      else resolve(value)
    }, e => {
      clearTimeout(timer)
      if (!over) reject(e)
    })
  })
}
