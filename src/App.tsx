import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { Artwork } from './Artwork'
import { Icon, Logomark } from './Icons'
import { Waveform } from './Waveform'
import { clock, desktop, playableUrl, readBrowserFile, readTime, type Bounds, type Scope, type Stem, type Track } from './audio'
import { useTransport } from './useTransport'

const stems: { id: 'electric' | 'vocals' | 'bass' | 'drums'; name: string; icon: 'guitar' | 'vocals' | 'bass' | 'drums' }[] = [
  { id: 'electric', name: '일렉기타', icon: 'guitar' },
  { id: 'bass', name: '베이스', icon: 'bass' },
  { id: 'drums', name: '드럼', icon: 'drums' },
  { id: 'vocals', name: '보컬', icon: 'vocals' }
]
const stemNames: Record<Stem, string> = { electric: '일렉기타', lead: '리드 기타', rhythm: '리듬 기타', bass: '베이스', drums: '드럼', vocals: '보컬' }
const isGuitar = (value: Stem) => ['electric', 'lead', 'rhythm'].includes(value)
type Phase = 'idle' | 'loading' | 'processing' | 'saving'
type Result = { audioUrl: string; start?: number | null; end?: number | null }
type Progress = { id: string; fraction: number; message: string }
type Notice = { text: string; error?: boolean }
const macOS = navigator.userAgent.includes('Macintosh')
const openShortcut = macOS ? 'Meta+O' : 'Control+O'

function TimeInput({ label, value, onApply, disabled }: { label: string; value: number; onApply: (value: number) => boolean; disabled: boolean }) {
  const formatted = clock(value, true)
  const [text, setText] = useState(formatted)
  useEffect(() => setText(formatted), [formatted])
  return <label className="time-input"><span>{label}</span><input aria-label={label + ' 시간 (분:초)'} disabled={disabled} value={text} spellCheck={false}
    onFocus={event => event.currentTarget.select()}
    onChange={event => setText(event.currentTarget.value)}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = formatted; event.currentTarget.blur() } }}
    onBlur={event => {
      if (event.currentTarget.value === formatted) { setText(formatted); return }
      const parsed = readTime(event.currentTarget.value)
      if (!Number.isFinite(parsed) || !onApply(parsed)) setText(formatted)
      else setText(clock(parsed, true))
    }} /></label>
}

