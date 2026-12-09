type IconName = 'open' | 'guitar' | 'bass' | 'drums' | 'vocals' | 'play' | 'pause' | 'back' | 'save' | 'layers' | 'note' | 'check' | 'speaker' | 'mute' | 'close'

const shapes: Record<IconName, React.ReactNode> = {
  open: <><path d="M3 10V6a1.5 1.5 0 0 1 1.5-1.5h5l2.2 2.6h6.8A1.5 1.5 0 0 1 20 8.6V10"/><path d="M21 10H6.2L3.4 19h15.4z"/></>,
  guitar: <><path d="m14.7 9.2 5.1-5.1 1.7 1.7-5.1 5.1M18.6 5.3l2.1 2.1"/><path d="M12.8 8.4c-1.2-1-3.4-.6-4 1.3-.4 1.4-1.1 2-2.7 2.3-2.9.5-3.8 4-1.2 6.7 2.5 2.5 5.9 2 6.8-1 .4-1.5 1.1-2.4 2.6-3 1.7-.7 2.5-2.6 1.3-3.9"/><circle cx="10.4" cy="13.9" r="1.15"/></>,
  bass: <><path d="m11 14.2 7.6-9.5 2.4-1 .5 2.4-8.8 9.2M16.9 6.3l2.3 2.1M18.6 4.5l2.1 2"/><path d="M11.4 9.8c-1.4-1.1-2.7.1-2.9 1.5-.3 1.9-1.9 1.5-3 2.1-2.1.9-2.8 3.4-.9 5.6 2.1 2.4 5.5 2.3 6.8-.4.7-1.6 1.2-2.2 2.2-2.5M7.1 16.4l1.8 1.6"/></>,
  drums: <><path d="m4.6 3.2 11.8 5.3M17.8 2.5 7.6 8.2"/><ellipse cx="12" cy="11.2" rx="8.4" ry="3.1"/><path d="M3.6 11.4v5.4c0 1.8 3.8 3.4 8.4 3.4s8.4-1.6 8.4-3.4v-5.4m-14 2.1v4.6m5.6-3.7v4.8m5.7-5.7v4.6"/></>,
  vocals: <><rect x="8.2" y="2.9" width="7.6" height="12.5" rx="3.8"/><path d="M5.4 11.4v.7a6.6 6.6 0 0 0 13.2 0v-.7M12 18.8v2.1m-3.1 0h6.2M8.6 8h3.3M8.6 10.8h3.3"/></>,
  play: <path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/>,
  pause: <><path d="M8 5v14M16 5v14" strokeWidth="4"/></>,
  back: <><path d="M5.5 5.5v13M18.4 6l-9 6 9 6z"/></>,
  save: <><path d="M12 3v12m-4.5-4.5L12 15l4.5-4.5M4 15v4.5h16V15"/></>,
  layers: <><path d="m3 8 9-4.5L21 8l-9 4.5zM3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5"/></>,
  note: <><path d="M8.5 17V6l10-2v11"/><ellipse cx="5.8" cy="17.6" rx="2.7" ry="2.1"/><ellipse cx="15.8" cy="15.6" rx="2.7" ry="2.1"/></>,
  check: <path d="m5 12 4.3 4.3L19 6.8"/>,
  speaker: <><path d="M4 9h4l5-4v14l-5-4H4zM16.5 9a4.4 4.4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></>,
  mute: <><path d="M3 9h4l5-4v14l-5-4H3zM16 9l5 6m0-6-5 6"/></>,
  close: <path d="m6 6 12 12M18 6 6 18"/>
}

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>
}

export function Logomark() {
  return <svg width="39" height="37" viewBox="0 0 42 39" fill="none" aria-hidden="true">
    <path d="m3 13.5 18-8 18 8-18 8z" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round"/>
    <path d="m3 20 18 8 18-8M3 26.8l18 8 18-8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
}
