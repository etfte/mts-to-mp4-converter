import { Cpu, Globe, Moon, Sun } from 'lucide-react';
import type { EngineType } from '../types/converter.ts';

interface HeaderBarProps {
  engine: EngineType;
  nativeAvailable: boolean;
  ffmpegVersion: string | null;
  isBusy: boolean;
  theme: 'dark' | 'light';
  onChangeEngine: (engine: EngineType) => void;
  onToggleTheme: () => void;
}

export function HeaderBar({
  engine,
  nativeAvailable,
  ffmpegVersion,
  isBusy,
  theme,
  onChangeEngine,
  onToggleTheme,
}: HeaderBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand-group">
          <span className="brand-mark" aria-hidden="true">
            <span className="brand-tally" data-active={isBusy ? 'true' : 'false'} />
          </span>
          <span className="brand-title">AVCHD Deck</span>
          <span className="brand-divider" aria-hidden="true" />
          <span className="brand-subtitle">Конвертер MTS и M2TS в MP4</span>
        </div>

        <div className="topbar-controls">
          <div className="segmented" role="group" aria-label="Выбор движка обработки">
            <button
              type="button"
              className="seg-btn"
              data-selected={engine === 'native' ? 'true' : 'false'}
              disabled={!nativeAvailable || isBusy}
              title={
                nativeAvailable
                  ? `Аппаратный системный FFmpeg ${ffmpegVersion ?? ''}`
                  : 'Локальный сервер FFmpeg не обнаружен — используется WebAssembly'
              }
              onClick={() => onChangeEngine('native')}
            >
              <span
                className="status-dot"
                data-state={
                  !nativeAvailable ? 'off' : isBusy && engine === 'native' ? 'busy' : 'ready'
                }
              />
              <Cpu size={16} strokeWidth={1.5} />
              <span>FFmpeg Turbo</span>
            </button>

            <button
              type="button"
              className="seg-btn"
              data-selected={engine === 'wasm' ? 'true' : 'false'}
              disabled={isBusy}
              title="Автономная обработка прямо во вкладке браузера без передачи файла на сервер"
              onClick={() => onChangeEngine('wasm')}
            >
              <span
                className="status-dot"
                data-state={isBusy && engine === 'wasm' ? 'busy' : 'ready'}
              />
              <Globe size={16} strokeWidth={1.5} />
              <span>В браузере (WASM)</span>
            </button>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
            title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          >
            {theme === 'dark' ? (
              <Sun size={16} strokeWidth={1.5} />
            ) : (
              <Moon size={16} strokeWidth={1.5} />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
