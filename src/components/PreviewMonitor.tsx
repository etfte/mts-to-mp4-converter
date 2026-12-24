import { useEffect, useState } from 'react';
import { ArrowRight, Download, MonitorPlay } from 'lucide-react';
import { formatTimecode } from '../lib/formatters.ts';
import { triggerSingleDownload } from '../lib/zipExport.ts';
import type { ConversionSettings, QueueItem } from '../types/converter.ts';

interface PreviewMonitorProps {
  selectedItem: QueueItem | null;
  settings: ConversionSettings;
}

export function PreviewMonitor({ selectedItem, settings }: PreviewMonitorProps) {
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    setCurrentTime(0);
    setDuration(selectedItem?.probe?.durationSec ?? 0);
  }, [selectedItem?.id, selectedItem?.outputUrl, selectedItem?.probe?.durationSec]);

  const p = selectedItem?.probe;
  const inContainer = p?.container ?? 'MPEG-TS (AVCHD)';
  const inVideo = p?.videoCodec
    ? `${p.videoCodec}${p.height ? ` ${p.height}${p.isInterlaced ? 'i' : 'p'}` : ''}`
    : 'H264 / AVC';
  const inAudio = p?.audioCodec
    ? `${p.audioCodec}${p.audioChannels === 6 ? ' 5.1' : p.audioChannels === 2 ? ' 2.0' : ''}`
    : 'AC3 / LPCM';

  const outVideo =
    settings.mode === 'remux'
      ? 'H264 Copy 1:1'
      : `H264${settings.deinterlace !== 'off' ? ' + Yadif' : ''} (CRF ${
          settings.quality === 'high' ? 18 : settings.quality === 'balanced' ? 22 : 27
        })`;

  const outAudio =
    settings.audio === 'aac-192'
      ? 'AAC Stereo 192k'
      : settings.audio === 'aac-320'
        ? 'AAC Stereo 320k'
        : settings.audio === 'copy'
          ? `${p?.audioCodec ?? 'Original'} Copy`
          : 'Без аудио (-an)';

  return (
    <section className="panel" aria-label="Монитор предпросмотра MP4">
      <div className="panel-header">
        <div className="panel-title-group">
          <MonitorPlay size={16} strokeWidth={1.5} />
          <h2 className="panel-title">Монитор выхода MP4</h2>
        </div>
        <span className="panel-meta">
          {formatTimecode(currentTime, true)} / {formatTimecode(duration, false)}
        </span>
      </div>

      <div className="monitor-viewport">
        {selectedItem?.status === 'completed' && selectedItem.outputUrl ? (
          <>
            <video
              key={selectedItem.outputUrl}
              className="monitor-video"
              src={selectedItem.outputUrl}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) {
                  setDuration(dur);
                }
              }}
              onTimeUpdate={(e) => {
                setCurrentTime(e.currentTarget.currentTime);
              }}
            />
            <div className="monitor-overlay-bar">
              <span className="monitor-badge">
                <span className="status-dot" data-state="ready" />
                <span>MP4 ГОТОВ</span>
              </span>
              {selectedItem.engineUsed && (
                <span className="monitor-badge">
                  {selectedItem.engineUsed === 'native' ? 'FFmpeg Turbo' : 'WASM'}
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="monitor-standby">
            <div className="monitor-standby-text">
              {selectedItem
                ? selectedItem.status === 'converting'
                  ? `Обработка потока (${selectedItem.progress}%)`
                  : 'Готов к перепаковке в MP4'
                : 'Монитор ожидает файл'}
            </div>
            <div className="monitor-standby-sub">
              {selectedItem
                ? 'Браузеры не воспроизводят сырой контейнер .MTS напрямую — плеер активируется сразу после сборки .MP4'
                : 'Добавьте клип .MTS или загрузите тестовый образец 1080i для проверки видео и звука'}
            </div>
          </div>
        )}
      </div>

      <div className="signal-chain">
        <div className="field-label-row">
          <span className="field-label">Тракт перепаковки сигнала</span>
          {selectedItem?.status === 'completed' && selectedItem.outputUrl && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() =>
                triggerSingleDownload(selectedItem.outputUrl!, selectedItem.outputName)
              }
            >
              <Download size={14} strokeWidth={1.5} />
              <span>Сохранить MP4</span>
            </button>
          )}
        </div>

        <div className="signal-row">
          <span className="signal-kind">Контейнер</span>
          <span className="signal-node" title={inContainer}>
            {inContainer}
          </span>
          <ArrowRight size={14} strokeWidth={1.5} className="queue-arrow" />
          <span className="signal-node" data-out="true">
            MP4{settings.fastStart ? ' (FastStart)' : ''}
          </span>
        </div>

        <div className="signal-row">
          <span className="signal-kind">Видео</span>
          <span className="signal-node" title={inVideo}>
            {inVideo}
          </span>
          <ArrowRight size={14} strokeWidth={1.5} className="queue-arrow" />
          <span className="signal-node" data-out="true" title={outVideo}>
            {outVideo}
          </span>
        </div>

        <div className="signal-row">
          <span className="signal-kind">Аудио</span>
          <span className="signal-node" title={inAudio}>
            {inAudio}
          </span>
          <ArrowRight size={14} strokeWidth={1.5} className="queue-arrow" />
          <span className="signal-node" data-out="true" title={outAudio}>
            {outAudio}
          </span>
        </div>
      </div>
    </section>
  );
}
