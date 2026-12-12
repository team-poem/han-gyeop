import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { Icon } from './Icons'
import { EditSettings, stemNames } from './EditSettings'
import { Header, Studio, macOS, type EngineInfo } from './Studio'
import { clock, desktop, playableUrl, readBrowserFile, type Bounds, type Scope, type Stem, type Track } from './audio'
import { useTransport } from './useTransport'

type Phase = 'idle' | 'loading' | 'processing' | 'saving'
type Output = { audioUrl: string; start: number | null; end: number | null }
type Edit = { target: Stem; scope: Scope; bounds: Bounds }
type Result = Output & Edit & { jobId: string }
type Progress = { id: string; jobId: string; fraction: number; message: string }
type Notice = { text: string; error?: boolean }

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function matches(result: Result, edit: Edit) {
  if (result.target !== edit.target || result.scope !== edit.scope) return false
  return edit.scope !== 'range' || (result.bounds.start === edit.bounds.start && result.bounds.end === edit.bounds.end)
}

function selectedRange(edit: Edit, result: Result | null) {
  if (edit.scope === 'range') return edit.bounds
  if (edit.scope === 'solo' && result?.start != null && result.end != null) {
    return { start: result.start, end: result.end }
  }
  return null
}

export function App() {
  const [track, setTrack] = useState<Track | null>(null)
  const [edit, setEdit] = useState<Edit>({ target: 'electric', scope: 'full', bounds: { start: 0, end: 0 } })
  const [previous, setPrevious] = useState<Result | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState<Progress | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [engine, setEngine] = useState<EngineInfo | null>(null)
  const [looping, setLooping] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [dragDepth, setDragDepth] = useState(0)
  const phaseRef = useRef<Phase>('idle')
  const job = useRef<string | null>(null)
  const sequence = useRef(0)
  const trackRef = useRef<Track | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const activation = useRef<number | null>(null)
  const [timeError, setTimeError] = useState<string | null>(null)
  const busy = phase !== 'idle'
  const { target, scope, bounds } = edit
  const result = previous && matches(previous, edit) ? previous : null
  const range = track ? selectedRange(edit, result) : null
  const loop = looping && track ? range ?? { start: 0, end: track.duration } : null
  const transport = useTransport(message => setNotice({ text: message, error: true }), loop)

  function setActivity(next: Phase) {
    phaseRef.current = next
    setPhase(next)
  }

  function change(next: Partial<Edit>) {
    if (phaseRef.current !== 'idle') return
    if (transport.version === 'result') transport.switchTo('original')
    setNotice(null)
    setTimeError(null)
    setEdit({ ...edit, ...next })
  }
  function changeTarget(next: Stem) {
    if (target === next) return
    change({ target: next, scope: scope === 'solo' ? 'full' : scope })
  }
  function changeScope(next: Scope) {
    if (next === scope) return
    change({ scope: next, target: next === 'solo' ? 'lead' : target, bounds: range ?? bounds })
  }
  function editRange(next: Bounds) {
    change({ scope: 'range', bounds: next })
  }
  function selectWaveform(next: Bounds) {
    editRange(next)
    if (!transport.playing) transport.seek(next.start)
  }
  function setBoundary(edge: keyof Bounds, value: number) {
    if (!track) return false
    const next = { ...(range ?? { start: 0, end: track.duration }), [edge]: value }
    if (!Number.isFinite(value) || next.start < 0 || next.end > track.duration || next.start >= next.end) {
      const text = !Number.isFinite(value) ? '시간을 초 또는 분:초 형식으로 입력해 주세요.'
        : next.end > track.duration ? '끝 시간이 곡 길이보다 길어요.' : '시작 시간을 끝 시간보다 앞에 지정해 주세요.'
      setTimeError(text)
      return false
    }
    editRange(next)
    return true
  }
  function mark(edge: keyof Bounds) {
    setBoundary(edge, transport.time)
  }
  function restore() {
    if (!previous) return
    setEdit({ target: previous.target, scope: previous.scope, bounds: previous.bounds })
    setNotice(null)
    setTimeError(null)
    transport.switchTo('result')
  }

  function installTrack(next: Track) {
    const old = trackRef.current
    transport.switchTo('original', 0, false)
    setLooping(false)
    setPrevious(null)
    setNotice(null)
    setTimeError(null)
    setTrack(next)
    trackRef.current = next
    setEdit({ target, scope: old ? 'full' : scope, bounds: { start: 0, end: next.duration } })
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
      setNotice({ text: errorText(error), error: true })
    } finally {
      setActivity('idle')
    }
  }
  async function separate() {
    if (!track || phaseRef.current !== 'idle' || timeError || result) return
    if (!desktop) {
      setNotice({ text: '음원을 분리하고 MP3로 저장하려면 한겹 데스크톱 앱을 열어 주세요.' })
      return
    }
    const jobId = track.id + '-' + ++sequence.current
    job.current = jobId
    transport.pause()
    setNotice(null)
    setActivity('processing')
    setProgress(null)
    try {
      const prepared = await invoke<Output>('separate_audio', {
        id: track.id, jobId, target, mode: scope,
        start: scope === 'range' ? bounds.start : null, end: scope === 'range' ? bounds.end : null,
      })
      const start = prepared.start ?? 0
      activation.current = scope === 'full' ? transport.time : Math.max(0, start - (looping ? 0 : 2))
      setPrevious({ ...prepared, ...edit, jobId })
    } catch (error) {
      const text = errorText(error)
      setNotice({ text, error: text !== '작업을 취소했어요.' })
    } finally {
      job.current = null
      setCancelling(false)
      setActivity('idle')
    }
  }
  async function cancel() {
    const jobId = job.current
    if (!jobId || !track || cancelling) return
    setCancelling(true)
    try {
      await invoke('cancel_separation', { id: track.id, jobId })
    } catch (error) {
      if (job.current === jobId) {
        setNotice({ text: errorText(error), error: true })
        setCancelling(false)
      }
    }
  }
  async function save() {
    if (!result || !track || phaseRef.current !== 'idle' || timeError) return
    setActivity('saving')
    setNotice(null)
    try {
      if (await invoke<boolean>('export_audio', { id: track.id, jobId: result.jobId })) {
        setNotice({ text: 'MP3 파일을 저장했어요.' })
      }
    } catch (error) {
      setNotice({ text: errorText(error), error: true })
    } finally {
      setActivity('idle')
    }
  }
  useEffect(() => {
    if (!result || activation.current === null) return
    transport.switchTo('result', activation.current, false)
    activation.current = null
  }, [result])
  useEffect(() => () => {
    const url = trackRef.current?.audioUrl
    if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
  }, [])

  async function refreshEngine() {
    if (!desktop) return
    try {
      setEngine(await invoke<EngineInfo>('engine_status'))
    } catch (error) {
      setEngine({ ready: false, message: errorText(error) })
    }
  }
  useEffect(() => {
    if (!notice || notice.error) return
    const timeout = window.setTimeout(() => setNotice(null), 3600)
    return () => window.clearTimeout(timeout)
  }, [notice])
  const opener = useRef(open)
  opener.current = open
  useEffect(() => {
    if (!desktop) return
    void refreshEngine()
    window.addEventListener('focus', refreshEngine)
    const handles = [
      listen<Progress>('job-progress', ({ payload }) => {
        if (job.current === payload.jobId && trackRef.current?.id === payload.id) setProgress(payload)
      }),
      getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
        if (payload.type === 'enter' || payload.type === 'over') setDragging(phaseRef.current === 'idle')
        else {
          setDragging(false)
          if (payload.type === 'drop' && payload.paths.length) void opener.current(payload.paths[0])
        }
      }),
    ]
    return () => {
      window.removeEventListener('focus', refreshEngine)
      for (const handle of handles) void handle.then(dispose => dispose()).catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return
      const modifier = macOS ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (modifier && !event.altKey && !event.shiftKey && ['KeyO', 'KeyS'].includes(event.code)) {
        event.preventDefault()
        if (event.code === 'KeyS' && event.target instanceof HTMLInputElement && event.target.type === 'text') {
          event.target.blur()
          return
        }
        if (!event.repeat) void (event.code === 'KeyO' ? open() : save())
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName))) return
      if (event.key === '?') { document.querySelector('dialog')?.showModal(); return }
      if (busy || !track) return
      if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
        event.preventDefault()
        const step = event.shiftKey ? 10 : 1
        transport.seek(transport.time + (event.code === 'ArrowLeft' ? -step : step))
      }
      if (event.repeat) return
      switch (event.code) {
        case 'Space':
          if (event.target instanceof HTMLButtonElement && event.target.matches(':focus-visible')) return
          event.preventDefault()
          transport.toggle()
          break
        case 'KeyA':
          if (result) transport.switchTo(transport.version === 'original' ? 'result' : 'original')
          break
        case 'KeyI': mark('start'); break
        case 'KeyO': mark('end'); break
        case 'KeyL': setLooping(value => !value); break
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
    },
  }
  const rangeLabel = range ? clock(range.start, true) + ' – ' + clock(range.end, true)
    : scope === 'solo' ? '솔로 자동 감지' : scope === 'range' ? '직접 지정' : '곡 전체'
  const summary = stemNames[target] + ' · ' + rangeLabel
  const fraction = Math.min(1, Math.max(0, progress?.fraction ?? 0))

  return <main className="app" {...browserDrag} onClickCapture={event => {
    // Pointer selection should leave Space available for playback. Keep keyboard focus on Tab.
    if (event.detail > 0 && event.target instanceof Element) event.target.closest('button')?.blur()
  }}>
    <div className="shell">
      <Header engine={engine} refresh={refreshEngine}/>
      <Studio track={track} transport={transport} busy={busy} loading={phase === 'loading'}
        range={range} hasResult={!!result} looping={looping} onLoop={() => setLooping(!looping)}
        onOpen={() => void open()} onRange={selectWaveform}/>
      <EditSettings target={target} scope={scope} range={range} busy={busy}
        onTarget={changeTarget} onScope={changeScope} onTime={setBoundary} onMark={mark}/>
      <footer className="action-bar">
        {phase === 'processing' ? <>
          <div className="processing">
            <div><strong role="status">{cancelling ? '작업을 취소하는 중…' : progress?.message || '분리 작업을 준비하는 중'}</strong>
              <span>{Math.floor(fraction * 100)}%</span></div>
            <progress aria-label="음원 처리 진행률" value={fraction} max={1}/>
          </div>
          <button className="secondary" disabled={cancelling} onClick={cancel}>작업 취소</button>
        </> : <>
          <div className="action-status" role="status">
            <span className={'status-icon' + (result ? ' complete' : '')}><Icon name={result ? 'check' : track ? 'wave' : 'lock'} size={19}/></span>
            <div><strong>{phase === 'loading' ? '곡을 여는 중…' : result ? '제거본이 준비됐어요' : track ? summary : '내 컴퓨터에서만 처리해요'}</strong>
              <small>{result ? summary : track ? 'MP3 · 320 kbps' : 'MP3, WAV, M4A, FLAC 등 지원'}</small>
            </div>
          </div>
          <div className="actions">
            {previous && !result && <button className="secondary" disabled={busy} onClick={restore}
              title={stemNames[previous.target] + ' 제거본으로 복원'}><Icon name="restore" size={16}/>직전 결과</button>}
            {result ? <button className="primary" disabled={busy || !!timeError} onClick={save}>
              <Icon name="save" size={18}/>{phase === 'saving' ? '저장 중…' : 'MP3 저장'}
            </button> : <button className="primary" disabled={!track || busy || !!timeError || engine?.ready === false} onClick={separate}>
              <Icon name="layers" size={19}/>{scope === 'solo' ? '기타 솔로 빼기' : stemNames[target] + ' 빼기'}
            </button>}
          </div>
        </>}
      </footer>
      {(timeError || notice) && <div className={'notice' + (timeError || notice?.error ? ' error' : '')} role={timeError || notice?.error ? 'alert' : 'status'}>
        <span>{timeError || notice?.text}</span><button type="button" aria-label="알림 닫기" onClick={() => { setNotice(null); setTimeError(null) }}><Icon name="close" size={16}/></button>
      </div>}
    </div>
    {(dragging || dragDepth > 0) && !busy && <div className="drop-overlay"><div><Icon name="open" size={30}/>여기에 곡을 놓으세요</div></div>}
    <audio {...transport.events('original')} src={track ? playableUrl(track.audioUrl) : undefined}/>
    <audio {...transport.events('result')} src={previous ? playableUrl(previous.audioUrl) : undefined}/>
    {!desktop && <input type="file" accept="audio/*,.flac,.aiff,.m4a,.wav,.mp3,.aif,.ogg,.opus" ref={fileInput} hidden onChange={event => {
      const selected = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (selected) void open(undefined, selected)
    }}/>}
  </main>
}
