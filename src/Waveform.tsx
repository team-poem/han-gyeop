import { useEffect, useRef, useState } from 'react'
import { clock, type Bounds, type Track } from './audio'

type Props = {
  track: Track
  time: number
  range: Bounds | null
  busy: boolean
  onSeek: (value: number) => void
  onRange: (bounds: Bounds) => void
}

export function Waveform({ track, time, range, busy, onSeek, onRange }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const [draft, setDraft] = useState<Bounds | null>(null)
  const gesture = useRef<{ down: number; fixed: number; dragging: boolean; pointer: number } | null>(null)
  const visible = draft || range
  const fraction = (seconds: number) => Math.max(0, Math.min(1, seconds / track.duration))
  const at = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * track.duration
  }
  useEffect(() => {
    if (!canvas.current) return
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(canvas.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const { width, height } = size
    const ratio = Math.min(window.devicePixelRatio, 2)
    el.width = Math.round(width * ratio)
    el.height = Math.round(height * ratio)
    const ctx = el.getContext('2d')
    if (!ctx) return
    ctx.scale(ratio, ratio)
    const mid = height / 2
    const gap = width < 550 ? 2.4 : 3
    const columns = Math.max(1, Math.floor(width / gap))
    const norm = track.peaks.reduce((max, peak) => Math.max(peak, max), .01)
    for (let i = 0; i < columns; i++) {
      const from = Math.floor(i * track.peaks.length / columns)
      const to = Math.max(from + 1, Math.floor((i + 1) * track.peaks.length / columns))
      let max = 0
      for (let j = from; j < to; j++) max = Math.max(max, track.peaks[j] || 0)
      const level = Math.max(1, max / norm * (mid - 5))
      const sec = (i + .5) / columns * track.duration
      ctx.fillStyle = visible && sec >= visible.start && sec <= visible.end ? '#e9bc73' : '#a7bab0'
      ctx.fillRect(i * width / columns, mid - level, Math.max(1, gap - 1), 2 * level)
    }
  }, [track, size, visible])
  const length = track.duration
  const pointers = {
    onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
      if (busy || e.button !== 0) return
      e.currentTarget.focus()
      e.currentTarget.setPointerCapture(e.pointerId)
      const point = at(e)
      const threshold = 12 / e.currentTarget.clientWidth * length
      let fixed = point
      if (visible) {
        if (Math.abs(point - visible.start) <= threshold) fixed = visible.end
        else if (Math.abs(point - visible.end) <= threshold) fixed = visible.start
      }
      gesture.current = { down: point, fixed, dragging: false, pointer: e.pointerId }
    },
    onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
      const move = gesture.current
      if (!move || e.pointerId !== move.pointer) return
      const point = at(e)
      if (!move.dragging && Math.abs(point - move.down) / length * e.currentTarget.clientWidth < 4) return
      move.dragging = true
      setDraft({ start: Math.min(move.fixed, point), end: Math.max(move.fixed, point) })
    },
    onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
      const move = gesture.current
      if (!move || e.pointerId !== move.pointer) return
      const point = at(e)
      if (move.dragging && Math.abs(move.fixed - point) >= Math.min(.05, length))
        onRange({ start: Math.min(move.fixed, point), end: Math.max(move.fixed, point) })
      else onSeek(point)
      gesture.current = null
      setDraft(null)
    },
    onPointerCancel() { gesture.current = null; setDraft(null) }
  }
  return <div className="wave-block">
    <div className="wave-surface" role="slider" tabIndex={busy ? -1 : 0} aria-label="재생 위치. 드래그하면 처리할 구간을 선택합니다." aria-valuemin={0} aria-valuemax={length} aria-valuenow={Math.min(length, time)} aria-valuetext={clock(time)} aria-disabled={busy}
      onKeyDown={e => {
        if (busy) return
        const step = e.shiftKey ? 10 : 1
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          onSeek(e.key === 'Home' ? 0 : e.key === 'End' ? length : Math.min(length, Math.max(0, time + (e.key === 'ArrowLeft' ? -step : step))))
        }
      }} {...pointers}>
      {visible && <div className="range-tint" style={{ left: fraction(visible.start) * 100 + '%', width: (fraction(visible.end) - fraction(visible.start)) * 100 + '%' }} />}
      <canvas ref={canvas} />
      <div aria-hidden="true" className="playhead" style={{ left: `clamp(0px, ${fraction(time) * 100}%, calc(100% - 1px))` }} />
    </div>
    <div className="ruler" aria-hidden="true">{[0, 1, 2, 3, 4].map(index => <span key={index}>{clock(length * index / 4)}</span>)}</div>
  </div>
}
