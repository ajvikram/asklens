import { Button, Column, Dimension, Row, Scroll, Space, Text, TextField, UIScene, phoneShell, state, type State, type UI } from 'rapp'
import { answer, clearConversation, hasHistory, messageOf, press, question, status } from './assistant'
import { httpProblem } from './chat'
import { closeMenu, openMenu } from './handsFree'
import { trySensor } from './headWake'
import { apiUrl, authHeaders, currentSettings, saveSettings, validateSettings, type Settings } from './settings'
import { stopSpeaking } from './speech'
import { closeTranslate, openTranslate, translating } from './translate'
import { refreshWeather } from './weather'
import { sports, startWorkout, type Sport } from './workout'

const colors = { label: 0xa8a8a8, text: 0xf4f4f4, accent: 0x9de9c6 }
// as many model names as fit under the button
const MODELS_SHOWN = 12

function Field(label: string, bind: State<string>, placeholder: string, options: { secret?: boolean; lines?: number } = {}): UI {
  return Column({}, [
    Text({ str: label }).style({ fontSize: 13, textColor: colors.label }),
    Space(4),
    TextField({
      bind,
      placeholder,
      obscureText: options.secret ?? false,
      multiline: (options.lines ?? 1) > 1,
      maxLines: options.lines ?? 1,
    }).style({ width: Dimension.percent(1) }),
    Space(12),
  ])
}

function wide(label: string | State<string>, run: () => void): UI {
  return Button({ label }).design({ kind: 'secondary' }).style({ width: 150 }).onClick(run)
}

function sportRow([first, second]: Sport[]): UI {
  return Row({}, [wide(first, () => startWorkout(first)), Space(12), wide(second, () => startWorkout(second))])
}

export class PhoneScene extends UIScene {
  private readonly fields = {
    baseUrl: state(''),
    model: state(''),
    apiKey: state(''),
    language: state(''),
    translateFrom: state(''),
    systemPrompt: state(''),
    extraJson: state(''),
    voiceModel: state(''),
    voice: state(''),
  }
  private readonly result = state('')
  private readonly voiceLabel = state('')
  private readonly handsFreeLabel = state('')
  private readonly weatherLabel = state('')
  private readonly darkLabel = state('')
  private readonly darkProblem = state('')
  private readonly inSettings = state(false)

  protected override onCreate(): void {
    const s = currentSettings()
    for (const [name, field] of this.each()) field.set(s[name])
    this.showSwitches()
    phoneShell.onBack(() => this.openSettings(false))
  }

  private each() {
    return Object.entries(this.fields) as [keyof PhoneScene['fields'], State<string>][]
  }

  private typed(): Settings {
    const typed = Object.fromEntries(this.each().map(([name, field]) => [name, field.get().trim()]))
    return { ...currentSettings(), ...typed }
  }

  private showSwitches(): void {
    this.voiceLabel.set(currentSettings().speakAnswers ? 'Voice: on' : 'Voice: off')
    this.handsFreeLabel.set(currentSettings().handsFree ? 'Hands-free: on' : 'Hands-free: off')
    this.weatherLabel.set(currentSettings().weather ? 'Weather: on' : 'Weather: off')
    this.darkLabel.set(currentSettings().darkLens ? 'Dark lens: on' : 'Dark lens: off')
  }

  private async store(next: Settings): Promise<boolean> {
    try {
      await saveSettings(next)
      this.showSwitches()
      return true
    } catch (e) {
      this.result.set(`Save failed: ${messageOf(e)}`)
      return false
    }
  }

  private async toggleHandsFree(): Promise<void> {
    const s = currentSettings()
    if (!(await this.store({ ...s, handsFree: !s.handsFree }))) return
    if (s.handsFree) closeMenu()
    else openMenu()
  }

  private async toggleVoice(): Promise<void> {
    const s = currentSettings()
    if (s.speakAnswers) stopSpeaking()
    await this.store({ ...s, speakAnswers: !s.speakAnswers })
  }

  private async toggleWeather(): Promise<void> {
    const s = currentSettings()
    if (await this.store({ ...s, weather: !s.weather })) refreshWeather()
  }

  private async toggleDark(): Promise<void> {
    const s = currentSettings()
    this.darkProblem.set('')
    if (!(await this.store({ ...s, darkLens: !s.darkLens })) || s.darkLens) return
    if (!(await trySensor())) this.darkProblem.set('The motion sensor did not start. Until it does, only the crown lights the lens.')
  }

  private async save(): Promise<void> {
    const next = this.typed()
    const problem = validateSettings(next)
    if (problem) return this.result.set(problem)
    if (await this.store(next)) this.result.set('Saved')
  }

