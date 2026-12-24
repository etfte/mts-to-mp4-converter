import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import { buildFfmpegArgs } from './ffmpegArgs.ts';
import type { ConversionSettings, StreamProbeInfo } from '../types/converter.ts';

let ffmpegInstance: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;

const CDN_BASE = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm';

async function resolveCoreUrls(): Promise<{ coreURL: string; wasmURL: string }> {
  try {
    const baseUrl = new URL(import.meta.env.BASE_URL, window.location.href);
    const localCoreJs = new URL('vendor/ffmpeg/ffmpeg-core.js', baseUrl).href;
    const localCoreWasm = new URL('vendor/ffmpeg/ffmpeg-core.wasm', baseUrl).href;

    const localHead = await fetch(localCoreJs, { method: 'HEAD' });
    if (localHead.ok) {
      const [coreURL, wasmURL] = await Promise.all([
        toBlobURL(localCoreJs, 'text/javascript'),
        toBlobURL(localCoreWasm, 'application/wasm'),
      ]);
      return { coreURL, wasmURL };
    }
  } catch {
    // Fallback to CDN
  }

  const [coreURL, wasmURL] = await Promise.all([
    toBlobURL(`${CDN_BASE}/ffmpeg-core.js`, 'text/javascript'),
    toBlobURL(`${CDN_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
  ]);
  return { coreURL, wasmURL };
}

export async function ensureWasmFfmpeg(): Promise<FFmpeg> {
  if (ffmpegInstance && ffmpegInstance.loaded) {
    return ffmpegInstance;
  }
  if (loadPromise) {
    return loadPromise;
  }

  loadPromise = (async () => {
    const ff = new FFmpeg();
    const { coreURL, wasmURL } = await resolveCoreUrls();
    await ff.load({ coreURL, wasmURL });
    ffmpegInstance = ff;
    return ff;
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    ffmpegInstance = null;
    throw err;
  }
}

export function isWasmLoaded(): boolean {
  return Boolean(ffmpegInstance?.loaded);
}

export interface WasmConvertCallbacks {
  onEngineLoading?: () => void;
  onProgress: (pct: number, speedLabel: string | null) => void;
  onProbeEnriched?: (partial: Partial<StreamProbeInfo>) => void;
}

export interface WasmConvertResult {
  blob: Blob;
  url: string;
  outputSizeBytes: number;
  elapsedMs: number;
}

function parseDurationFromLog(line: string): number | null {
  const m = line.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseTimeFromLog(line: string): { timeSec: number; speed: string | null } | null {
  const m = line.match(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!m) return null;
  const timeSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  const sm = line.match(/speed=\s*([\d.]+)x/i);
  return {
    timeSec,
    speed: sm ? `${Number(sm[1]).toFixed(1)}×` : null,
  };
}

export async function convertMtsWasm(
  file: File,
  settings: ConversionSettings,
  callbacks: WasmConvertCallbacks,
  signal: AbortSignal
): Promise<WasmConvertResult> {
  if (!isWasmLoaded()) {
    callbacks.onEngineLoading?.();
  }

  const ff = await ensureWasmFfmpeg();
  if (signal.aborted) {
    throw new DOMException('Конвертация отменена', 'AbortError');
  }

  const startedAt = performance.now();
  let detectedDuration = 0;
  let lastSpeed: string | null = null;

  const onLog = ({ message }: { message: string }) => {
    const dur = parseDurationFromLog(message);
    if (dur && dur > 0) {
      detectedDuration = dur;
      callbacks.onProbeEnriched?.({ durationSec: dur });
    }

    // Parse video dimensions & scan order from FFmpeg stream banner
    if (message.includes('Video:')) {
      const dimMatch = message.match(/\b(\d{3,4})x(\d{3,4})\b/);
      const fpsMatch = message.match(/([\d.]+)\s*fps/);
      const interlaced = /\b(top first|bottom first|tff|bff)\b/i.test(message);
      callbacks.onProbeEnriched?.({
        ...(dimMatch ? { width: Number(dimMatch[1]), height: Number(dimMatch[2]) } : {}),
        ...(fpsMatch ? { fps: Number(fpsMatch[1]) } : {}),
        ...(interlaced ? { isInterlaced: true, fieldOrder: 'tt' } : {}),
      });
    }

    const progressFromLog = parseTimeFromLog(message);
    if (progressFromLog) {
      if (progressFromLog.speed) {
        lastSpeed = progressFromLog.speed;
      }
      if (detectedDuration > 0) {
        const pct = Math.min(
          99,
          Math.max(1, Math.round((progressFromLog.timeSec / detectedDuration) * 100))
        );
        callbacks.onProgress(pct, lastSpeed);
      }
    }
  };

  const onProgress = ({ progress }: { progress: number }) => {
    if (Number.isFinite(progress) && progress > 0 && progress <= 1) {
      const pct = Math.min(99, Math.max(1, Math.round(progress * 100)));
      callbacks.onProgress(pct, lastSpeed);
    }
  };

  ff.on('log', onLog);
  ff.on('progress', onProgress);

  const mountDir = `/mnt_${Date.now()}`;
  const outPath = `/out_${Date.now()}.mp4`;
  let mountedWorkerFs = false;
  let inputPath = `${mountDir}/source.mts`;

  const onAbort = () => {
    ff.terminate();
    ffmpegInstance = null;
    loadPromise = null;
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    try {
      await ff.createDir(mountDir);
      await ff.mount(
        FFFSType.WORKERFS,
        { blobs: [{ name: 'source.mts', data: file }] },
        mountDir
      );
      mountedWorkerFs = true;
    } catch {
      inputPath = `/in_${Date.now()}.mts`;
      await ff.writeFile(inputPath, await fetchFile(file));
    }

    const args = buildFfmpegArgs(inputPath, outPath, settings, 'wasm');
    const exitCode = await ff.exec(args);

    if (signal.aborted) {
      throw new DOMException('Конвертация отменена', 'AbortError');
    }

    if (exitCode !== 0) {
      throw new Error(`Движок WebAssembly завершился с кодом ${exitCode}`);
    }

    const rawData = await ff.readFile(outPath);
    const bytes =
      rawData instanceof Uint8Array
        ? new Uint8Array(rawData)
        : new TextEncoder().encode(rawData);

    const blob = new Blob([bytes], { type: 'video/mp4' });
    const url = URL.createObjectURL(blob);
    const elapsedMs = Math.round(performance.now() - startedAt);

    return {
      blob,
      url,
      outputSizeBytes: blob.size,
      elapsedMs,
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    ff.off('log', onLog);
    ff.off('progress', onProgress);

    if (ffmpegInstance?.loaded) {
      await ff.deleteFile(outPath).catch(() => undefined);
      if (mountedWorkerFs) {
        await ff.unmount(mountDir).catch(() => undefined);
        await ff.deleteDir(mountDir).catch(() => undefined);
      } else {
        await ff.deleteFile(inputPath).catch(() => undefined);
      }
    }
  }
}
