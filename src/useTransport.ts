import { useRef, useState } from 'react'

type Version = 'original' | 'result'

export function useTransport(onError: (message: string) => void) {
  const original = useRef<HTMLAudioElement>(null)
  const result = useRef<HTMLAudioElement>(null)
  const active = useRef<Version>('original')
  const pending = useRef<{ version: Version; time: number; resume: boolean } | null>(null)
  const [version, setVersion] = useState<Version>('original')
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)

  function element(which = active.current) {
    return which === 'original' ? original.current : result.current
  }
  function play(el: HTMLAudioElement) {
    void el.play().catch((error: DOMException) => {
      if (error.name !== 'AbortError' && el === element()) onError('음원을 재생하지 못했어요. 곡을 다시 열어 주세요.')
    })
  }
  function applyPending(which: Version) {
    const next = pending.current
    const el = element(which)
    if (!el || !next || next.version !== which || which !== active.current || el.readyState === 0) return
    pending.current = null
    el.currentTime = Math.min(next.time, Number.isFinite(el.duration) ? el.duration : next.time)
    if (next.resume) play(el)
  }
  function switchTo(which: Version, position?: number, resume?: boolean) {
    const old = element()
    const nextTime = position ?? old?.currentTime ?? 0
    const shouldPlay = resume ?? (!!old && !old.paused)
    old?.pause()
    active.current = which
    setVersion(which)
    setTime(nextTime)
    setPlaying(false)
    pending.current = { version: which, time: nextTime, resume: shouldPlay }
    applyPending(which)
  }
  function seek(to: number) {
    const el = element()
    if (!el) return
    const target = Math.max(0, Math.min(to, Number.isFinite(el.duration) ? el.duration : to))
    if (el.readyState) el.currentTime = target
    else pending.current = { version: active.current, time: target, resume: false }
    setTime(target)
  }
  function toggle() {
    const el = element()
    if (!el) return
    if (!el.paused) el.pause()
    else {
      if (el.ended) el.currentTime = 0
      play(el)
    }
  }
  function pause() {
    if (pending.current) pending.current.resume = false
    element()?.pause()
  }
  function events(which: Version) {
    return {
      ref: which === 'original' ? original : result,
      muted,
      preload: 'auto',
      onLoadedMetadata: () => applyPending(which),
      onTimeUpdate: () => { if (active.current === which) setTime(element()?.currentTime ?? 0) },
      onPlay: () => { if (active.current === which) setPlaying(true) },
      onPause: () => { if (active.current === which) setPlaying(false) },
      onEnded: () => { if (active.current === which) setPlaying(false) },
      onError: () => { if (active.current === which && element()?.getAttribute('src')) onError('이 음원을 재생하지 못했어요. 곡을 다시 열어 주세요.') },
    }
  }
  return { time, playing, version, muted, setMuted, events, switchTo, seek, toggle, pause }
}
