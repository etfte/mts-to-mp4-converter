import { useRef, useState, type DragEvent } from 'react';
import { Film, FolderOpen, HardDriveDownload } from 'lucide-react';

interface DropZoneProps {
  compact: boolean;
  loadingSample: boolean;
  onFilesSelected: (files: File[]) => void;
  onLoadSample: () => void;
}

export function DropZone({
  compact,
  loadingSample,
  onFilesSelected,
  onLoadSample,
}: DropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) {
      onFilesSelected(dropped);
    }
  };

  const openPicker = () => {
    inputRef.current?.click();
  };

  return (
    <div
      className={`dropzone ${compact ? 'dropzone-compact' : ''}`}
      data-dragging={dragging ? 'true' : 'false'}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".mts,.m2ts,.ts,.m2t,video/mp2t"
        style={{ display: 'none' }}
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          if (list.length > 0) {
            onFilesSelected(list);
          }
          e.target.value = '';
        }}
      />

      <div className="dropzone-info">
        <div className="dropzone-slot-icon" aria-hidden="true">
          <Film size={18} strokeWidth={1.5} />
        </div>
        <div>
          <p className="dropzone-headline">
            {compact
              ? 'Добавить ещё файлы .MTS или .M2TS в очередь'
              : 'Перетащите файлы .MTS или .M2TS с карты памяти камеры'}
          </p>
          <p className="dropzone-hint">
            Поддерживаются архивы камкордеров Sony Handycam, Panasonic и Canon Legria (пакетная очередь без ограничения числа клипов)
          </p>
          {!compact && (
            <div className="dropzone-path">
              <span>Путь на SD-карте:</span>
              <span>PRIVATE/AVCHD/BDMV/STREAM/00000.MTS</span>
            </div>
          )}
        </div>
      </div>

      <div className="dropzone-actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={loadingSample}
          onClick={onLoadSample}
          title="Загрузить демонстрационный файл 1920×1080 50i H.264 + AC-3"
        >
          <HardDriveDownload size={16} strokeWidth={1.5} />
          <span>{loadingSample ? 'Загрузка примера...' : 'Тестовый MTS (1080i)'}</span>
        </button>

        <button type="button" className="btn btn-primary" onClick={openPicker}>
          <FolderOpen size={16} strokeWidth={1.5} />
          <span>Выбрать файлы</span>
          <span className="keycap hide-mobile">Ctrl+O</span>
        </button>
      </div>
    </div>
  );
}
