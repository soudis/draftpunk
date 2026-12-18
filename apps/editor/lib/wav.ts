// Audio for dictation: the browser records float samples at its own rate; speech to text takes a 16-bit PCM WAV.
// 16 kHz mono is 32 KB a second, so two minutes stay under 4 MB.

/** The rate the recording is sent at. */
export const SPEECH_RATE = 16_000

/** The longest recording speech to text takes, in seconds. */
export const MAX_RECORDING_SECONDS = 120

/** A shorter recording holds no words worth sending. */
export const MIN_RECORDING_SECONDS = 0.5

/** The recorded pieces as one run of samples. */
export function joinSamples(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const joined = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.length
  }
  return joined
}

/**
 * Samples at another rate. Going down, each new sample is the mean of the old ones it covers, which keeps most
 * of the high tones that would otherwise fold into speech. Going up, it draws a line between neighbours.
 */
export function resample(samples: Float32Array, fromRate: number, toRate = SPEECH_RATE): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples.slice()
  const ratio = fromRate / toRate
  const length = Math.floor(samples.length / ratio)
  const out = new Float32Array(length)
  if (ratio > 1) {
    for (let index = 0; index < length; index += 1) {
      const start = Math.floor(index * ratio)
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((index + 1) * ratio)))
      let sum = 0
      for (let at = start; at < end; at += 1) sum += samples[at]
      out[index] = sum / (end - start)
    }
    return out
  }
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio
    const before = Math.floor(position)
    const after = Math.min(samples.length - 1, before + 1)
    const weight = position - before
    out[index] = samples[before] * (1 - weight) + samples[after] * weight
  }
  return out
}

/** The loudest sample, from 0 to 1. */
export function peak(samples: Float32Array): number {
  let loudest = 0
  for (const sample of samples) loudest = Math.max(loudest, Math.abs(sample))
  return loudest
}

/** Mono samples as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate = SPEECH_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index))
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  })
  return bytes
}

/** The rate and length of a 16-bit PCM WAV file, or null when the bytes are not one. */
export function readWavHeader(bytes: Uint8Array): { sampleRate: number; channels: number; seconds: number } | null {
  if (bytes.length < 44) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (text(0) !== 'RIFF' || text(8) !== 'WAVE' || text(12) !== 'fmt ') return null
  if (view.getUint16(20, true) !== 1 || view.getUint16(34, true) !== 16) return null
  const channels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  if (channels < 1 || sampleRate <= 0) return null
  return { sampleRate, channels, seconds: (bytes.length - 44) / (sampleRate * channels * 2) }
}

/** What a recording turns into before it is sent: 16 kHz, at most two minutes, or why it is not worth sending. */
export function prepareRecording(chunks: Float32Array[], rate: number): { wav: Uint8Array; seconds: number } | { problem: 'short' | 'silent' } {
  const samples = resample(joinSamples(chunks), rate, SPEECH_RATE).subarray(0, MAX_RECORDING_SECONDS * SPEECH_RATE)
  const seconds = samples.length / SPEECH_RATE
  if (seconds < MIN_RECORDING_SECONDS) return { problem: 'short' }
  if (peak(samples) < 0.01) return { problem: 'silent' }
  return { wav: encodeWav(samples, SPEECH_RATE), seconds }
}
