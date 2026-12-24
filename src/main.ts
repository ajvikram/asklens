import { appContext, phoneShell } from 'rapp'
import { initAssistant } from './assistant'
import { GlassesScene } from './GlassesScene'
import { initHandsFree } from './handsFree'
import { initHome } from './home'
import { PhoneScene } from './PhoneScene'

export async function main(argv: string[]) {
  await initAssistant()
  await appContext.runScene(GlassesScene, { on: 'glasses' })
  await phoneShell.setPage('AskLens')
  await appContext.runScene(PhoneScene, { on: 'phone' })
  initHandsFree()
  await initHome()
}
