import { location, logger, state } from 'rapp'
import { messageOf, mode } from './assistant'
import { currentSettings } from './settings'

// The weather where the phone is, from open-meteo.com, which needs no account or key.

type Forecast = {
  current: { temperature_2m: number; weather_code: number }
  daily: { temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: (number | null)[] }
}

const CHECK_MS = 5000
const REFRESH_MS = 30 * 60_000
const RETRY_MS = 5 * 60_000
// older than this, no weather is better than a wrong one
const KEEP_MS = 3 * 60 * 60_000
const LOCATION_AGE_MS = 60 * 60_000
const LOCATION_WAIT_MS = 10_000

// two short lines for the home screen
export const weather = state('')
// the same as a sentence, for a question about it
let sentence = ''
let nextAt = 0
let updatedAt = 0
let fetching = false
let denied = false

export function initWeather(): void {
  setInterval(() => void check(), CHECK_MS)
  void check()
}

// Asks for the weather anew, also after the location was refused.
export function refreshWeather(): void {
  denied = false
  nextAt = 0
  void check()
}

export function weatherSentence(): string {
  return sentence
}

function clear(): void {
  sentence = ''
  weather.set('')
}

async function check(): Promise<void> {
  if (!currentSettings().weather) return clear()
  if (sentence && Date.now() - updatedAt > KEEP_MS) clear()
  // the phone can refuse a second request while an answer comes in
  if (fetching || denied || Date.now() < nextAt || mode.get() !== 'idle') return
  fetching = true
  nextAt = Date.now() + RETRY_MS
  try {
    show(await fetchForecast())
    nextAt = Date.now() + REFRESH_MS
  } catch (e) {
    denied = (e as { code?: unknown } | undefined)?.code === 'PERMISSION_DENIED'
    logger.warn(`weather: ${messageOf(e)}`)
  } finally {
    fetching = false
  }
}

async function fetchForecast(): Promise<Forecast> {
  const fix = await location.phone.getCurrentPosition({
    accuracy: 'balanced', timeoutMs: LOCATION_WAIT_MS, maximumAgeMs: LOCATION_AGE_MS, coordinateSystem: 'wgs84',
  })
  const query = Object.entries({
    // two decimals are about a kilometre: enough for the weather, and not an address
    latitude: fix.latitude.toFixed(2),
    longitude: fix.longitude.toFixed(2),
    current: 'temperature_2m,weather_code',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    temperature_unit: currentSettings().language.toUpperCase().endsWith('-US') ? 'fahrenheit' : 'celsius',
    timezone: 'auto',
    forecast_days: '1',
  }).map(([name, value]) => `${name}=${value}`).join('&')
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return JSON.parse(await res.text()) as Forecast
}

function show({ current, daily }: Forecast): void {
  // switched off while it was on its way
  if (!currentSettings().weather) return
  const now = `${Math.round(current.temperature_2m)}°`
  const sky = skyOf(current.weather_code)
  const range = `${Math.round(daily.temperature_2m_min[0])}° to ${Math.round(daily.temperature_2m_max[0])}°`
  const rain = daily.precipitation_probability_max[0]
  updatedAt = Date.now()
  sentence = `Now ${now}, ${sky}. Today ${range}${rain === null ? '' : `, ${rain}% chance of rain or snow`}.`
  weather.set(`${now} ${sky}\n${range}`)
}

// WMO weather codes
function skyOf(code: number): string {
  if (code === 0) return 'clear'
  if (code <= 2) return 'some clouds'
  if (code === 3) return 'cloudy'
  if (code <= 48) return 'fog'
  if (code <= 57) return 'drizzle'
  if (code <= 67) return 'rain'
  if (code <= 77) return 'snow'
  if (code <= 82) return 'showers'
  if (code <= 86) return 'snow showers'
  return 'thunderstorm'
}
