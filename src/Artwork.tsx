import { useEffect, useRef } from 'react'

// Layered paper seen from the side. This is a brand illustration for the empty state.
export function Artwork() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    function draw() {
      if (!canvas) return
      const { width: w, height: h } = canvas.getBoundingClientRect()
      if (!w || !h) return
      const ratio = Math.min(window.devicePixelRatio, 2)
      canvas.width = Math.round(w * ratio)
      canvas.height = Math.round(h * ratio)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.scale(ratio * w / 600, ratio * h / 260)
      const sheet = (i: number, gold: boolean) => {
        const step = i * 4.1
        const x = gold ? 20 : 0
        const y = gold ? -8 : 0
        const outline = new Path2D()
        outline.moveTo(16 + x, 125 + step + y)
        outline.bezierCurveTo(78 + x, 121 + step + y, 104 + x, 75 + step + y, 170 + x, 79 + step + y)
        outline.bezierCurveTo(233 + x, 80 + step + y, 267 + x, 127 + step + y, 329 + x, 129 + step + y)
        outline.bezierCurveTo(397 + x, 132 + step + y, 438 + x, 80 + step + y, 503 + x, 80 + step + y)
        outline.lineTo(613 + x, 30 + step + y)
        outline.bezierCurveTo(535 + x, 25 + step + y, 493 + x, 80 + step + y, 423 + x, 77 + step + y)
        outline.bezierCurveTo(353 + x, 75 + step + y, 335 + x, 31 + step + y, 272 + x, 28 + step + y)
        outline.bezierCurveTo(196 + x, 25 + step + y, 164 + x, 68 + step + y, 117 + x, 78 + step + y)
        outline.closePath()
        const shade = ctx.createLinearGradient(0, 0, 540, 160)
        if (gold) {
          shade.addColorStop(0, '#9b7945')
          shade.addColorStop(.38, '#d4ae77')
          shade.addColorStop(.66, '#b38d59')
          shade.addColorStop(1, '#dec399')
        } else {
          shade.addColorStop(0, '#313a36')
          shade.addColorStop(.35, '#63706a')
          shade.addColorStop(.59, '#33413b')
          shade.addColorStop(1, '#58645b')
        }
        ctx.fillStyle = shade
        ctx.fill(outline)
        ctx.strokeStyle = gold ? '#e3caa1' : 'rgba(189,201,191,.42)'
        ctx.lineWidth = gold ? 1.3 : .85
        ctx.stroke(outline)
        // Fine parallel etching follows the curvature of the top surface.
        if (i === 0 || gold) {
          ctx.save()
          ctx.clip(outline)
          ctx.strokeStyle = gold ? 'rgba(80,54,27,.20)' : 'rgba(205,213,201,.28)'
          ctx.lineWidth = .65
          for (let j = 1; j < 35; j++) {
            const t = j / 35
            ctx.save()
            ctx.translate(t * 99 + x, -t * 49 + step + y)
            ctx.beginPath()
            ctx.moveTo(16, 125)
            ctx.bezierCurveTo(78, 121, 104, 75, 170, 79)
            ctx.bezierCurveTo(233, 80, 267, 127, 329, 129)
            ctx.bezierCurveTo(397, 132, 438, 80, 503, 80)
            ctx.stroke()
            ctx.restore()
          }
          ctx.restore()
        }
      }
      ctx.translate(0, 14)
      for (let i = 19; i >= 0; i--) {
        if (i < 8) ctx.save()
        if (i < 8) ctx.translate(-13, -12)
        sheet(i, i === 8)
        if (i < 8) ctx.restore()
      }
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    draw()
    return () => observer.disconnect()
  }, [])
  return <canvas ref={ref} className="artwork" aria-hidden="true" />
}
