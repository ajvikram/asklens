import { appContext, logger } from 'rapp'
import { limit } from './limit'

// When the glasses lose the phone, even for a second, RayNeo keeps this app running but takes its lens page
// away, and asks on the phone before it comes back. A new page is refused with "waiting for an rApp launch or
// a screen wake", but gets through now and then when the lens happens to be lit, so this keeps trying.

const CHECK_MS = 1000
const FIRST_WAIT_MS = 4000
// a woken lens goes dark again soon, so a try has to come while it is lit
const RETRY_MS = 4000
const GIVE_UP_MS = 15 * 60_000
const OPEN_LIMIT_MS = 10_000
// opening a page hides the old one for a moment, which is no lost link
const SETTLE_MS = 5000

let openPage: () => Promise<void> = async () => {}
let onBack: () => void = () => {}
let lostAt = 0
let nextAt = 0
let opening = false

export function initLensLink(open: () => Promise<void>, back: () => void): void {
  openPage = open
  onBack = back
  appContext.onSceneVisibilityChanged(({ target, visible }) => {
    if (target !== 'glasses' || opening) return
    if (visible) return found()
    if (lostAt) return
    logger.warn('the glasses lost the phone')
    lostAt = Date.now()
    nextAt = lostAt + FIRST_WAIT_MS
  })
  setInterval(() => void check(), CHECK_MS)
}

function found(): void {
  if (!lostAt) return
  logger.info(`the lens is back after ${Math.round((Date.now() - lostAt) / 1000)} s`)
  lostAt = 0
  onBack()
}

async function check(): Promise<void> {
  if (!lostAt || opening || Date.now() < nextAt || Date.now() - lostAt > GIVE_UP_MS) return
  // with the phone in the hand, the user may be about to restore the page there, which a new one could undo
  if (appContext.isSceneVisible('phone')) return
  opening = true
  try {
    await limit(openPage(), OPEN_LIMIT_MS)
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS))
  } catch {
    // refused, as it mostly is: the next try may come at a better moment
  }
  opening = false
  if (appContext.isSceneVisible('glasses')) return found()
  nextAt = Date.now() + RETRY_MS
}
