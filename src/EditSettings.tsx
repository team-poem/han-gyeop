import { useState } from 'react'
import { clock, readTime, type Bounds, type Scope, type Stem } from './audio'
import { Icon } from './Icons'

export const stemNames: Record<Stem, string> = {
  electric: '일렉기타', lead: '리드 기타', rhythm: '리듬 기타',
  bass: '베이스', drums: '드럼', vocals: '보컬',
}
const instruments = ['electric', 'bass', 'drums', 'vocals'] as const
const guitarParts = ['electric', 'rhythm', 'lead'] as const
export const isGuitar = (target: Stem) => guitarParts.some(part => part === target)

const scopeOptions = [
  { id: 'full', title: '곡 전체', icon: 'wave', hint: '처음부터 끝까지 적용해요.' },
  { id: 'range', title: '직접 지정', icon: 'range', hint: '파형을 드래그하거나 시간을 입력해요.' },
  { id: 'solo', title: '솔로 자동 감지', icon: 'solo', hint: '솔로 구간을 찾아 리드 기타만 빼요.' },
] as const

type TimeFieldProps = {
  edge: keyof Bounds
  value: number
  disabled: boolean
  onApply: (edge: keyof Bounds, value: number) => boolean
  onMark: (edge: keyof Bounds) => void
}

function TimeField({ edge, value, disabled, onApply, onMark }: TimeFieldProps) {
  const label = edge === 'start' ? '시작' : '끝'
  const key = edge === 'start' ? 'I' : 'O'
  const formatted = clock(value, true)
  const [draft, setDraft] = useState<string | null>(null)
  return <div className="time-input">
    <label>{label}
      <input aria-label={label + ' 시간 (분:초)'} disabled={disabled} value={draft ?? formatted} spellCheck={false}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setDraft(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') event.currentTarget.value = formatted
          if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur()
        }}
        onBlur={event => {
          const raw = event.currentTarget.value
          if (raw !== formatted) onApply(edge, readTime(raw))
          setDraft(null)
        }}
      />
    </label>
    <button disabled={disabled} type="button" aria-label={'현재 위치를 구간 ' + label + '으로 지정'}
      title={'현재 위치를 ' + label + '으로 지정 (' + key + ')'} onClick={() => onMark(edge)}>
      <Icon name="mark" size={15}/>
    </button>
  </div>
}

type Props = {
  target: Stem
  scope: Scope
  range: Bounds | null
  busy: boolean
  onTarget: (target: Stem) => void
  onScope: (scope: Scope) => void
  onTime: TimeFieldProps['onApply']
  onMark: TimeFieldProps['onMark']
}

export function EditSettings({ target, scope, range, busy, onTarget, onScope, onTime, onMark }: Props) {
  const guitar = isGuitar(target)
  return <div className="settings">
    <section className="target-settings" aria-labelledby="target-title">
      <h2 id="target-title">제거할 소리</h2>
      <div className="stem-picker" role="group" aria-label="악기 선택">
        {instruments.map(id => {
          const selected = id === 'electric' ? guitar : target === id
          return <button key={id} type="button" disabled={busy} aria-pressed={selected}
            onClick={() => { if (!selected) onTarget(id) }}>
            <span className={'instrument ' + id} aria-hidden="true"/>
            <span>{stemNames[id]}</span>
            {selected && <span className="selected-check"><Icon name="check" size={12}/></span>}
          </button>
        })}
      </div>
      {guitar && <div className="guitar-roles" role="group" aria-label="기타 파트">
        <span>기타 파트</span>
        <div>{guitarParts.map((part, i) =>
          <button key={part} type="button" disabled={busy} aria-pressed={target === part}
            onClick={() => onTarget(part)}>{['전체', '리듬', '리드'][i]}</button>)}</div>
      </div>}
    </section>
    <section className="scope-settings" aria-labelledby="scope-title">
      <h2 id="scope-title">적용 구간</h2>
      <div className="scope-picker" role="group" aria-label="적용 구간">
        {scopeOptions.map(({ id, title, icon, hint }) => {
          if (id === 'solo' && !guitar) return null
          const selected = scope === id
          const showTimes = selected && range && id !== 'full'
          return <div className={'scope-option' + (selected ? ' selected' : '')} key={id}>
            <button type="button" disabled={busy} aria-pressed={selected} aria-label={title}
              onClick={() => onScope(id)}>
              <Icon name={icon} size={21}/>
              <span className="scope-label">{title}
                {!showTimes && <small>{hint}</small>}
              </span>
              <span className="radio"/>
            </button>
            {showTimes && <div className="time-fields">
              <TimeField edge="start" value={range.start} disabled={busy} onApply={onTime} onMark={onMark}/>
              <span>–</span>
              <TimeField edge="end" value={range.end} disabled={busy} onApply={onTime} onMark={onMark}/>
            </div>}
          </div>
        })}
      </div>
    </section>
  </div>
}
