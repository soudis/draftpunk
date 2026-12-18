import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeWav, joinSamples, MAX_RECORDING_SECONDS, prepareRecording, readWavHeader, resample, SPEECH_RATE } from './wav'

function tone(seconds: number, rate: number, hz = 220, level = 0.5): Float32Array {
  const samples = new Float32Array(Math.round(seconds * rate))
  for (let index = 0; index < samples.length; index += 1) samples[index] = level * Math.sin((2 * Math.PI * hz * index) / rate)
  return samples
}

test('a WAV has the 44-byte PCM header, 16 kHz mono 16-bit, and two bytes a sample', () => {
  const wav = encodeWav(new Float32Array([0, 1, -1, 0.5, 2, -2]), 16_000)
  assert.equal(wav.length, 44 + 12)
  const view = new DataView(wav.buffer)
  const text = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4))
  assert.equal(text(0), 'RIFF')
  assert.equal(view.getUint32(4, true), 36 + 12)
  assert.equal(text(8), 'WAVE')
  assert.equal(text(12), 'fmt ')
  assert.equal(view.getUint32(16, true), 16)
  assert.equal(view.getUint16(20, true), 1, 'PCM')
  assert.equal(view.getUint16(22, true), 1, 'mono')
  assert.equal(view.getUint32(24, true), 16_000)
  assert.equal(view.getUint32(28, true), 32_000, 'bytes a second')
  assert.equal(view.getUint16(32, true), 2)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(text(36), 'data')
  assert.equal(view.getUint32(40, true), 12)
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((index) => view.getInt16(44 + index * 2, true)), [0, 32767, -32768, 16383, 32767, -32768], 'clamped to the 16-bit range')
  assert.deepEqual(readWavHeader(wav), { sampleRate: 16_000, channels: 1, seconds: 6 / 16_000 })
  assert.equal(readWavHeader(new Uint8Array(60)), null)
  assert.equal(readWavHeader(new TextEncoder().encode('OggS'.padEnd(64, '\0'))), null)
})

test('48 kHz and 44.1 kHz recordings come down to 16 kHz with their length and their tone', () => {
  const second48 = resample(tone(1, 48_000), 48_000)
  assert.equal(second48.length, 16_000)
  const second44 = resample(tone(1, 44_100), 44_100)
  assert.equal(second44.length, 16_000)
  // A slow tone keeps its level; averaging the samples it covers does not flatten it.
  const loudest = second44.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
  assert.ok(loudest > 0.48 && loudest <= 0.5, `peak ${loudest}`)
  // A constant stays the constant.
  assert.ok(resample(new Float32Array(4800).fill(0.25), 48_000).every((sample) => Math.abs(sample - 0.25) < 1e-6))
  // The same rate is a copy, and a lower rate is drawn up.
  const same = new Float32Array([0.1, 0.2])
  assert.deepEqual([...resample(same, 16_000)], [...same])
  assert.notEqual(resample(same, 16_000), same)
  const up = resample(new Float32Array([0, 1, 0, -1]), 8_000)
  assert.equal(up.length, 8)
  assert.ok(Math.abs(up[1] - 0.5) < 1e-6)
  assert.deepEqual([...joinSamples([new Float32Array([1]), new Float32Array([2, 3])])], [1, 2, 3])
})

test('a recording is cut at two minutes, and a short or silent one is not sent', () => {
  const long = prepareRecording([tone(130, 16_000)], 16_000)
  assert.ok('wav' in long)
  assert.equal(long.seconds, MAX_RECORDING_SECONDS)
  assert.equal(long.wav.length, 44 + MAX_RECORDING_SECONDS * SPEECH_RATE * 2)
  assert.ok(long.wav.length < 4 * 1024 * 1024, 'two minutes stay under 4 MB')
  const chunks = [tone(0.5, 48_000), tone(0.5, 48_000)]
  const spoken = prepareRecording(chunks, 48_000)
  assert.ok('wav' in spoken && spoken.seconds === 1)
  assert.deepEqual(prepareRecording([tone(0.3, 48_000)], 48_000), { problem: 'short' })
  assert.deepEqual(prepareRecording([new Float32Array(48_000 * 2)], 48_000), { problem: 'silent' })
})
