// What the weather is about to do that is worth a warning: official alerts of the US National Weather
// Service, and what the forecast says beyond them, which works everywhere.

export type Warning = { name: string; title: string; text: string; urgent: boolean }

type Official = Warning & { from: number; until: number }

export type Alerts = {
  features: { properties: {
    event: string; status: string; messageType: string; description?: string | null
    onset?: string | null; effective: string; ends?: string | null; expires: string
  } }[]
}

export type Hourly = {
  time: number[]
  weather_code: (number | null)[]
  // km/h, mm and cm, whatever the unit of the temperature
  wind_gusts_10m: (number | null)[]
  rain: (number | null)[]
  showers: (number | null)[]
  snowfall: (number | null)[]
  apparent_temperature: (number | null)[]
}

type Hour = { at: number; gust: number; rain: number; snow: number; code: number; feels: number | null }

type Kind = {
  name: string
  // the hour to name is the one with the most of this
  worst: (hour: Hour) => number
  // ease below 1 keeps a warning that is there already, so a forecast near the limit does not come and go
  enough: (hours: Hour[], ease: number) => boolean
  tell: (hours: Hour[]) => string
  // official alerts that say it already
  covers: RegExp
}

const HOUR_MS = 60 * 60_000
const DAYS_MS = 3 * 24 * HOUR_MS
const KEEP_EASE = 0.8
const MOST_TEXT = 300
const MM_PER_INCH = 25.4
const KM_PER_MILE = 1.609
// freezing drizzle and freezing rain in the WMO weather codes, which end with thunderstorms with hail
const FREEZING = [56, 57, 66, 67]
const HAIL = 96

// little time to act
const URGENT = /^(?:Tornado|Flash Flood|Severe Thunderstorm|Extreme Wind|Snow Squall|Blizzard|Ice Storm|Hurricane|Storm Surge|Tsunami) Warning$/
const OFFICIAL = /(?:Warning|Watch|Advisory)$/
const AT_SEA = /Craft|Surf|Seas|Low Water|Gale|Spray|Brisk/

const feelsOf = (hours: Hour[]) => hours.flatMap(({ feels }) => (feels === null ? [] : [feels]))
const most = (hours: Hour[], part: 'gust' | 'code') => Math.max(...hours.map(h => h[part]))
const sum = (hours: Hour[], part: 'rain' | 'snow') => hours.reduce((all, h) => all + h[part], 0)
const degrees = (fahrenheit: number, us: boolean) => (us ? fahrenheit : (fahrenheit - 32) * 5 / 9)

function kinds(us: boolean): Kind[] {
  const inches = (mm: number) => (us ? `${(mm / MM_PER_INCH).toFixed(1)} inches` : `${Math.round(mm)} mm`)
  return [
    {
      name: 'High wind', covers: /Wind|Hurricane|Tropical Storm|Blizzard/, worst: h => h.gust, enough: (hours, ease) => most(hours, 'gust') >= 72 * ease,
      tell: hours => `Gusts up to ${us ? `${Math.round(most(hours, 'gust') / KM_PER_MILE)} mph` : `${Math.round(most(hours, 'gust'))} km/h`}`,
    },
    {
      name: 'Heavy rain', covers: /Flood|Hurricane|Tropical Storm/, worst: h => h.rain, enough: (hours, ease) => sum(hours, 'rain') >= 25 * ease,
      tell: hours => `About ${inches(sum(hours, 'rain'))} of rain`,
    },
    {
      name: 'Snow', covers: /Winter|Snow|Blizzard/, worst: h => h.snow, enough: (hours, ease) => sum(hours, 'snow') >= 2.5 * ease,
      tell: hours => `About ${us ? inches(sum(hours, 'snow') * 10) : `${Math.round(sum(hours, 'snow'))} cm`} of snow`,
    },
    { name: 'Freezing rain', covers: /Ice|Winter|Freezing/, worst: h => Number(FREEZING.includes(h.code)), enough: hours => hours.some(h => FREEZING.includes(h.code)), tell: () => 'Roads and steps can be icy' },
    { name: 'Hail', covers: /Thunderstorm|Tornado/, worst: h => h.code, enough: hours => most(hours, 'code') >= HAIL, tell: () => 'Thunderstorms with hail' },
    {
      name: 'Extreme heat', covers: /Heat/, worst: h => h.feels ?? -Infinity, enough: (hours, ease) => Math.max(...feelsOf(hours)) >= degrees(100 - (1 - ease) * 10, us),
      tell: hours => `Feels like ${Math.round(Math.max(...feelsOf(hours)))}°`,
    },
    {
      name: 'Extreme cold', covers: /Cold|Chill/, worst: h => -(h.feels ?? Infinity), enough: (hours, ease) => Math.min(...feelsOf(hours)) <= degrees((1 - ease) * 10, us),
      tell: hours => `Feels like ${Math.round(Math.min(...feelsOf(hours)))}°`,
    },
  ]
}

