import { memo, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clock, type Bounds, type Track } from './audio'
import './waveform.css'

type Props = {
  track: Track
  time: number
  range: Bounds | null
  busy: boolean
  onSeek: (value: number) => void
  onRange: (bounds: Bounds) => void
}

type Edge = keyof Bounds
type Gesture = {
  pointer: number
  origin: number
  edge?: Edge
  dragging: boolean
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

// Draw the amplitude envelope once per resize. Playback only moves the clip edges.
const Bars = memo(function Bars({ peaks, color }: { peaks: number[]; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (!width || !height) return
      const ratio = Math.min(window.devicePixelRatio, 2)
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.scale(ratio, ratio)
      ctx.fillStyle = color
      const columns = Math.max(1, Math.floor(width / 3))
      const step = width / columns
      const max = peaks.reduce((a, b) => Math.max(a, b), .01)
      for (let i = 0; i < columns; i++) {
        const first = Math.floor(i * peaks.length / columns)
        const end = Math.max(first + 1, Math.floor((i + 1) * peaks.length / columns))
        let peak = 0
        for (let j = first; j < end; j++) peak = Math.max(peak, peaks[j] || 0)
        if (peak === 0) continue
        const h = Math.max(2, peak / max * (height - 12))
        ctx.fillRect(i * step + .5, (height - h) / 2, step - 1, h)
      }
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [color, peaks])
  return <canvas ref={ref} aria-hidden="true" />
})

const Ruler = memo(function Ruler({ length }: { length: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const intervals = [.1, .2, .5, 1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600]
  const step = intervals.find(n => n / length * width >= 76) ?? length
  const spacing = step / length * width
  const labels = []
  for (let i = 1; i * spacing < width - 64; i++) {
    labels.push(<span key={i} style={{ left: i * spacing }}>{clock(i * step, step < 1)}</span>)
  }
  return <div className="hg-ruler" ref={ref} aria-hidden="true"
    style={{ backgroundSize: spacing + 'px 7px, ' + spacing / 5 + 'px 4px' }}>
    <span>{clock(0, step < 1)}</span>
    {labels}
    <span>{clock(length, step < 1)}</span>
  </div>
})

function edgeLimits(edge: Edge, range: Bounds, duration: number) {
  const minSpan = Math.min(.05, range.end - range.start)
  return edge === 'start' ? [0, range.end - minSpan] : [range.start + minSpan, duration]
}

export function Waveform({ track, time, range, busy, onSeek, onRange }: Props) {
  const surface = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [draft, setDraft] = useState<Bounds | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const visible = draft ?? range
  const duration = track.duration
  const percent = (seconds: number) => 100 * clamp(seconds / duration, 0, 1) + '%'
  const position = (event: PointerEvent) => {
    const box = surface.current!.getBoundingClientRect()
    return clamp((event.clientX - box.left) / box.width, 0, 1) * duration
  }

  function reset() {
    gesture.current = null
    setDraft(null)
    setHover(null)
  }
  useEffect(reset, [track.id, busy])

  function begin(event: PointerEvent<HTMLDivElement>, edge?: Edge) {
    if (busy || event.button !== 0 || gesture.current) return
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { pointer: event.pointerId, origin: position(event), edge, dragging: false }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (busy) return
    const current = gesture.current
    const point = position(event)
    if (!current) {
      if (event.pointerType !== 'touch') setHover(point)
      return
    }
    if (current.pointer !== event.pointerId) return
    const delta = point - current.origin
    if (!current.dragging && Math.abs(delta) / duration * event.currentTarget.clientWidth < 3) return
    current.dragging = true
    if (current.edge && range) {
      const [min, max] = edgeLimits(current.edge, range, duration)
      const next = clamp(range[current.edge] + delta, min, max)
      setHover(next)
      setDraft({ ...range, [current.edge]: next })
    } else {
      setHover(point)
      setDraft({ start: Math.min(current.origin, point), end: Math.max(current.origin, point) })
    }
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId || busy) return
    reset()
    if (!current.dragging) {
      onSeek(current.edge && range ? range[current.edge] : position(event))
    } else if (draft && draft.end - draft.start >= Math.min(.05, duration)
      && (draft.start !== range?.start || draft.end !== range?.end)) {
      onRange(draft)
    }
  }
  function key(event: KeyboardEvent, edge?: Edge) {
    if (busy || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Escape') { reset(); return }
    const [min, max] = edge && range ? edgeLimits(edge, range, duration) : [0, duration]
    const value = edge && range ? range[edge] : time
    const step = (edge ? .1 : 1) * (event.shiftKey ? 10 : 1)
    let next: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': next = value - step; break
      case 'ArrowRight': case 'ArrowUp': next = value + step; break
      case 'Home': next = min; break
      case 'End': next = max; break
      default: return
    }
    event.preventDefault()
    next = clamp(next, min, max)
    if (next === value) return
    if (edge && range) onRange({ ...range, [edge]: next })
    else onSeek(next)
  }

  const playhead = percent(time)
  return <div className="hg-wave">
    <div className="hg-wave-area" ref={surface} onPointerMove={move} onPointerUp={finish}
      onPointerLeave={() => { if (!gesture.current) setHover(null) }}
      onPointerCancel={reset} onLostPointerCapture={reset}>
      <div className="hg-wave-scrub" role="slider" aria-label="재생 위치" tabIndex={busy ? -1 : 0}
        aria-valuemin={0} aria-valuemax={duration} aria-valuenow={Math.min(duration, time)}
        aria-valuetext={clock(time, true)} aria-disabled={busy}
        onPointerDown={e => begin(e)} onKeyDown={e => key(e)}>
        <Bars peaks={track.peaks} color="#91aca1"/>
        <div className="hg-wave-clip" style={{ clipPath: 'inset(0 calc(100% - ' + playhead + ') 0 0)' }}>
          <Bars peaks={track.peaks} color="#f6f4e8"/>
        </div>
        {visible && <div className="hg-wave-clip hg-wave-selection"
          style={{ clipPath: 'inset(0 ' + percent(duration - visible.end) + ' 0 ' + percent(visible.start) + ')' }}>
          <Bars peaks={track.peaks} color="#f5c16c"/>
        </div>}
        <div className="hg-wave-playhead" style={{ left: playhead }}/>
      </div>
      {visible && range && (['start', 'end'] as const).map(edge => {
        const [min, max] = edgeLimits(edge, visible, duration)
        return <div key={edge} className={'hg-wave-handle hg-wave-' + edge} role="slider"
          aria-label={edge === 'start' ? '구간 시작' : '구간 끝'} tabIndex={busy ? -1 : 0}
          aria-valuemin={min} aria-valuemax={max} aria-valuenow={visible[edge]}
          aria-valuetext={clock(visible[edge], true)} aria-disabled={busy}
          style={{ left: percent(visible[edge]) }}
          onPointerDown={e => begin(e, edge)} onKeyDown={e => key(e, edge)}/>
      })}
      {hover !== null && !busy && <div className="hg-wave-cursor" aria-hidden="true" style={{ left: percent(hover) }}/>}
      {hover !== null && !busy && <span className="hg-wave-tooltip" aria-hidden="true"
        style={{ left: 'clamp(31px, ' + percent(hover) + ', calc(100% - 31px))' }}>{clock(hover, true)}</span>}
    </div>
    <Ruler length={duration}/>
  </div>
}
