const NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const UNITS = { h: 60 * 60_000, m: 60_000, s: 1000 }
const PART = /^(?:and )?(?:(.+?) )?(hour|hr|minute|min|second|sec)s?( and a half)?(?: |$)/

// Milliseconds for "5 minutes", "an hour and a half" or "one hour twenty minutes".
export function duration(text: string): number | undefined {
  let rest = text.toLowerCase().replace(/-/g, ' ').trim()
  let ms = 0
  while (rest) {
    const part = PART.exec(rest)
    if (!part) return undefined
    const [all, count = 'a', unit, half] = part
    const number = amount(count)
    if (number === undefined) return undefined
    ms += (number + (half ? 0.5 : 0)) * UNITS[unit[0] as keyof typeof UNITS]
    rest = rest.slice(all.length)
  }
  return ms > 0 ? ms : undefined
}

function amount(text: string): number | undefined {
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  if (/^half( an?)?$/.test(text)) return 0.5
  if (/^an?$/.test(text)) return 1
  if (text.endsWith(' and a half')) {
    const whole = amount(text.slice(0, -' and a half'.length))
    return whole === undefined ? undefined : whole + 0.5
  }
  const [first, second, ...more] = text.split(' ')
  if (second === undefined && NUMBERS.includes(first)) return NUMBERS.indexOf(first)
  const tens = TENS.indexOf(first)
  if (tens < 2 || more.length) return undefined
  if (second === undefined) return tens * 10
  const ones = NUMBERS.indexOf(second)
  return ones > 0 && ones < 10 ? tens * 10 + ones : undefined
}

export function spoken(ms: number): string {
  const seconds = Math.round(ms / 1000)
  const parts: [number, string][] = [[Math.floor(seconds / 3600), 'hour'], [Math.floor(seconds / 60) % 60, 'minute'], [seconds % 60, 'second']]
  return parts.filter(([count]) => count).map(([count, unit]) => `${count} ${unit}${count === 1 ? '' : 's'}`).join(' ')
}
