import {
  Archive,
  ArrowRight,
  Check,
  Download,
  Eye,
  Layers,
  Play,
  RotateCcw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatBytes,
  formatElapsed,
  formatSizeDelta,
  formatTimecode,
} from '../lib/formatters.ts';
import { triggerSingleDownload } from '../lib/zipExport.ts';
import type { QueueItem } from '../types/converter.ts';

interface QueueListProps {
  items: QueueItem[];
  selectedId: string | null;
  isProcessingAll: boolean;
  zipping: boolean;
  onSelect: (id: string) => void;
  onConvertSingle: (id: string) => void;
  onConvertAll: () => void;
  onStopAll: () => void;
  onCancelItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onDownloadZip: () => void;
}

export function QueueList({
  items,
  selectedId,
  isProcessingAll,
  zipping,
  onSelect,
  onConvertSingle,
  onConvertAll,
  onStopAll,
  onCancelItem,
  onRemoveItem,
  onClearAll,
  onDownloadZip,
}: QueueListProps) {
  const pendingCount = items.filter(
    (i) => i.status === 'queued' || i.status === 'error' || i.status === 'cancelled'
  ).length;
  const completedCount = items.filter((i) => i.status === 'completed').length;
  const activeCount = items.filter(
    (i) => i.status === 'converting' || i.status === 'probing'
  ).length;

  return (
    <section className="panel" aria-label="Очередь конвертации">
      <div className="panel-header">
        <div className="panel-title-group">
          <Layers size={16} strokeWidth={1.5} />
          <h2 className="panel-title">Очередь файлов</h2>
        </div>
        <span className="panel-meta">
          {items.length === 0
            ? 'Пусто'
            : `Готово ${completedCount} из ${items.length}`}
        </span>
      </div>

      {items.length > 0 && (
        <div className="queue-toolbar">
          <div className="queue-toolbar-group">
            {activeCount > 0 || isProcessingAll ? (
              <button type="button" className="btn btn-secondary" onClick={onStopAll}>
                <Square size={15} strokeWidth={1.5} />
                <span>Остановить обработку</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-accent"
                disabled={pendingCount === 0}
                onClick={onConvertAll}
              >
                <Play size={16} strokeWidth={1.5} />
                <span>
                  Конвертировать {pendingCount > 0 ? `(${pendingCount})` : 'все'}
                </span>
              </button>
            )}

            {completedCount > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={zipping}
                onClick={onDownloadZip}
              >
                <Archive size={16} strokeWidth={1.5} />
                <span>
                  {zipping
                    ? 'Сборка ZIP...'
                    : `Скачать все ZIP (${completedCount})`}
                </span>
              </button>
            )}
          </div>

          <div className="queue-toolbar-group">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={activeCount > 0}
              onClick={onClearAll}
            >
              <Trash2 size={15} strokeWidth={1.5} />
              <span>Очистить список</span>
            </button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <div className="empty-queue">
          <div className="reference-grid">
            <div className="ref-card">
              <h3 className="ref-card-title">Перепаковка 1:1 за секунды</h3>
              <p className="ref-card-body">
                Видеокамеры AVCHD уже пишут видео в H.264. Конвертер переносит видеопоток в MP4 без повторного сжатия и потери резкости.
              </p>
            </div>
            <div className="ref-card">
              <h3 className="ref-card-title">Исправление звука AC-3</h3>
              <p className="ref-card-body">
                Штатный звук Dolby Digital AC-3 или LPCM из файлов MTS автоматически переводится в стерео AAC для воспроизведения на телефонах и в браузере.
              </p>
            </div>
            <div className="ref-card">
              <h3 className="ref-card-title">Деинтерлейсинг 1080i</h3>
              <p className="ref-card-body">
                Для архивных чересстрочных записей 50i и 60i доступен фильтр Yadif, устраняющий горизонтальную «гребёнку» на движущихся объектах.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="queue-list">
          {items.map((item) => {
            const isSelected = item.id === selectedId;
            const delta = formatSizeDelta(item.file.size, item.outputSizeBytes);
            const p = item.probe;

            return (
              <div
                key={item.id}
                className="queue-row"
                data-selected={isSelected ? 'true' : 'false'}
                onClick={() => onSelect(item.id)}
              >
                <div className="queue-main">
                  <div className="queue-title-line">
                    <span className="queue-filename" title={item.file.name}>
                      {item.file.name}
                    </span>
                    <ArrowRight size={14} strokeWidth={1.5} className="queue-arrow" />
                    <span className="queue-outname" title={item.outputName}>
                      {item.outputName}
                    </span>
                  </div>

                  <div className="queue-specs">
                    <span>{formatBytes(item.file.size)}</span>

                    {p?.width && p?.height && (
                      <>
                        <span className="spec-sep">·</span>
                        <span>
                          {p.width}×{p.height}
                          {p.fps ? ` ${p.fps} к/с` : ''}
                        </span>
                      </>
                    )}

                    {(p?.videoCodec || p?.audioCodec) && (
                      <>
                        <span className="spec-sep">·</span>
                        <span>
                          {[p.videoCodec, p.audioCodec].filter(Boolean).join(' + ')}
                        </span>
                      </>
                    )}

                    {p && p.durationSec > 0 && (
                      <>
                        <span className="spec-sep">·</span>
                        <span>{formatTimecode(p.durationSec)}</span>
                      </>
                    )}

                    {p?.isInterlaced && (
                      <span className="tag tag-warn" title="Чересстрочная развёртка (Interlaced)">
                        1080i Чересстрочное
                      </span>
                    )}

                    {item.status === 'completed' && (
                      <span className="tag tag-ok">
                        <Check size={12} strokeWidth={1.75} />
                        <span>
                          MP4 {formatBytes(item.outputSizeBytes)}
                          {delta ? ` (${delta})` : ''}
                          {item.elapsedMs ? ` · ${formatElapsed(item.elapsedMs)}` : ''}
                        </span>
                      </span>
                    )}

                    {item.status === 'converting' && (
                      <span className="tag">
                        <span>{item.progress}%</span>
                        {item.speedLabel ? <span>· {item.speedLabel}</span> : null}
                        {item.etaSec !== null && item.etaSec > 0 ? (
                          <span>· ~{item.etaSec} с</span>
                        ) : null}
                      </span>
                    )}

                    {item.status === 'cancelled' && (
                      <span className="tag">Отменено</span>
                    )}

                    {item.status === 'error' && (
                      <span className="tag tag-err">Ошибка</span>
                    )}
                  </div>

                  {(item.status === 'converting' || item.status === 'completed') && (
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        data-done={item.status === 'completed' ? 'true' : 'false'}
                        style={{
                          transform: `scaleX(${Math.max(0.02, item.progress / 100)})`,
                        }}
                      />
                    </div>
                  )}

                  {item.errorMessage && (
                    <div className="queue-error">{item.errorMessage}</div>
                  )}
                </div>

                <div
                  className="queue-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  {item.status === 'completed' && item.outputUrl && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onSelect(item.id)}
                        title="Открыть в мониторе предпросмотра"
                      >
                        <Eye size={15} strokeWidth={1.5} />
                        <span>Плеер</span>
                      </button>

                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() =>
                          triggerSingleDownload(item.outputUrl!, item.outputName)
                        }
                      >
                        <Download size={15} strokeWidth={1.5} />
                        <span>Скачать MP4</span>
                      </button>
                    </>
                  )}

                  {item.status === 'queued' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onConvertSingle(item.id)}
                    >
                      <Play size={15} strokeWidth={1.5} />
                      <span>Старт</span>
                    </button>
                  )}

                  {(item.status === 'error' || item.status === 'cancelled') && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onConvertSingle(item.id)}
                    >
                      <RotateCcw size={15} strokeWidth={1.5} />
                      <span>Повторить</span>
                    </button>
                  )}

                  {item.status === 'converting' ? (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onCancelItem(item.id)}
                      title="Отменить конвертацию"
                      aria-label="Отменить конвертацию"
                    >
                      <X size={16} strokeWidth={1.5} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onRemoveItem(item.id)}
                      title="Удалить из списка"
                      aria-label="Удалить из списка"
                    >
                      <Trash2 size={15} strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
