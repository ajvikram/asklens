import { state } from 'rapp'

// say: other words than the label that press the button
export type Action = { label: string; say?: RegExp; run: () => void }

// Something that goes on for a while and takes the place of the home screen.
export type Page = { title: string; text: string; hint: string; actions: Action[] }

// The SDK's state holds texts and numbers only, so a counter tells that the page has changed.
export function pageState() {
  const changes = state(0)
  let page: Page | undefined
  return {
    get: (): Page | undefined => page,
    set: (next: Page | undefined): void => {
      page = next
      changes.set(changes.get() + 1)
    },
    subscribe: (run: () => void): (() => void) => changes.subscribe(run),
  }
}
