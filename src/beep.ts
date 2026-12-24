const RATE = 8000
const HERTZ = 880
const BEEPS = 6
// each beep is followed by as much silence
const BEEP_SAMPLES = RATE / 5
const LOUDNESS = 0.6 * 0x7fff
const HEADER = 44

// A WAV file with a few short beeps, 16-bit mono.
export function beeps(): Uint8Array {
  const samples = BEEPS * 2 * BEEP_SAMPLES
  const bytes = new Uint8Array(HEADER + samples * 2)
  const view = new DataView(bytes.buffer)
  const word = (at: number, text: string) => [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)))
  word(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  word(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  word(36, 'data')
  view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) {
    const on = i % (2 * BEEP_SAMPLES) < BEEP_SAMPLES
    view.setInt16(HEADER + i * 2, on ? Math.sin(2 * Math.PI * HERTZ * i / RATE) * LOUDNESS : 0, true)
  }
  return bytes
}