  // Asks the server for its models, which tests the address and the key as well.
  private async test(): Promise<void> {
    const next = this.typed()
    const problem = validateSettings(next)
    if (problem) return this.result.set(problem)
    this.result.set('Asking the server')
    try {
      const res = await fetch(apiUrl('/models', next.baseUrl), { headers: authHeaders(next.apiKey) })
      const body = await res.text()
      if (!res.ok) return this.result.set(httpProblem(res.status, body))
      const models = ((JSON.parse(body) as { data?: { id: string }[] }).data ?? []).map(({ id }) => id)
      const known = !next.model || models.includes(next.model)
      this.result.set(`${known ? 'It works.' : `It answers, but has no model "${next.model}".`} Models: ${models.slice(0, MODELS_SHOWN).join(', ')}${models.length > MODELS_SHOWN ? `, and ${models.length - MODELS_SHOWN} more` : ''}`)
    } catch (e) {
      this.result.set(`Can't reach the server: ${messageOf(e)}`)
    }
  }

  private openSettings(open: boolean): void {
    this.inSettings.set(open)
    void phoneShell.setPage(open ? 'Settings' : 'AskLens', open)
  }

  protected override buildContent(): UI {
    return Scroll({ axis: 'vertical' }, [
      Column({}, [
        this.inSettings.get() ? this.settingsPage() : this.homePage(),
      ]).style({ width: Dimension.percent(1), padding: 16 }),
    ]).style({ width: Dimension.percent(1), height: Dimension.percent(1) })
  }

  private homePage(): UI {
    return Column({}, [
      Text({ str: status }).style({ width: Dimension.percent(1), fontSize: 15, textColor: colors.accent }),
      Space(8),
      Text({ str: question }).style({ width: Dimension.percent(1), fontSize: 15, textColor: colors.label }),
      Space(6),
      Text({ str: answer }).style({ width: Dimension.percent(1), fontSize: 17, textColor: colors.text }),
      Space(12),
      Row({}, [
        Button({ label: 'Ask' }).design({ kind: 'primary' }).style({ width: 150 }).onClick(press),
        Space(12),
        hasHistory.get() ? wide('New chat', clearConversation) : Space(0),
      ]),
      Space(24),
      Row({}, [
        wide(this.handsFreeLabel, () => void this.toggleHandsFree()),
        Space(12),
        wide(this.voiceLabel, () => void this.toggleVoice()),
      ]),
      Space(12),
      Row({}, [
        wide(this.weatherLabel, () => void this.toggleWeather()),
        Space(12),
        wide(this.darkLabel, () => void this.toggleDark()),
      ]),
      Space(12),
      Row({}, [
        wide('Translate', () => (translating.get() ? closeTranslate() : openTranslate())),
        Space(12),
        wide('Settings', () => this.openSettings(true)),
      ]),
      Space(24),
      Text({ str: 'Track a workout. Keep this page open and the phone unlocked: the position stops when it locks.' }).style({ width: Dimension.percent(1), fontSize: 13, textColor: colors.label }),
      Space(8),
      sportRow(sports.slice(0, 2)),
      Space(12),
      sportRow(sports.slice(2)),
      Text({ str: this.darkProblem }).style({ width: Dimension.percent(1), fontSize: 14, textColor: colors.label }),
      Space(12),
      Text({ str: 'Weather by Open-Meteo.com, warnings also by weather.gov in the US, for about where this phone is.' }).style({ width: Dimension.percent(1), fontSize: 12, textColor: colors.label }),
    ]).style({ width: Dimension.percent(1) })
  }

  private settingsPage(): UI {
    const { fields } = this
    return Column({}, [
      Field('Endpoint (OpenAI-compatible, usually ends in /v1)', fields.baseUrl, 'https://host/v1'),
      Field('Model (Ollama and cloud providers need one)', fields.model, 'Test lists the names'),
      Field('API key (blank if none)', fields.apiKey, 'sk-...', { secret: true }),
      Field('Speech language', fields.language, 'en-US'),
      Field('Translate from (what others speak)', fields.translateFrom, 'es-ES'),
      Field('System prompt', fields.systemPrompt, 'How the assistant should answer', { lines: 4 }),
      Field('Extra request JSON (optional)', fields.extraJson, '{"temperature":0.3}', { lines: 3 }),
      Field('Voice model (for Voice: on)', fields.voiceModel, 'tts-1'),
      Field('Voice name', fields.voice, 'alloy'),
      Row({}, [
        Button({ label: 'Save' }).design({ kind: 'primary' }).style({ width: 150 }).onClick(() => void this.save()),
        Space(12),
        wide('Test', () => void this.test()),
      ]),
      Space(8),
      Text({ str: this.result }).style({ width: Dimension.percent(1), fontSize: 14, textColor: colors.label }),
      Space(24),
      wide('Back', () => this.openSettings(false)),
    ]).style({ width: Dimension.percent(1) })
  }
}
