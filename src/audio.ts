import { convertFileSrc, isTauri } from '@tauri-apps/api/core'

export type Track = {
  id: string
  name: string
  duration: number
  peaks: number[]
  audioUrl: string
}
export type Stem = 'electric' | 'lead' | 'rhythm' | 'vocals' | 'bass' | 'drums'
export type Scope = 'full' | 'range' | 'solo'
export type Bounds = { start: number; end: number }
export const desktop = isTauri()

export function playableUrl(path: string) {
  return desktop ? convertFileSrc(path) : path
}

export function clock(seconds: number, precision = false) {
  const value = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const tenths = Math.floor(value * 10 + 1e-7)
  const minutes = Math.floor(tenths / 600)
  const rest = String(Math.floor(tenths / 10) % 60).padStart(2, '0')
  return minutes + ':' + rest + (precision ? '.' + tenths % 10 : '')
}

export function readTime(value: string) {
  const match = value.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/)
  if (!match) return NaN
  const seconds = Number(match[2])
  if (match[1] && seconds >= 60) return NaN
  return Number(match[1] || 0) * 60 + seconds
}

export async function readBrowserFile(file: File): Promise<Track> {
  const audio = new AudioContext()
  try {
    const data = await audio.decodeAudioData(await file.arrayBuffer())
    const channels = Array.from({ length: data.numberOfChannels }, (_, ch) => data.getChannelData(ch))
    const count = Math.min(640, data.length)
    const peaks: number[] = []
    for (let i = 0; i < count; i++) {
      const first = Math.ceil(i * data.length / count)
      const last = Math.ceil((i + 1) * data.length / count)
      let peak = 0
      let energy = 0
      for (let j = first; j < last; j++) {
        for (const channel of channels) {
          const sample = channel[j]
          peak = Math.max(peak, Math.abs(sample))
          energy += sample * sample
        }
      }
      // Match the desktop envelope calculation in waveform.rs.
      const rms = Math.sqrt(energy / ((last - first) * channels.length))
      peaks.push(Math.min(1, .9 * rms + .1 * peak))
    }
    return { id: crypto.randomUUID(), name: file.name, duration: data.duration, peaks, audioUrl: URL.createObjectURL(file) }
  } finally {
    await audio.close()
  }
}