function dayOf(at: number): string {
  return new Date(at).toLocaleDateString('en-US', { weekday: 'long' })
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(':00', '')
}

export function officialWarnings({ features }: Alerts, now = Date.now()): Official[] {
  const found = new Map<string, Official>()
  for (const { properties: p } of features) {
    const from = Date.parse(p.onset ?? p.effective)
    const until = Date.parse(p.ends ?? p.expires)
    if (p.status !== 'Actual' || p.messageType === 'Cancel' || !OFFICIAL.test(p.event) || AT_SEA.test(p.event) || found.has(p.event)) continue
    if (until <= now || from > now + DAYS_MS) continue
    // the Weather Service writes "* WHAT...", "* WHERE..." and so on
    const what = (/\* WHAT\.\.\.([\s\S]*?)(?:\n\n\*|$)/.exec(p.description ?? '')?.[1] ?? p.description ?? '').replace(/\s+/g, ' ').trim()
    const start = from > now ? `From ${dayOf(from)} ${timeOf(from)} until` : 'Until'
    found.set(p.event, {
      name: p.event, title: `${p.event} ${dayOf(Math.max(from, now))}`, urgent: URGENT.test(p.event), from, until,
      text: `${start} ${dayOf(until)} ${timeOf(until)}. ${what.length > MOST_TEXT ? `${what.slice(0, MOST_TEXT)}...` : what}`,
    })
  }
  return [...found.values()]
}

// before: the names of the warnings that are there already
export function forecastWarnings(hourly: Hourly, officials: Official[], before: string[], us: boolean, now = Date.now()): Warning[] {
  const days = new Map<string, Hour[]>()
  hourly.time.forEach((seconds, i) => {
    const at = seconds * 1000
    if (at <= now - HOUR_MS) return
    const day = dayOf(at)
    days.set(day, [...(days.get(day) ?? []), {
      at, gust: hourly.wind_gusts_10m[i] ?? 0, rain: (hourly.rain[i] ?? 0) + (hourly.showers[i] ?? 0),
      snow: hourly.snowfall[i] ?? 0, code: hourly.weather_code[i] ?? 0, feels: hourly.apparent_temperature[i] ?? null,
    }])
  })
  return [...days].flatMap(([day, hours]) => kinds(us).flatMap(({ name, worst, enough, tell, covers }) => {
    const title = `${name} ${day}`
    if (!enough(hours, before.includes(title) ? KEEP_EASE : 1)) return []
    const until = hours[hours.length - 1].at + HOUR_MS
    if (officials.some(o => covers.test(o.name) && o.from < until && o.until > hours[0].at)) return []
    const peak = hours.reduce((top, hour) => (worst(hour) > worst(top) ? hour : top))
    return [{ name: title, title, text: `${tell(hours)}, most around ${timeOf(peak.at)}.`, urgent: false }]
  }))
}
