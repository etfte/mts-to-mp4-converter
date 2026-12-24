export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes === 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** exp;
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatTimecode(seconds: number | null | undefined, includeFrames = false): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return includeFrames ? '00:00:00.00' : '00:00';
  }
  const totalSec = Math.floor(seconds);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const centis = Math.floor((seconds - totalSec) * 100);

  const hh = String(hrs).padStart(2, '0');
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');

  if (includeFrames) {
    const cc = String(centis).padStart(2, '0');
    return `${hh}:${mm}:${ss}.${cc}`;
  }
  return hrs > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatElapsed(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} мс`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)} с`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins} мин ${rem} с`;
}

export function formatSizeDelta(inputBytes: number, outputBytes: number | null): string | null {
  if (!outputBytes || inputBytes <= 0) return null;
  const diffPct = Math.round(((outputBytes - inputBytes) / inputBytes) * 100);
  if (diffPct === 0) return '0%';
  return diffPct > 0 ? `+${diffPct}%` : `${diffPct}%`;
}
