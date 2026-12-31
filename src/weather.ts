import { location, logger, state } from 'rapp'
import { messageOf, mode } from './assistant'
import { currentSettings } from './settings'
import { askingModel } from './translate'
import { forecastWarnings, officialWarnings, type Alerts, type Hourly, type Warning } from './warnings'

// The weather where the phone is, from open-meteo.com, and official alerts from weather.gov. Neither needs
// an account or key.

type Forecast = {
  current: { temperature_2m: number; weather_code: number }
  daily: { temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: (number | null)[] }
  hourly: Hourly
}

type Place = { latitude: string; longitude: string }

const CHECK_MS = 5000
const REFRESH_MS = 30 * 60_000
const RETRY_MS = 5 * 60_000
// an official alert can be about the next minutes
const ALERTS_MS = 3 * 60_000
// older than this, no weather is better than a wrong one
const KEEP_MS = 3 * 60 * 60_000
const LOCATION_AGE_MS = 60 * 60_000
const LOCATION_WAIT_MS = 10_000

// two short lines for the home screen
export const weather = state('')
// the same as a sentence, for a question about it
let sentence = ''
// the first warning, for the home screen
export const warningLine = state('')
// called once for each new urgent one
let onUrgent: (text: string) => void = () => {}
let warnings: Warning[] = []
let place: Place | undefined
let hourly: Hourly | undefined
let alerts: Alerts = { features: [] }
let alertsAt = 0
// the Weather Service covers only the United States
let abroad = ''
let nextAt = 0
let updatedAt = 0
let fetching = false
let denied = false

export function initWeather(tellUrgent: (text: string) => void): void {
  onUrgent = tellUrgent
  setInterval(() => void check(), CHECK_MS)
  void check()
}

// Asks for the weather anew, also after the location was refused.
export function refreshWeather(): void {
  denied = false
  nextAt = 0
  alertsAt = 0
  void check()
}

export function weatherSentence(): string {
  return [sentence, ...warnings.map(({ title }) => `${title}.`)].filter(Boolean).join(' ')
}

// Undefined while nothing is known about the weather.
export function warningsText(): string | undefined {
  if (!hourly) return undefined
  return warnings.length ? warnings.map(({ title, text }) => `${title}. ${text}`).join('\n') : 'No weather warnings for the next three days.'
}

function clear(): void {
  sentence = ''
  weather.set('')
  hourly = undefined
  place = undefined
  alerts = { features: [] }
  warnings = []
  warningLine.set('')
}

async function check(): Promise<void> {
  if (!currentSettings().weather) return clear()
  if (sentence && Date.now() - updatedAt > KEEP_MS) clear()
  // the phone can refuse a second request while an answer comes in
  if (fetching || denied || mode.get() !== 'idle' || askingModel.get()) return
  if (Date.now() < nextAt) return checkAlerts()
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

async function checkAlerts(): Promise<void> {
  if (!place || !hourly || Date.now() < alertsAt) return
  fetching = true
  alertsAt = Date.now() + ALERTS_MS
  try {
    alerts = await fetchAlerts(place)
  } catch (e) {
    // the last ones still count until they end, and the forecast does without them
    logger.warn(`weather alerts: ${messageOf(e)}`)
  } finally {
    fetching = false
  }
  // it may have been switched off meanwhile
  if (currentSettings().weather && hourly) warn(hourly)
}

async function fetchAlerts({ latitude, longitude }: Place): Promise<Alerts> {
  const at = `${latitude},${longitude}`
  if (at === abroad) return { features: [] }
  // it turns down requests without a program name
  const res = await fetch(`https://api.weather.gov/alerts/active?point=${at}`, { headers: { 'user-agent': 'asklens', accept: 'application/geo+json' } })
  if (res.status === 400 || res.status === 404) {
    abroad = at
    return { features: [] }
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return JSON.parse(await res.text()) as Alerts
}

function warn(forecast: Hourly): void {
  const before = warnings.map(({ name }) => name)
  const officials = officialWarnings(alerts)
  warnings = [...officials, ...forecastWarnings(forecast, officials, before, inFahrenheit())].sort((a, b) => Number(b.urgent) - Number(a.urgent))
  warningLine.set(warnings.length ? `${warnings[0].title}${warnings.length > 1 ? `, and ${warnings.length - 1} more` : ''}` : '')
  const fresh = warnings.filter(({ name, urgent }) => urgent && !before.includes(name))
  if (fresh.length) onUrgent(fresh.map(({ title }) => title).join(', '))
}

function inFahrenheit(): boolean {
  return currentSettings().language.toUpperCase().endsWith('-US')
}

async function fetchForecast(): Promise<Forecast> {
  const fix = await location.phone.getCurrentPosition({
    accuracy: 'balanced', timeoutMs: LOCATION_WAIT_MS, maximumAgeMs: LOCATION_AGE_MS, coordinateSystem: 'wgs84',
  })
  // two decimals are about a kilometre: enough for the weather, and not an address
  place = { latitude: fix.latitude.toFixed(2), longitude: fix.longitude.toFixed(2) }
  const query = Object.entries({
    ...place,
    current: 'temperature_2m,weather_code',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    hourly: 'weather_code,wind_gusts_10m,rain,showers,snowfall,apparent_temperature',
    timeformat: 'unixtime',
    temperature_unit: inFahrenheit() ? 'fahrenheit' : 'celsius',
    timezone: 'auto',
    forecast_days: '3',
  }).map(([name, value]) => `${name}=${value}`).join('&')
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return JSON.parse(await res.text()) as Forecast
}

function show({ current, daily, hourly: hours }: Forecast): void {
  // switched off while it was on its way
  if (!currentSettings().weather) return
  const now = `${Math.round(current.temperature_2m)}°`
  const sky = skyOf(current.weather_code)
  const range = `${Math.round(daily.temperature_2m_min[0])}° to ${Math.round(daily.temperature_2m_max[0])}°`
  const rain = daily.precipitation_probability_max[0]
  updatedAt = Date.now()
  hourly = hours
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
