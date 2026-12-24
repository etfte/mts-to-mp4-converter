import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DropZone } from './components/DropZone.tsx';
import { HeaderBar } from './components/HeaderBar.tsx';
import { PreviewMonitor } from './components/PreviewMonitor.tsx';
import { QueueList } from './components/QueueList.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { formatCliPreview, toMp4FileName } from './lib/ffmpegArgs.ts';
import { formatBytes } from './lib/formatters.ts';
import { inspectMtsHeaderClient } from './lib/mtsInspector.ts';
import {
  checkNativeServerHealth,
  convertMtsNative,
  probeMtsNative,
} from './lib/nativeEngine.ts';
import { convertMtsWasm } from './lib/wasmEngine.ts';
import { downloadCompletedAsZip } from './lib/zipExport.ts';
import type {
  ConversionSettings,
  EngineType,
  QueueItem,
} from './types/converter.ts';

const INITIAL_SETTINGS: ConversionSettings = {
  mode: 'remux',
  deinterlace: 'auto',
  quality: 'balanced',
  resolution: 'original',
  audio: 'aac-192',
  fastStart: true,
  trimStart: '',
  trimEnd: '',
};

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [engine, setEngine] = useState<EngineType>('wasm');
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [ffmpegVersion, setFfmpegVersion] = useState<string | null>(null);

  const [settings, setSettings] = useState<ConversionSettings>(INITIAL_SETTINGS);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isProcessingAll, setIsProcessingAll] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [zipping, setZipping] = useState(false);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const stopBatchRef = useRef(false);
  const itemsRef = useRef<QueueItem[]>(items);
  itemsRef.current = items;

  const settingsRef = useRef<ConversionSettings>(settings);
  settingsRef.current = settings;

  const engineRef = useRef<EngineType>(engine);
  engineRef.current = engine;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Detect native FFmpeg server availability on startup
  useEffect(() => {
    let mounted = true;
    void checkNativeServerHealth().then((health) => {
      if (!mounted) return;
      setNativeAvailable(health.available);
      setFfmpegVersion(health.ffmpegVersion);
      setEngine(health.available ? 'native' : 'wasm');
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Keyboard shortcut Ctrl+O to open file picker
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
        fileInput?.click();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const updateItem = useCallback((id: string, updater: (prev: QueueItem) => QueueItem) => {
    setItems((prev) => prev.map((item) => (item.id === id ? updater(item) : item)));
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      const created: QueueItem[] = files.map((file) => ({
        id: crypto.randomUUID(),
        file,
        outputName: toMp4FileName(file.name),
        status: 'queued',
        progress: 0,
        speedLabel: null,
        etaSec: null,
        probe: null,
        outputUrl: null,
        outputBlob: null,
        outputSizeBytes: null,
        elapsedMs: null,
        engineUsed: null,
        commandPreview: formatCliPreview(file.name, settingsRef.current, engineRef.current),
        errorMessage: null,
      }));

      setItems((prev) => [...prev, ...created]);
      setSelectedId((prevSelected) => prevSelected ?? created[0]?.id ?? null);

      // Run instant client MPEG-TS packet inspection + optional deep ffprobe in background
      for (const entry of created) {
        void (async () => {
          const clientProbe = await inspectMtsHeaderClient(entry.file).catch(() => null);
          if (clientProbe) {
            updateItem(entry.id, (prev) => ({
              ...prev,
              probe: prev.probe ?? clientProbe,
            }));
          }

          if (engineRef.current === 'native') {
            const deepProbe = await probeMtsNative(entry.file);
            if (deepProbe) {
              updateItem(entry.id, (prev) => ({
                ...prev,
                probe: deepProbe,
              }));
            }
          }
        })();
      }
    },
    [updateItem]
  );

  const handleLoadSample = useCallback(async () => {
    setLoadingSample(true);
    try {
      const baseUrl = new URL(import.meta.env.BASE_URL, window.location.href);
      const sampleUrl = new URL('samples/sony_handycam_1080i_sample.mts', baseUrl).href;
      const res = await fetch(sampleUrl);
      if (!res.ok) {
        throw new Error('Тестовый MTS-образец не найден');
      }
      const blob = await res.blob();
      const sampleFile = new File([blob], '00042_Sony_Handycam_1080i.MTS', {
        type: 'video/mp2t',
      });
      await addFiles([sampleFile]);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingSample(false);
    }
  }, [addFiles]);

  const runSingleConversion = useCallback(
    async (id: string): Promise<void> => {
      const target = itemsRef.current.find((i) => i.id === id);
      if (!target || target.status === 'converting') return;

      if (target.outputUrl && target.outputUrl.startsWith('blob:')) {
        URL.revokeObjectURL(target.outputUrl);
      }

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      const activeSettings = settingsRef.current;
      const activeEngine = engineRef.current;

      updateItem(id, (prev) => ({
        ...prev,
        status: 'converting',
        progress: 2,
        speedLabel: null,
        etaSec: null,
        errorMessage: null,
        outputUrl: null,
        outputBlob: null,
        outputSizeBytes: null,
        elapsedMs: null,
        engineUsed: activeEngine,
        commandPreview: formatCliPreview(prev.file.name, activeSettings, activeEngine),
      }));

      try {
        if (activeEngine === 'native') {
          const result = await convertMtsNative(
            target.file,
            activeSettings,
            {
              onProgress: (ev) => {
                updateItem(id, (prev) => ({
                  ...prev,
                  progress: ev.progress,
                  speedLabel: ev.speedLabel,
                  etaSec: ev.etaSec,
                  probe: ev.probe ?? prev.probe,
                }));
              },
            },
            controller.signal
          );

          updateItem(id, (prev) => ({
            ...prev,
            status: 'completed',
            progress: 100,
            etaSec: 0,
            outputUrl: result.downloadUrl,
            outputBlob: null,
            outputSizeBytes: result.outputSizeBytes,
            elapsedMs: result.elapsedMs,
            probe: result.probe ?? prev.probe,
          }));
          setSelectedId(id);
        } else {
          const result = await convertMtsWasm(
            target.file,
            activeSettings,
            {
              onEngineLoading: () => {
                updateItem(id, (prev) => ({
                  ...prev,
                  speedLabel: 'Загрузка WASM',
                }));
              },
              onProgress: (pct, speedLabel) => {
                updateItem(id, (prev) => ({
                  ...prev,
                  progress: pct,
                  speedLabel,
                }));
              },
              onProbeEnriched: (partial) => {
                updateItem(id, (prev) => ({
                  ...prev,
                  probe: prev.probe
                    ? { ...prev.probe, ...partial }
                    : {
                        container: 'MPEG-TS',
                        durationSec: partial.durationSec ?? 0,
                        sizeBytes: prev.file.size,
                        bitrateKbps: null,
                        videoCodec: 'H264',
                        videoProfile: null,
                        width: partial.width ?? null,
                        height: partial.height ?? null,
                        fps: partial.fps ?? null,
                        fieldOrder: partial.fieldOrder ?? null,
                        isInterlaced: partial.isInterlaced ?? false,
                        audioCodec: null,
                        audioChannels: null,
                        audioSampleRate: null,
                        hasSubtitleMetadata: false,
                      },
                }));
              },
            },
            controller.signal
          );

          updateItem(id, (prev) => ({
            ...prev,
            status: 'completed',
            progress: 100,
            etaSec: 0,
            outputUrl: result.url,
            outputBlob: result.blob,
            outputSizeBytes: result.outputSizeBytes,
            elapsedMs: result.elapsedMs,
          }));
          setSelectedId(id);
        }
      } catch (err) {
        const isAbort =
          (err instanceof DOMException && err.name === 'AbortError') ||
          controller.signal.aborted;

        updateItem(id, (prev) => ({
          ...prev,
          status: isAbort ? 'cancelled' : 'error',
          errorMessage: isAbort
            ? null
            : err instanceof Error
              ? err.message
              : 'Не удалось сконвертировать файл',
        }));
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [updateItem]
  );

  const handleConvertAll = useCallback(async () => {
    stopBatchRef.current = false;
    setIsProcessingAll(true);

    try {
      while (!stopBatchRef.current) {
        const nextItem = itemsRef.current.find(
          (i) =>
            i.status === 'queued' ||
            i.status === 'error' ||
            i.status === 'cancelled'
        );
        if (!nextItem) break;
        await runSingleConversion(nextItem.id);
      }
    } finally {
      setIsProcessingAll(false);
    }
  }, [runSingleConversion]);

  const handleStopAll = useCallback(() => {
    stopBatchRef.current = true;
    for (const controller of abortControllersRef.current.values()) {
      controller.abort();
    }
    abortControllersRef.current.clear();
    setIsProcessingAll(false);
  }, []);

  const handleCancelItem = useCallback((id: string) => {
    const ctrl = abortControllersRef.current.get(id);
    if (ctrl) {
      ctrl.abort();
      abortControllersRef.current.delete(id);
    }
  }, []);

  const handleRemoveItem = useCallback((id: string) => {
    setItems((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.outputUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(target.outputUrl);
      }
      return prev.filter((i) => i.id !== id);
    });
    setSelectedId((prevSel) => (prevSel === id ? null : prevSel));
  }, []);

  const handleClearAll = useCallback(() => {
    for (const item of itemsRef.current) {
      if (item.outputUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(item.outputUrl);
      }
    }
    setItems([]);
    setSelectedId(null);
  }, []);

  const handleDownloadZip = useCallback(async () => {
    setZipping(true);
    try {
      await downloadCompletedAsZip(itemsRef.current);
    } finally {
      setZipping(false);
    }
  }, []);

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  );

  const isAnyConverting = items.some((i) => i.status === 'converting');

  const totalInputBytes = useMemo(
    () => items.reduce((acc, i) => acc + i.file.size, 0),
    [items]
  );

  const hasInterlacedInQueue = useMemo(
    () => items.some((i) => Boolean(i.probe?.isInterlaced)),
    [items]
  );

  const hasAc3OrPcmInQueue = useMemo(
    () =>
      items.some((i) => {
        const ac = i.probe?.audioCodec?.toUpperCase() ?? '';
        return ac.includes('AC3') || ac.includes('PCM');
      }),
    [items]
  );

  const cliPreview = useMemo(
    () =>
      formatCliPreview(
        selectedItem?.file.name ?? '00000.MTS',
        settings,
        engine
      ),
    [selectedItem?.file.name, settings, engine]
  );

  return (
    <div className="app-shell">
      <HeaderBar
        engine={engine}
        nativeAvailable={nativeAvailable}
        ffmpegVersion={ffmpegVersion}
        isBusy={isAnyConverting || isProcessingAll}
        theme={theme}
        onChangeEngine={setEngine}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />

      <main className="workspace">
        <div className="col-main">
          <div className="page-intro">
            <div>
              <h1 className="page-title">Конвертация MTS и M2TS в MP4</h1>
              <p className="page-desc">
                Прямая перепаковка видеопотока AVCHD без потери резкости, перевод звука AC-3 в совместимый AAC и устранение чересстрочности 1080i
              </p>
            </div>

            <div className="telemetry-strip">
              <div className="telemetry-cell">
                <span className="telemetry-label">Движок</span>
                <span className="telemetry-value">
                  {engine === 'native'
                    ? `FFmpeg ${ffmpegVersion ?? 'Turbo'}`
                    : 'FFmpeg WASM 0.12'}
                </span>
              </div>
              <div className="telemetry-cell">
                <span className="telemetry-label">Объём очереди</span>
                <span className="telemetry-value">{formatBytes(totalInputBytes)}</span>
              </div>
            </div>
          </div>

          <DropZone
            compact={items.length > 0}
            loadingSample={loadingSample}
            onFilesSelected={(files) => {
              void addFiles(files);
            }}
            onLoadSample={() => {
              void handleLoadSample();
            }}
          />

          <QueueList
            items={items}
            selectedId={selectedItem?.id ?? null}
            isProcessingAll={isProcessingAll}
            zipping={zipping}
            onSelect={setSelectedId}
            onConvertSingle={(id) => {
              void runSingleConversion(id);
            }}
            onConvertAll={() => {
              void handleConvertAll();
            }}
            onStopAll={handleStopAll}
            onCancelItem={handleCancelItem}
            onRemoveItem={handleRemoveItem}
            onClearAll={handleClearAll}
            onDownloadZip={() => {
              void handleDownloadZip();
            }}
          />
        </div>

        <aside className="col-side">
          <PreviewMonitor selectedItem={selectedItem} settings={settings} />

          <SettingsPanel
            settings={settings}
            cliPreview={cliPreview}
            hasInterlacedInQueue={hasInterlacedInQueue}
            hasAc3OrPcmInQueue={hasAc3OrPcmInQueue}
            disabled={isAnyConverting || isProcessingAll}
            onChange={(patch) =>
              setSettings((prev) => ({ ...prev, ...patch }))
            }
          />
        </aside>
      </main>
    </div>
  );
}
