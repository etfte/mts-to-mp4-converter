import type {
  ConversionSettings,
  ServerHealthResponse,
  StreamProbeInfo,
} from '../types/converter.ts';

export interface NativeProgressEvent {
  status: 'converting' | 'completed' | 'error' | 'cancelled';
  progress: number;
  speedLabel: string | null;
  etaSec: number | null;
  outputSizeBytes: number | null;
  elapsedMs: number | null;
  probe: StreamProbeInfo | null;
  errorMessage: string | null;
}

export async function checkNativeServerHealth(): Promise<ServerHealthResponse> {
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    return { available: false, ffmpegVersion: null };
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch('/api/health', { signal: controller.signal });
    if (!res.ok) return { available: false, ffmpegVersion: null };
    const data = (await res.json()) as ServerHealthResponse;
    return {
      available: Boolean(data.available),
      ffmpegVersion: data.ffmpegVersion ?? null,
    };
  } catch {
    return { available: false, ffmpegVersion: null };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function probeMtsNative(
  file: File,
  signal?: AbortSignal
): Promise<StreamProbeInfo | null> {
  try {
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch('/api/probe', {
      method: 'POST',
      body: form,
      signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as StreamProbeInfo;
  } catch {
    return null;
  }
}

export interface NativeConvertCallbacks {
  onProgress: (ev: NativeProgressEvent) => void;
}

export interface NativeConvertResult {
  downloadUrl: string;
  outputSizeBytes: number | null;
  elapsedMs: number | null;
  probe: StreamProbeInfo | null;
}

export async function convertMtsNative(
  file: File,
  settings: ConversionSettings,
  callbacks: NativeConvertCallbacks,
  signal: AbortSignal
): Promise<NativeConvertResult> {
  const form = new FormData();
  form.append('settings', JSON.stringify(settings));
  form.append('file', file, file.name);

  const startRes = await fetch('/api/convert', {
    method: 'POST',
    body: form,
    signal,
  });

  if (!startRes.ok) {
    const errBody = (await startRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error ?? `Ошибка сервера (${startRes.status})`);
  }

  const { jobId, probe: initialProbe } = (await startRes.json()) as {
    jobId: string;
    probe: StreamProbeInfo | null;
  };

  return new Promise<NativeConvertResult>((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${jobId}/events`);
    let settled = false;

    const cleanup = () => {
      es.close();
      signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void fetch(`/api/jobs/${jobId}`, { method: 'DELETE' }).catch(() => undefined);
      reject(new DOMException('Конвертация отменена пользователем', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    es.onmessage = (msg) => {
      if (settled) return;
      try {
        const data = JSON.parse(msg.data as string) as NativeProgressEvent;
        callbacks.onProgress(data);

        if (data.status === 'completed') {
          settled = true;
          cleanup();
          resolve({
            downloadUrl: `/api/jobs/${jobId}/download`,
            outputSizeBytes: data.outputSizeBytes,
            elapsedMs: data.elapsedMs,
            probe: data.probe ?? initialProbe,
          });
        } else if (data.status === 'error') {
          settled = true;
          cleanup();
          reject(new Error(data.errorMessage ?? 'Ошибка конвертации FFmpeg'));
        } else if (data.status === 'cancelled') {
          settled = true;
          cleanup();
          reject(new DOMException('Конвертация отменена', 'AbortError'));
        }
      } catch (err) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('Ошибка чтения потока прогресса'));
      }
    };

    es.onerror = () => {
      if (settled) return;
      // Fallback status check in case EventSource closed right at job completion
      void fetch(`/api/jobs/${jobId}/status`)
        .then(async (r) => {
          if (!r.ok) throw new Error('Потеряно соединение с локальным сервером FFmpeg');
          const state = (await r.json()) as NativeProgressEvent;
          if (state.status === 'completed') {
            settled = true;
            cleanup();
            resolve({
              downloadUrl: `/api/jobs/${jobId}/download`,
              outputSizeBytes: state.outputSizeBytes,
              elapsedMs: state.elapsedMs,
              probe: state.probe ?? initialProbe,
            });
          } else if (state.status === 'error') {
            settled = true;
            cleanup();
            reject(new Error(state.errorMessage ?? 'Ошибка FFmpeg'));
          }
        })
        .catch((err: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err instanceof Error ? err : new Error('Сбой соединения с сервером'));
        });
    };
  });
}
