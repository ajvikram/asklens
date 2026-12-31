import { appContext, phoneShell } from 'rapp'
import { initAssistant, linkCameBack } from './assistant'
import { GlassesScene } from './GlassesScene'
import { initHandsFree } from './handsFree'
import { initHome } from './home'
import { initLensLink } from './lensLink'
import { PhoneScene } from './PhoneScene'
import { initTranslate } from './translate'

export async function main(argv: string[]) {
  await initAssistant()
  await openLens()
  await phoneShell.setPage('AskLens')
  await appContext.runScene(PhoneScene, { on: 'phone' })
  initHandsFree()
  initTranslate()
  initLensLink(openLens, linkCameBack)
  await initHome()
}

function openLens(): Promise<void> {
  return appContext.runScene(GlassesScene, { on: 'glasses' })
}
