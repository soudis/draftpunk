// Recording plain samples from the microphone for dictation. MediaRecorder gives webm or mp4, which speech to text
// does not take, so the samples are taken from Web Audio and made into a WAV by lib/wav.ts.

export type Recorder = { stop: () => { chunks: Float32Array[]; rate: number } }

const WORKLET = `class DictationRecorder extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(4096); this.filled = 0 }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.filled++] = channel[i]
        if (this.filled === this.buffer.length) { this.port.postMessage(this.buffer.slice(0)); this.filled = 0 }
      }
    }
    return true
  }
}
registerProcessor('dictation-recorder', DictationRecorder)
`

type AudioContextClass = typeof AudioContext

function audioContextClass(): AudioContextClass | null {
  if (typeof window === 'undefined') return null
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextClass }).webkitAudioContext ?? null
}

/** Whether this browser can record plain samples from a microphone. getUserMedia needs HTTPS or localhost. */
export function browserCanRecord(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function' && audioContextClass() !== null
}

export async function startRecorder(): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
  try {
    return await recordFrom(stream)
  } catch (error) {
    // The microphone is open now: whatever failed after, it is closed again.
    for (const track of stream.getTracks()) track.stop()
    throw error
  }
}

async function recordFrom(stream: MediaStream): Promise<Recorder> {
  const Context = audioContextClass() as AudioContextClass
  const context = new Context()
  const source = context.createMediaStreamSource(stream)
  const chunks: Float32Array[] = []
  let node: AudioNode
  try {
    // An AudioWorklet records off the main thread. An older browser falls back to the ScriptProcessor below.
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
    try {
      await context.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const worklet = new AudioWorkletNode(context, 'dictation-recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => chunks.push(event.data)
    node = worklet
  } catch {
    const processor = context.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
    node = processor
  }
  source.connect(node)
  // The node writes silence; it is connected so the browser keeps running it.
  node.connect(context.destination)
  if (context.state === 'suspended') await context.resume().catch(() => {})
  return {
    stop() {
      source.disconnect()
      node.disconnect()
      for (const track of stream.getTracks()) track.stop()
      void context.close().catch(() => {})
      return { chunks, rate: context.sampleRate }
    },
  }
}