export function App() {
  const [track, setTrack] = useState<Track | null>(null)
  const [target, setTarget] = useState<Stem>('electric')
  const [scope, setScope] = useState<Scope>('full')
  const [bounds, setBounds] = useState<Bounds>({ start: 0, end: 0 })
  const [result, setResult] = useState<Result | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState<Progress | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragDepth, setDragDepth] = useState(0)
  const phaseRef = useRef<Phase>('idle')
  const trackRef = useRef<Track | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const activation = useRef<number | null>(null)
  const transport = useTransport(message => setNotice({ text: message, error: true }))
  const busy = phase !== 'idle'
  const guitar = isGuitar(target)
  const currentRange = scope === 'range' ? bounds : scope === 'solo' && result?.start != null && result.end != null ? { start: result.start, end: result.end } : null

  function setActivity(next: Phase) { phaseRef.current = next; setPhase(next) }
  function invalidate() {
    if (transport.version === 'result') transport.switchTo('original')
    setResult(null)
    setNotice(null)
  }
  function changeTarget(next: Stem) {
    if (target === next || phaseRef.current !== 'idle') return
    invalidate()
    setTarget(next)
    if (scope === 'solo' && next !== 'lead') setScope('full')
  }
  function changeScope(next: Scope) {
    if (next === scope || phaseRef.current !== 'idle') return
    if (next === 'range' && currentRange) setBounds(currentRange)
    invalidate()
    setScope(next)
    if (next === 'solo') setTarget('lead')
  }
  function editRange(next: Bounds) {
    if (phaseRef.current !== 'idle') return
    invalidate()
    setScope('range')
    setBounds(next)
  }
  function installTrack(next: Track) {
    const old = trackRef.current
    transport.switchTo('original', 0, false)
    setResult(null)
    setNotice(null)
    setTrack(next)
    trackRef.current = next
    if (old) setScope('full')
    setBounds({ start: 0, end: next.duration })
    if (old?.audioUrl.startsWith('blob:')) URL.revokeObjectURL(old.audioUrl)
  }
  async function open(path?: string, browserFile?: File) {
    if (phaseRef.current !== 'idle') return
    if (!desktop && !browserFile) { fileInput.current?.click(); return }
    setActivity('loading')
    setNotice(null)
    try {
      if (desktop) {
        const selected = path || await invoke<string | null>('pick_audio')
        if (!selected) return
        transport.pause()
        installTrack(await invoke<Track>('load_audio', { path: selected }))
      } else if (browserFile) {
        transport.pause()
        installTrack(await readBrowserFile(browserFile))
      }
    } catch (error) {
      setNotice({ text: String(error instanceof Error ? error.message : error), error: true })
    } finally {
      setActivity('idle')
    }
  }
  async function separate() {
    if (!track || phaseRef.current !== 'idle') return
    if (!desktop) {
      setNotice({ text: '음원을 분리하고 MP3로 저장하려면 맥이나 윈도우에서 한겹 앱을 열어 주세요.' })
      return
    }
    transport.pause()
    invalidate()
    setActivity('processing')
    setProgress(null)
    try {
      const prepared = await invoke<Result>('separate_audio', {
        id: track.id, target, mode: scope,
        start: scope === 'range' ? bounds.start : null, end: scope === 'range' ? bounds.end : null
      })
      activation.current = Math.max(0, (prepared.start ?? (scope === 'range' ? bounds.start : 0)) - 2)
      setResult(prepared)
    } catch (error) {
      setNotice({ text: String(error instanceof Error ? error.message : error), error: true })
    } finally {
      setActivity('idle')
    }
  }
  async function save() {
    if (!result || !track || phaseRef.current !== 'idle') return
    setActivity('saving')
    setNotice(null)
    try {
      if (await invoke<boolean>('export_audio', { id: track.id })) setNotice({ text: 'MP3 파일을 저장했어요.' })
    } catch (error) {
      setNotice({ text: String(error instanceof Error ? error.message : error), error: true })
    } finally {
      setActivity('idle')
    }
  }
  useEffect(() => {
    if (!result || activation.current === null) return
    transport.switchTo('result', activation.current, false)
    activation.current = null
  }, [result])
  useEffect(() => {
    return () => {
      const url = trackRef.current?.audioUrl
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
    }
  }, [])
  const opener = useRef(open)
  opener.current = open
  useEffect(() => {
    if (!desktop) return
    const handles = [
      listen<Progress>('job-progress', ({ payload }) => {
        if (phaseRef.current === 'processing' && trackRef.current?.id === payload.id) setProgress(payload)
      }),
      getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
        if (payload.type === 'enter' || payload.type === 'over') setDragging(phaseRef.current === 'idle')
        else {
          setDragging(false)
          if (payload.type === 'drop' && payload.paths.length) void opener.current(payload.paths[0])
        }
      })
    ]
    return () => { for (const handle of handles) void handle.then(dispose => dispose()).catch(() => undefined) }
  }, [])
  useEffect(() => {
    function key(event: KeyboardEvent) {
      const openModifier = macOS ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (openModifier && !event.altKey && !event.shiftKey && (event.code === 'KeyO' || event.key.toLowerCase() === 'o')) {
        event.preventDefault()
        if (!event.repeat) void open()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || busy || !track) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName))) return
      if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault()
        transport.toggle()
      }
      if (event.code === 'KeyA' && result) {
        event.preventDefault()
        transport.switchTo(transport.version === 'original' ? 'result' : 'original')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const browserDrag = {
    onDragOver: (event: React.DragEvent) => { if (!desktop && event.dataTransfer.types.includes('Files')) event.preventDefault() },
    onDragEnter: (event: React.DragEvent) => {
      if (!desktop && event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragDepth(value => value + 1) }
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!desktop && event.dataTransfer.types.includes('Files')) setDragDepth(value => Math.max(0, value - 1))
    },
    onDrop: (event: React.DragEvent) => {
      if (desktop) return
      event.preventDefault()
      setDragDepth(0)
      if (event.dataTransfer.files[0]) void open(undefined, event.dataTransfer.files[0])
    }
  }
  const hasRange = scope === 'range' || (scope === 'solo' && !!currentRange)
  return <main className="app" {...browserDrag}>
    <div className="shell">
      <header className="masthead">
        <div className="brand" aria-label="한겹 Han-gyeop"><Logomark/><span className="brand-ko">한겹</span><span className="brand-en" lang="en">Han-gyeop</span></div>
        <div className="local-status"><span/>로컬 작업 공간</div>
      </header>

      <section className={'studio' + (track ? ' has-track' : '')} aria-label="음원 작업 공간">
        {track ? <div className="track-stage">
          <div className="track-header"><div className="track-title"><Icon name="note" size={23}/><h1 title={track.name}>{track.name}</h1></div>
            <button className="file-change" type="button" aria-keyshortcuts={openShortcut} disabled={busy} onClick={() => void open()}><Icon name="open" size={15}/>다른 곡 열기</button>
          </div>
          <Waveform track={track} time={transport.time} range={currentRange} busy={busy} onSeek={transport.seek} onRange={editRange}/>
        </div> : <div className="empty-stage">
          <Artwork/>
          <div className="stage-copy"><h1>작업할 곡을 열어 주세요</h1><p>오디오 파일을 이곳에 끌어다 놓을 수 있어요.</p>
            <button type="button" className="open-button" aria-keyshortcuts={openShortcut} disabled={busy} onClick={() => void open()}><Icon name="open" size={18}/>{phase === 'loading' ? '여는 중…' : '곡 열기'}<kbd>{macOS ? '⌘ O' : 'Ctrl+O'}</kbd></button>
          </div>
        </div>}
        <div className="transport">
          <div className="transport-left">
            <button type="button" className="play-btn" disabled={!track || busy} onClick={transport.toggle} aria-label={transport.playing ? '일시 정지' : '재생'} title="재생 / 일시 정지 (Space)"><Icon name={transport.playing ? 'pause' : 'play'} size={18}/></button>
            <button type="button" className="transport-icon skip" disabled={!track || busy} onClick={() => transport.seek(Math.max(0, (currentRange?.start || 0) - 2))} aria-label={currentRange ? '선택 구간 2초 전으로 이동' : '처음으로 이동'} title={currentRange ? '선택 구간 2초 전으로' : '처음으로'}><Icon name="back" size={16}/></button>
            <div className="clock"><strong>{track ? clock(transport.time) : '–:––'}</strong><span>/</span>{track ? clock(track.duration) : '–:––'}</div>
          </div>
          <div className="listen-switch" role="group" aria-label="원본과 제거본 비교">
            <button type="button" disabled={!track || busy} aria-pressed={transport.version === 'original'} title="원본과 제거본 전환 (A)" onClick={() => transport.switchTo('original')}>원본</button>
            <button type="button" disabled={!result || busy} aria-pressed={transport.version === 'result'} title="원본과 제거본 전환 (A)" onClick={() => transport.switchTo('result')}>제거본</button>
          </div>
          <button type="button" className="transport-icon volume" disabled={!track} onClick={() => transport.setMuted(!transport.muted)} aria-pressed={transport.muted} aria-label={transport.muted ? '음소거 해제' : '음소거'}><Icon name={transport.muted ? 'mute' : 'speaker'} size={18}/></button>
        </div>
      </section>

      <div className="settings">
        <section className="target-settings" aria-labelledby="target-title">
          <h2 id="target-title">제거할 소리</h2>
          <div role="group" aria-label="악기 선택" className="stem-picker">
            {stems.map(stem => <button type="button" key={stem.id} disabled={busy} aria-pressed={stem.id === 'electric' ? guitar : target === stem.id}
              onClick={() => { if (stem.id !== 'electric' || !guitar) changeTarget(stem.id) }}><Icon name={stem.icon} size={24}/><span>{stem.name}</span></button>)}
          </div>
          {guitar && <div className="guitar-roles" role="group" aria-label="기타 파트"><span>기타 파트</span>{(['electric','rhythm','lead'] as const).map((role, i) =>
            <button key={role} type="button" disabled={busy} aria-pressed={target === role} onClick={() => changeTarget(role)}>{['전체','리듬','리드'][i]}</button>)}</div>}
        </section>
        <section className="scope-settings" aria-labelledby="scope-title">
          <h2 id="scope-title">적용 범위</h2>
          <div className="scope-picker" role="group" aria-label="적용 범위">{(['full','range',...(guitar ? ['solo'] as const : [])] as Scope[]).map(mode =>
            <button key={mode} type="button" disabled={busy} aria-pressed={scope === mode} onClick={() => changeScope(mode)}>{mode === 'full' ? '곡 전체' : mode === 'range' ? '직접 지정' : '솔로 자동 감지'}</button>)}</div>
          {hasRange && track ? <div className="time-fields">
            <TimeInput label="시작" value={(currentRange || bounds).start} disabled={busy} onApply={start => {
              const end = (currentRange || bounds).end
              if (start < 0 || start >= end) return false
              editRange({ start, end }); return true
            }}/>
            <span className="time-dash">—</span>
            <TimeInput label="끝" value={(currentRange || bounds).end} disabled={busy} onApply={end => {
              const start = (currentRange || bounds).start
              if (end <= start || end > track.duration) return false
              editRange({ start, end }); return true
            }}/>
          </div> : <p className="scope-hint">{scope === 'solo' ? '곡에서 기타 솔로를 찾아 리드 기타만 빼요.' : '파형을 드래그해 구간을 선택할 수 있어요.'}</p>}
        </section>
      </div>
      <footer className="action-bar">
        <div className="action-status" aria-live="polite">
          <span className={'status-icon' + (phase === 'processing' ? ' running' : '')}><Icon name={result ? 'check' : 'layers'} size={21}/></span>
          <div><strong>{phase === 'processing' ? (progress?.message || '음원을 분석하는 중…') : phase === 'loading' ? '곡을 준비하는 중…' : phase === 'saving' ? 'MP3를 저장하는 중…' : result ? '제거본이 준비됐어요' : track ? stemNames[target] + ' 제거 준비' : '지원하는 오디오 형식'}</strong>
            {phase === 'processing' && progress ? <progress aria-label="음원 처리 진행률" value={Math.min(1, Math.max(0, progress.fraction))} max={1}/> :
             <small>{result ? '원본과 비교해 듣고 저장하세요.' : track ? currentRange ? clock(currentRange.start, true) + ' – ' + clock(currentRange.end, true) : scope === 'solo' ? '솔로 구간 자동 감지' : '곡 전체' : 'MP3, WAV, M4A, FLAC 등'}</small>}
          </div>
        </div>
        <div className="actions">
          <button type="button" className="save-button" disabled={!result || busy} onClick={() => void save()}><Icon name="save" size={16}/>MP3 저장</button>
          <button type="button" className="process-button" disabled={!track || busy || !!result} onClick={() => void separate()}><Icon name="layers" size={17}/>{phase === 'processing' ? '처리 중…' : stemNames[target] + ' 빼기'}</button>
        </div>
      </footer>
      {notice && <div className={'notice' + (notice.error ? ' error' : '')} role={notice.error ? 'alert' : 'status'}>
        <span>{notice.text}</span><button type="button" aria-label="알림 닫기" onClick={() => setNotice(null)}><Icon name="close" size={15}/></button>
      </div>}
    </div>
    {(dragging || dragDepth > 0) && !busy && <div className="drop-overlay"><div><Icon name="open" size={30}/>여기에 곡을 놓으세요</div></div>}
    <audio {...transport.events('original')} src={track ? playableUrl(track.audioUrl) : undefined}/>
    <audio {...transport.events('result')} src={result ? playableUrl(result.audioUrl) : undefined}/>
    {!desktop && <input type="file" accept="audio/*,.flac,.aiff,.m4a,.wav,.mp3,.aif,.ogg" ref={fileInput} hidden onChange={event => {
      const selected = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (selected) void open(undefined, selected)
    }}/>}
  </main>
}
