import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bounds } from './audio'

type Version = 'original' | 'result'

function playbackPosition(el: HTMLAudioElement, position: number, loop: Bounds | null) {
  const duration = Number.isFinite(el.duration) ? el.duration : Infinity
  const clamped = Math.max(0, Math.min(position, duration))
  if (!loop) return clamped
  const end = Math.min(loop.end, duration)
  if (loop.start >= 0 && loop.start < end && (clamped < loop.start || clamped >= end)) {
    return loop.start
  }
  return clamped
}

export function useTransport(onError: (message: string) => void, loop: Bounds | null = null) {
  const original = useRef<HTMLAudioElement>(null)
  const result = useRef<HTMLAudioElement>(null)
  const active = useRef<Version>('original')
  // Playback intent survives switching back and forth before either file is ready.
  const pendingPosition = useRef<number | null>(null)
  const wantsPlayback = useRef(false)
  const [version, setVersion] = useState<Version>('original')
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [volume, updateVolume] = useState(1)
  const [muted, updateMuted] = useState(false)
  const lastVolume = useRef(1)
  const loopStart = loop?.start
  const loopEnd = loop?.end

  function element(which = active.current) {
    return which === 'original' ? original.current : result.current
  }

  useLayoutEffect(() => {
    if (original.current) original.current.volume = volume
    if (result.current) result.current.volume = volume
  }, [volume])

  function setVolume(value: number) {
    if (!Number.isFinite(value)) return
    const next = Math.max(0, Math.min(1, value))
    if (next > 0) lastVolume.current = next
    updateVolume(next)
    updateMuted(next === 0)
  }

  function setMuted(value: boolean) {
    if (!value && volume === 0) updateVolume(lastVolume.current)
    updateMuted(value)
  }

  function pause() {
    wantsPlayback.current = false
    element()?.pause()
    setPlaying(false)
  }

  function unavailable() {
    pause()
    pendingPosition.current = null
    onError('이 음원을 재생하지 못했어요. 곡을 다시 열어 주세요.')
  }

  function applyPosition(el: HTMLAudioElement, position: number) {
    if (el.error && el.currentSrc === el.src) return unavailable()
    const target = playbackPosition(el, position, wantsPlayback.current ? loop : null)
    setTime(target)
    if (el.readyState === 0 || el.currentSrc !== el.src) {
      pendingPosition.current = target
      return
    }
    pendingPosition.current = null
    if (el.currentTime !== target) el.currentTime = target
    if (!wantsPlayback.current || !el.paused) return
    const source = el.currentSrc
    void el.play().catch((error: DOMException) => {
      if (el === element() && source === el.currentSrc && wantsPlayback.current && error.name !== 'AbortError') {
        unavailable()
      }
    })
  }

  function switchTo(which: Version, position?: number, resume?: boolean) {
    if (which === active.current && position === undefined && resume === undefined) return
    const old = element()
    const nextTime = position ?? pendingPosition.current ?? old?.currentTime ?? 0
    old?.pause()
    active.current = which
    wantsPlayback.current = resume ?? wantsPlayback.current
    setVersion(which)
    setPlaying(wantsPlayback.current)
    const el = element(which)
    if (el) applyPosition(el, nextTime)
  }

  function seek(to: number) {
    const el = element()
    if (el && Number.isFinite(to)) applyPosition(el, to)
  }

  function toggle() {
    const el = element()
    if (!el?.getAttribute('src')) return
    if (wantsPlayback.current) return pause()
    if (el.error) return unavailable()
    wantsPlayback.current = true
    setPlaying(true)
    const at = pendingPosition.current ?? el.currentTime
    applyPosition(el, el.ended || at >= el.duration ? 0 : at)
  }

  // Check loop boundaries every frame, but keep React updates below 25 Hz.
  useEffect(() => {
    const el = element(version)
    if (!playing || !el) return
    const range = loopStart != null && loopEnd != null ? { start: loopStart, end: loopEnd } : null
    let frame: number
    let lastUpdate = -Infinity
    function tick(now: number) {
      if (!el || el !== element() || !wantsPlayback.current) return
      if (!el.paused && !el.seeking && pendingPosition.current === null) {
        const current = el.currentTime
        const target = playbackPosition(el, current, range)
        if (target !== current) el.currentTime = target
        if (target !== current || now - lastUpdate >= 40) {
          setTime(target)
          lastUpdate = now
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [version, playing, loopStart, loopEnd])

  function events(which: Version) {
    return {
      ref: which === 'original' ? original : result,
      muted,
      preload: 'auto',
      onLoadedMetadata: () => {
        const el = element(which)
        if (el && which === active.current && pendingPosition.current !== null) {
          applyPosition(el, pendingPosition.current)
        }
      },
      onTimeUpdate: () => {
        const el = element(which)
        if (!el || which !== active.current || pendingPosition.current !== null) return
        // Animation frames stop in the background, where audio can still play.
        if (document.hidden && !el.paused && !el.seeking && loop) {
          const current = el.currentTime
          const target = playbackPosition(el, current, loop)
          if (target !== current) el.currentTime = target
        }
        if (el.paused || document.hidden) setTime(el.currentTime)
      },
      onPause: () => {
        const el = element(which)
        if (el?.paused && !el.ended && which === active.current && pendingPosition.current === null) {
          wantsPlayback.current = false
          setPlaying(false)
          setTime(el.currentTime)
        }
      },
      onEnded: () => {
        const el = element(which)
        if (!el?.ended || which !== active.current) return
        if (wantsPlayback.current && loop && loop.start < el.duration && loop.start < loop.end) {
          applyPosition(el, loop.start)
        } else {
          pause()
          setTime(el.currentTime)
        }
      },
      onError: () => {
        const el = element(which)
        if (el?.getAttribute('src') && el.error && which === active.current) unavailable()
      },
    }
  }
  return { time, playing, version, volume, setVolume, muted, setMuted, events, switchTo, seek, toggle, pause }
}
