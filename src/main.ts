import { appContext, phoneShell } from 'rapp'
import { initAssistant, linkCameBack } from './assistant'
import { GlassesScene } from './GlassesScene'
import { initGps } from './gps'
import { initHandsFree } from './handsFree'
import { initHome } from './home'
import { initLensLink } from './lensLink'
import { PhoneScene } from './PhoneScene'
import { initTranslate } from './translate'
import { initWorkout } from './workout'

export async function main(argv: string[]) {
  await initAssistant()
  await openLens()
  await phoneShell.setPage('AskLens')
  await appContext.runScene(PhoneScene, { on: 'phone' })
  initHandsFree()
  initTranslate()
  initGps()
  initWorkout()
  initLensLink(openLens, linkCameBack)
  await initHome()
}

function openLens(): Promise<void> {
  return appContext.runScene(GlassesScene, { on: 'glasses' })
}
