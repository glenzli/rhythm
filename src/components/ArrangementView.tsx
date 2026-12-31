import { memo, useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { ArrowDownUp, ArrowRightToLine, ClipboardPaste, Copy, MoveHorizontal, Repeat2 } from 'lucide-react';
import { barCount, inMeasureRange, trackLabel, type MeasureRange, type Score, type Selection } from '../music/score';
import type { Translate } from '../i18n';

interface GridProps {
  score: Score;
  selection: Selection;
  range: MeasureRange | null;
  playingBar: number | null;
  t: Translate;
}

const ArrangementGrid = memo(function ArrangementGrid({ score, selection, range, playingBar, t }: GridProps) {
  const bars = barCount(score);
  return <table className="arrangement-grid">
    <thead><tr><th scope="col" className="arrangement-track">{t('音轨')}</th>
      {Array.from({ length: bars }, (_, bar) => {
        const selected = range?.trackIds.length === score.tracks.length && bar >= range.startBar && bar <= range.endBar;
        return <th scope="col" key={bar}>
          <button type="button" data-arrange-bar={bar} tabIndex={bar === selection.bar ? 0 : -1}
            className={(selected ? 'active ' : '') + (playingBar === bar ? 'playing' : '')}
            aria-pressed={selected} aria-label={t('选择全部音轨的第 {n} 小节', { n: bar + 1 })}>{bar + 1}</button>
        </th>;
      })}
    </tr></thead>
    <tbody>{score.tracks.map((track, row) => {
      const name = trackLabel(track, t);
      return <tr key={track.id}><th scope="row" className="arrangement-track" title={name}>
        <span className={track.muted ? 'muted' : ''}>{name}</span>
      </th>{track.measures.map((events, bar) => {
        const current = selection.trackId === track.id && selection.bar === bar;
        const selected = range ? inMeasureRange(range, track.id, bar) : current;
        return <td key={bar} className={playingBar === bar ? 'playing' : undefined}>
          <button type="button" data-arrange-bar={bar} data-arrange-row={row} tabIndex={current ? 0 : -1}
            aria-label={t('{name} · 第 {n} 小节', { name, n: bar + 1 })} aria-pressed={selected}
            className={(selected ? 'active ' : '') + (events.length ? 'has-notes' : '')}>
            {events.length > 0 && <span aria-hidden="true"/>}
          </button>
        </td>;
      })}</tr>;
    })}</tbody>
  </table>;
});

interface Props extends GridProps {
  hasClipboard: boolean;
  canMove: boolean;
  moving: boolean;
  onCopy: () => void;
  onPaste: () => void;
  onRepeat: () => void;
  onTranspose: () => void;
  onToggleMove: () => void;
  onMoveToEnd: () => void;
  onSelect: (bar: number, row: number | undefined, extend: boolean) => void;
  onOpenStaff: (bar: number, row: number) => void;
}

function cellFor(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>('[data-arrange-bar]') : null;
}

export default function ArrangementView({
  hasClipboard, canMove, moving, onCopy, onPaste, onRepeat, onTranspose, onToggleMove, onMoveToEnd, onSelect, onOpenStaff, ...grid
}: Props) {
  const { score, range, t } = grid;
  const fullSection = range?.trackIds.length === score.tracks.length;
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const viewport = scroll.current;
    const heading = viewport?.querySelector(`thead [data-arrange-bar="${grid.selection.bar}"]`);
    const track = viewport?.querySelector('thead .arrangement-track');
    if (!viewport || !heading || !track) return;
    const right = viewport.getBoundingClientRect().left + viewport.clientWidth;
    const left = track.getBoundingClientRect().right;
    const target = heading.getBoundingClientRect();
    if (target.left < left) viewport.scrollLeft += target.left - left;
    else if (target.right > right) viewport.scrollLeft += target.right - right;
  }, [grid.selection.bar]);

  function selectCell(event: MouseEvent<HTMLDivElement>) {
    const cell = cellFor(event.target);
    if (!cell) return;
    const row = cell.dataset.arrangeRow;
    onSelect(Number(cell.dataset.arrangeBar), row === undefined ? undefined : Number(row), event.shiftKey);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const cell = cellFor(event.target);
    if (!cell || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const row = cell.dataset.arrangeRow;
    const nextRow = row === undefined ? undefined : Math.max(0, Math.min(score.tracks.length - 1,
      Number(row) + (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0)));
    const nextBar = Math.max(0, Math.min(barCount(score) - 1,
      Number(cell.dataset.arrangeBar) + (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0)));
    const rowSelector = nextRow === undefined ? ':not([data-arrange-row])' : `[data-arrange-row="${nextRow}"]`;
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-arrange-bar="${nextBar}"]${rowSelector}`)?.focus();
    if (!moving) onSelect(nextBar, nextRow, event.shiftKey);
  }

  return <section className="arrangement-view" aria-label={t('编排')}>
    <div className="arrangement-tools">
      <button className="text-button" onClick={onCopy}><Copy size={15}/> {t('复制小节')}</button>
      <button className="text-button" disabled={!hasClipboard} onClick={onPaste}><ClipboardPaste size={15}/> {t('粘贴小节')}</button>
      <span className="separator"/>
      <button className="text-button" disabled={!fullSection} onClick={onRepeat}><Repeat2 size={15}/> {t('重复段落')}</button>
      <button className="text-button" disabled={!canMove} aria-pressed={moving} onClick={onToggleMove}>
        <MoveHorizontal size={15}/> {t('移动选段')}
      </button>
      {moving && fullSection && <button className="text-button" onClick={onMoveToEnd}>
        <ArrowRightToLine size={15}/> {t('移到谱尾')}
      </button>}
      <button type="button" className="text-button" onClick={onTranspose}><ArrowDownUp size={15}/> {t('移调')}</button>
      <span className="arrangement-hint" role="status">{moving
        ? t(fullSection ? '点击目标小节，在它前面插入选段' : '点击目标小节，将选段移到同音轨的空白处')
        : t('Shift 点击扩展选区，点击小节号选择全部音轨')}</span>
    </div>
    <div className="arrangement-scroll" ref={scroll} onClick={selectCell} onKeyDown={navigate} onDoubleClick={event => {
      const cell = cellFor(event.target);
      if (!moving && cell?.dataset.arrangeRow !== undefined) onOpenStaff(Number(cell.dataset.arrangeBar), Number(cell.dataset.arrangeRow));
    }}>
      <ArrangementGrid {...grid}/>
    </div>
  </section>;
}
