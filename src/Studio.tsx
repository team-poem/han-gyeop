import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { clock, desktop, type Bounds, type Track } from './audio'
import { Icon, Logomark } from './Icons'
import { Waveform } from './Waveform'
import type { useTransport } from './useTransport'

export const macOS = navigator.userAgent.includes('Macintosh')
const openShortcut = macOS ? 'Meta+O' : 'Control+O'
const openKeys = macOS ? '⌘ O' : 'Ctrl O'
const shortcuts = [
  ['곡 열기', openKeys],
  ['재생 또는 일시 정지', 'Space'],
  ['1초 뒤로 · 앞으로', '←', '→'],
  ['구간 시작 · 끝 지정', 'I', 'O'],
  ['반복 재생', 'L'],
  ['원본 · 제거본 전환', 'A'],
  ['MP3 저장', macOS ? '⌘ S' : 'Ctrl S'],
]
export type EngineInfo = { ready: boolean; message: string }

function Setup({ message, refresh }: { message: string; refresh: () => void }) {
  const [launched, setLaunched] = useState(false)
  const [error, setError] = useState('')
  async function launch() {
    setLaunched(true)
    setError('')
    try {
      await invoke('open_engine_setup')
    } catch (reason) {
      setError(String(reason))
      setLaunched(false)
    }
  }
  return <div className="setup-warning" role="status">
    <Icon name="alert" size={18}/>
    <span>{launched ? '설정 창에서 설치가 끝나면 이 창으로 돌아오세요.' :
      error || (message.startsWith('처음 사용할 때') ? '첫 설정에서 모델 약 2.8GB와 실행에 필요한 패키지를 받아요.' : message)}</span>
    {!launched && <button type="button" onClick={launch}>엔진 설정 열기</button>}
    <button type="button" onClick={() => { setLaunched(false); setError(''); refresh() }}>다시 확인</button>
  </div>
}

export function Header({ engine, refresh }: { engine: EngineInfo | null; refresh: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <header className="masthead">
      <div className="brand" aria-label="한겹 Han-gyeop">
        <Logomark/><span>한겹</span><span lang="en">Han-gyeop</span>
      </div>
      <div className="utilities">
        <span className={'engine-status' + (engine?.ready ? ' ready' : '')}>
          <i/>{!desktop ? '웹 미리보기' : !engine ? '엔진 확인 중' : engine.ready ? '로컬 엔진 준비됨' : '엔진 설정 필요'}
        </span>
        <button type="button" onClick={() => dialog.current?.showModal()} title="키보드 단축키 (?)">
          <Icon name="keys" size={19}/>단축키
        </button>
      </div>
    </header>
    {engine && !engine.ready && <Setup message={engine.message} refresh={refresh}/>}
    <dialog ref={dialog} aria-labelledby="key-title" onClick={event => {
      if (event.target === dialog.current) dialog.current.close()
    }}>
      <div className="guide">
        <div><h2 id="key-title">키보드 단축키</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="닫기"><Icon name="close"/></button>
        </div>
        {shortcuts.map(([label, ...keys]) => <div key={label}><span>{label}</span>
          <span>{keys.map(key => <kbd key={key}>{key}</kbd>)}</span>
        </div>)}
        <p>파형을 드래그하면 구간이 선택돼요. 양쪽 손잡이를 선택한 뒤 방향키로 0.1초씩 조절할 수 있어요.</p>
      </div>
    </dialog>
  </>
}

type StudioProps = {
  track: Track | null
  range: Bounds | null
  busy: boolean
  loading: boolean
  hasResult: boolean
  transport: ReturnType<typeof useTransport>
  looping: boolean
  onLoop: () => void
  onOpen: () => void
  onRange: (range: Bounds) => void
}

export function Studio({ track, range, busy, loading, hasResult, transport, looping, onLoop, onOpen, onRange }: StudioProps) {
  if (!track) {
    return <section className="studio empty-stage" aria-label="음원 열기">
      <div className="stage-copy">
        <h1>편집할 곡을 열어 주세요</h1>
        <p>음원 파일을 여기에 끌어다 놓아도 돼요.</p>
        <button type="button" className="open-button" aria-keyshortcuts={openShortcut}
          disabled={busy} onClick={onOpen}>
          <Icon name="open" size={19}/>{loading ? '여는 중…' : '곡 열기'}<kbd>{openKeys}</kbd>
        </button>
      </div>
    </section>
  }
  const { playing, muted, volume, version } = transport
  const loopLabel = range ? '선택 구간 반복' : '곡 전체 반복'
  const startLabel = range ? '선택 구간 시작으로' : '처음으로'
  return <section className="studio has-track" aria-label="음원 작업 공간">
    <div className="track-stage">
      <div className="track-header">
        <div className="track-title">
          <span className="record" aria-hidden="true"/>
          <h1 title={track.name}>{track.name}</h1>
        </div>
        <button className="file-change" type="button" aria-keyshortcuts={openShortcut}
          disabled={busy} onClick={onOpen}><Icon name="open" size={16}/>다른 곡 열기</button>
      </div>
      <Waveform key={track.id} track={track} time={transport.time} range={range} busy={busy}
        onSeek={transport.seek} onRange={onRange}/>
    </div>
    <div className="transport">
      <div className="transport-left">
        <button type="button" className="transport-icon skip" disabled={busy}
          onClick={() => transport.seek(range?.start ?? 0)} aria-label={startLabel} title={startLabel}>
          <Icon name="back" size={18}/>
        </button>
        <button type="button" className="play-btn" disabled={busy} onClick={transport.toggle}
          aria-label={playing ? '일시 정지' : '재생'} title="재생 / 일시 정지 (Space)">
          <Icon name={playing ? 'pause' : 'play'} size={21}/>
        </button>
        <button type="button" className="transport-icon" disabled={busy} onClick={onLoop}
          aria-pressed={looping} aria-label={loopLabel} title={loopLabel + ' (L)'}>
          <Icon name="loop" size={20}/>
        </button>
        <div className="clock"><strong>{clock(transport.time, true)}</strong><span>/</span>{clock(track.duration)}</div>
      </div>
      <div className="listen-switch" role="group" aria-label="원본과 제거본 비교">
        <button type="button" disabled={busy} aria-pressed={version === 'original'}
          title="원본 듣기 (A)" onClick={() => transport.switchTo('original')}>원본</button>
        <button type="button" disabled={!hasResult || busy} aria-pressed={version === 'result'}
          title={hasResult ? '제거본 듣기 (A)' : '분리가 끝나면 비교할 수 있어요.'}
          onClick={() => transport.switchTo('result')}>제거본</button>
      </div>
      <div className="volume">
        <button type="button" className="transport-icon" onClick={() => transport.setMuted(!muted)}
          aria-pressed={muted} aria-label={muted ? '음소거 해제' : '음소거'}>
          <Icon name={muted ? 'mute' : 'speaker'} size={19}/>
        </button>
        <input type="range" min="0" max="100" aria-label="재생 음량" value={muted ? 0 : Math.round(volume * 100)}
          style={{ backgroundSize: (muted ? 0 : volume * 100) + '% 100%' }}
          onChange={event => transport.setVolume(Number(event.target.value) / 100)}/>
      </div>
    </div>
  </section>
}
