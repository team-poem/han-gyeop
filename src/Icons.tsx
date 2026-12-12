const shapes = {
  open: <><path d="M3 11V6a1.5 1.5 0 0 1 1.5-1.5h5l2.2 2.6h6.8A1.5 1.5 0 0 1 20 8.6V10"/><path d="M22 10H6.2L3 19H19z"/></>,
  play: <path d="M7 4.8a.9.9 0 0 1 1.4-.75l11 7.2a.9.9 0 0 1 0 1.5l-11 7.2A.9.9 0 0 1 7 19.2z" fill="currentColor" stroke="none"/>,
  pause: <path d="M8 5.7v12.6M16 5.7v12.6" strokeWidth="4"/>,
  back: <><path d="M5.5 5.5v13" strokeWidth="2"/><path d="m18.4 6-9 6 9 6z" fill="currentColor"/></>,
  loop: <><path d="m15 3 4 4-4 4M4 11V9a2 2 0 0 1 2-2h13M9 21l-4-4 4-4m11 0v2a2 2 0 0 1-2 2H5"/></>,
  save: <path d="M12 3v12m-4.5-4.5L12 15l4.5-4.5M4 15v4.5h16V15"/>,
  wave: <path d="M2 10v4m4-7v10m4-14v18m4-13v8m4-11v14m4-9v4" strokeWidth="1.9"/>,
  check: <path d="m5 12 4.5 4.5L19 7" strokeWidth="2.4"/>,
  speaker: <path d="M4 9h4l5-4v14l-5-4H4zM16.5 9a4.4 4.4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>,
  mute: <path d="M3 9h4l5-4v14l-5-4H3zM16 9l5 6m0-6-5 6"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  keys: <><rect x="2" y="5" width="20" height="14" rx="2.6"/><path d="M6 9h.2m3.8 0h.2m3.7 0h.2m3.7 0h.2M6 12h.2m3.8 0h.2m3.7 0h.2m3.7 0h.2M9 15.2H15"/></>,
  restore: <path d="M4 11a8.3 8.3 0 1 1 1.7 6.2M4 5v6h6"/>,
  range: <path d="M6 4H3.5v16H6M18 4h2.5v16H18M8 10v4m4-7v10m4-7v4"/>,
  solo: <><path d="M10 3c0 6 2 9 8 9-6 .4-8 3-8 9-.5-6-2-8.6-8-9 6 0 7.5-3 8-9Z"/><path d="M19 2v6m-3-3h6"/></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/></>,
  alert: <><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v.3"/></>,
  mark: <path d="M4 6v12m16-12v12M8 12h8m-4-4v8"/>,
  layers: <path d="m3 8 9-4.5L21 8l-9 4.5zM3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5"/>,
}

export function Icon({ name, size = 20 }: { name: keyof typeof shapes; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>
}

export function Logomark() {
  return <svg width="39" height="37" viewBox="0 0 42 39" fill="none" aria-hidden="true">
    <circle cx="22" cy="9" r="6.4" fill="#de9c3f"/>
    <g stroke="currentColor" strokeWidth="3.5" strokeLinecap="round">
      {[0, 7, 14].map(offset => <path transform={'translate(0 ' + offset + ')'} key={offset}
        d="M3 15.8c6.5-6.4 11-3.7 16.2-1.6C27 17.4 31.3 12.5 39 7.8"/>)}
    </g>
  </svg>
}
