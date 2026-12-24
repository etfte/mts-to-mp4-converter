import { useState } from 'react';
import { Check, Copy, SlidersHorizontal, Terminal } from 'lucide-react';
import type {
  AudioPreset,
  ConversionSettings,
  DeinterlaceMode,
  QualityPreset,
  ResolutionPreset,
} from '../types/converter.ts';

interface SettingsPanelProps {
  settings: ConversionSettings;
  cliPreview: string;
  hasInterlacedInQueue: boolean;
  hasAc3OrPcmInQueue: boolean;
  disabled: boolean;
  onChange: (patch: Partial<ConversionSettings>) => void;
}

export function SettingsPanel({
  settings,
  cliPreview,
  hasInterlacedInQueue,
  hasAc3OrPcmInQueue,
  disabled,
  onChange,
}: SettingsPanelProps) {
  const [copied, setCopied] = useState(false);
  const [showCli, setShowCli] = useState(false);

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(cliPreview);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <section className="panel" aria-label="Параметры конвертации">
      <div className="panel-header">
        <div className="panel-title-group">
          <SlidersHorizontal size={16} strokeWidth={1.5} />
          <h2 className="panel-title">Параметры потока</h2>
        </div>
        <span className="panel-meta">
          {settings.mode === 'remux' ? 'Copy 1:1' : 'libx264'}
        </span>
      </div>

      <div className="settings-body">
        <div className="field-group">
          <div className="field-label-row">
            <span className="field-label">Режим обработки видео</span>
          </div>
          <div className="segmented segmented-full" role="group">
            <button
              type="button"
              className="seg-btn"
              disabled={disabled}
              data-selected={settings.mode === 'remux' ? 'true' : 'false'}
              onClick={() => onChange({ mode: 'remux' })}
            >
              <span>Перепаковка 1:1</span>
            </button>
            <button
              type="button"
              className="seg-btn"
              disabled={disabled}
              data-selected={settings.mode === 'transcode' ? 'true' : 'false'}
              onClick={() => onChange({ mode: 'transcode' })}
            >
              <span>Перекодирование</span>
            </button>
          </div>
          <span className="field-caption">
            {settings.mode === 'remux'
              ? 'Копирует исходный поток H.264 без потери качества в 15–40 раз быстрее перекодирования'
              : 'Позволяет убрать чересстрочную «гребёнку» 1080i, сжать размер файла и поменять разрешение'}
          </span>
        </div>

        {settings.mode === 'remux' && hasInterlacedInQueue && (
          <div className="notice-box" data-tone="warn">
            <div>
              В очереди есть чересстрочное видео 1080i. Для устранения полос на движении включите перекодирование с фильтром Yadif.
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ marginTop: 8 }}
              disabled={disabled}
              onClick={() =>
                onChange({ mode: 'transcode', deinterlace: 'yadif-frame' })
              }
            >
              <span>Включить деинтерлейсинг Yadif</span>
            </button>
          </div>
        )}

        {settings.mode === 'transcode' && (
          <>
            <div className="field-group">
              <label className="field-label" htmlFor="select-deinterlace">
                Деинтерлейсинг (устранение гребёнки 1080i)
              </label>
              <select
                id="select-deinterlace"
                className="select-control"
                disabled={disabled}
                value={settings.deinterlace}
                onChange={(e) =>
                  onChange({ deinterlace: e.target.value as DeinterlaceMode })
                }
              >
                <option value="auto">Автоматически (по флагу кадра)</option>
                <option value="yadif-frame">Yadif стандартный (25p / 30p)</option>
                <option value="yadif-bob">Yadif плавный (50p / 60p, удвоение частоты)</option>
                <option value="off">Выключен (оставить как есть)</option>
              </select>
            </div>

            <div className="trim-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="select-quality">
                  Качество H.264
                </label>
                <select
                  id="select-quality"
                  className="select-control"
                  disabled={disabled}
                  value={settings.quality}
                  onChange={(e) =>
                    onChange({ quality: e.target.value as QualityPreset })
                  }
                >
                  <option value="high">Высокое (CRF 18)</option>
                  <option value="balanced">Баланс (CRF 22)</option>
                  <option value="compact">Компактное (CRF 27)</option>
                </select>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="select-res">
                  Разрешение
                </label>
                <select
                  id="select-res"
                  className="select-control"
                  disabled={disabled}
                  value={settings.resolution}
                  onChange={(e) =>
                    onChange({ resolution: e.target.value as ResolutionPreset })
                  }
                >
                  <option value="original">Исходное</option>
                  <option value="1080p">Full HD (1080p)</option>
                  <option value="720p">HD (720p)</option>
                  <option value="480p">SD (480p)</option>
                </select>
              </div>
            </div>
          </>
        )}

        <div className="field-group">
          <label className="field-label" htmlFor="select-audio">
            Аудиодорожка в MP4
          </label>
          <select
            id="select-audio"
            className="select-control"
            disabled={disabled}
            value={settings.audio}
            onChange={(e) =>
              onChange({ audio: e.target.value as AudioPreset })
            }
          >
            <option value="aac-192">AAC 192 кбит/с (совместимость с браузерами и iOS)</option>
            <option value="aac-320">AAC 320 кбит/с (максимальное качество стерео)</option>
            <option value="copy">Копировать исходный звук (AC-3 / LPCM)</option>
            <option value="mute">Удалить звук</option>
          </select>
        </div>

        {settings.audio === 'copy' && hasAc3OrPcmInQueue && (
          <div className="notice-box" data-tone="warn">
            Исходная дорожка закодирована в AC-3 или LPCM. Браузеры, iPhone и мессенджеры могут воспроизводить такой MP4 без звука — для них рекомендуется AAC.
          </div>
        )}

        <div className="field-group">
          <div className="field-label-row">
            <span className="field-label">Обрезка по таймкоду (необязательно)</span>
            {(settings.trimStart || settings.trimEnd) && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ height: 22, padding: '0 6px' }}
                disabled={disabled}
                onClick={() => onChange({ trimStart: '', trimEnd: '' })}
              >
                Сбросить
              </button>
            )}
          </div>
          <div className="trim-grid">
            <input
              type="text"
              className="text-control mono"
              placeholder="Начало 00:00:00"
              aria-label="Таймкод начала"
              disabled={disabled}
              value={settings.trimStart}
              onChange={(e) => onChange({ trimStart: e.target.value })}
            />
            <input
              type="text"
              className="text-control mono"
              placeholder="Конец 00:01:30"
              aria-label="Таймкод конца"
              disabled={disabled}
              value={settings.trimEnd}
              onChange={(e) => onChange({ trimEnd: e.target.value })}
            />
          </div>
        </div>

        <label className="check-row">
          <div>
            <div className="field-label">Оптимизация FastStart</div>
            <div className="field-caption">
              Переносит индекс moov в начало MP4 для мгновенного старта в вебе
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.fastStart}
            disabled={disabled}
            onChange={(e) => onChange({ fastStart: e.target.checked })}
          />
        </label>

        <div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: '0 8px' }}
            onClick={() => setShowCli((v) => !v)}
          >
            <Terminal size={14} strokeWidth={1.5} />
            <span>{showCli ? 'Скрыть команду FFmpeg' : 'Показать команду FFmpeg'}</span>
          </button>

          {showCli && (
            <div className="cli-box" style={{ marginTop: 8 }}>
              <pre className="cli-code">{cliPreview}</pre>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={copyCommand}
                >
                  {copied ? (
                    <>
                      <Check size={14} strokeWidth={1.5} />
                      <span>Скопировано</span>
                    </>
                  ) : (
                    <>
                      <Copy size={14} strokeWidth={1.5} />
                      <span>Копировать</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
