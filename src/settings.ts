import { storage } from 'rapp'
import { built } from './local'

export type Settings = {
  baseUrl: string
  model: string
  apiKey: string
  language: string
  // what others speak, for the translation
  translateFrom: string
  systemPrompt: string
  // joins every chat request, for options such as {"temperature":0.3}
  extraJson: string
  speakAnswers: boolean
  voiceModel: string
  voice: string
  // the mic opens by itself, buttons answer to their names, and a pause sends the question
  handsFree: boolean
  // on the home screen, for where the phone is
  weather: boolean
  // the unused home screen goes dark until the head goes up or the crown is pressed
  darkLens: boolean
}

const STORAGE_KEY = 'settings'

export const defaultSettings: Settings = {
  baseUrl: built.baseUrl,
  model: built.model,
  apiKey: '',
  language: 'en-US',
  translateFrom: 'es-ES',
  systemPrompt:
    'You answer on a small monochrome glasses display. Reply in plain text, no markdown, ' +
    'at most three short sentences unless asked for more.',
  extraJson: '',
  speakAnswers: false,
  voiceModel: 'tts-1',
  voice: 'alloy',
  handsFree: true,
  weather: true,
  darkLens: false,
}

let current: Settings = { ...defaultSettings }

export function currentSettings(): Settings {
  return current
}

// Miles and Fahrenheit for American English, else kilometers and Celsius.
export function usUnits(): boolean {
  return current.language.toUpperCase().endsWith('-US')
}

export async function loadSettings(): Promise<void> {
  const saved = await storage.get(STORAGE_KEY)
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return
  const known = Object.entries(defaultSettings).map(([key, usual]) => [key, typeof saved[key] === typeof usual ? saved[key] : usual])
  const loaded = Object.fromEntries(known) as Settings
  // a new build for another server: the saved address can no longer be reached
  if (!canReach(loaded.baseUrl)) Object.assign(loaded, { baseUrl: built.baseUrl, model: built.model, apiKey: '' })
  current = loaded
}

export async function saveSettings(s: Settings): Promise<void> {
  await storage.set(STORAGE_KEY, s)
  current = { ...s }
}

// RayNeo's app only lets an rApp reach the https hosts that were in its manifest when it was built.
function canReach(url: string): boolean {
  const host = /^https:\/\/([^/:\s]+)(?::443)?(?:\/|$)/i.exec(url)?.[1]
  return host !== undefined && built.hosts.includes(host.toLowerCase())
}

// Returns an error message, or null when the settings are usable.
export function validateSettings(s: Settings): string | null {
  if (!/^https:\/\//i.test(s.baseUrl)) return 'The endpoint must start with https://'
  if (!canReach(s.baseUrl)) return `This build can only reach ${built.hosts.join(', ')}. Run "npm run setup" with the new address and build again.`
  // speechRecognition rejects tags like "en"; it needs language-REGION
  if (![s.language, s.translateFrom].every(tag => /^[a-z]{2,3}-[A-Za-z]{2,8}$/.test(tag))) return 'A language must look like en-US'
  if (s.extraJson) {
    try {
      const extra: unknown = JSON.parse(s.extraJson)
      if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return 'Extra JSON must be an object'
    } catch {
      return 'Extra JSON is not valid JSON'
    }
  }
  return null
}

export function apiUrl(path: string, baseUrl = current.baseUrl): string {
  return baseUrl.replace(/\/+$/, '') + path
}

export function authHeaders(apiKey = current.apiKey): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {}
}
