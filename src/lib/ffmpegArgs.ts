import type { ConversionSettings, EngineType, QualityPreset } from '../types/converter.ts';

const TIME_PATTERN = /^(?:\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?|\d+(?:\.\d{1,3})?)$/;

const CRF_BY_QUALITY: Record<QualityPreset, string> = {
  high: '18',
  balanced: '22',
  compact: '27',
};

export function sanitizeTimeInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return TIME_PATTERN.test(trimmed) ? trimmed : null;
}

export function parseTimeToSeconds(raw: string): number | null {
  const clean = sanitizeTimeInput(raw);
  if (!clean) return null;
  if (!clean.includes(':')) {
    const val = Number(clean);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

export function toMp4FileName(originalName: string): string {
  const base = originalName.replace(/\.(mts|m2ts|ts|m2t|avchd)$/i, '');
  const safeBase = base.trim() || 'video';
  return `${safeBase}.mp4`;
}

export function buildFfmpegArgs(
  inputPath: string,
  outputPath: string,
  settings: ConversionSettings,
  engine: EngineType
): string[] {
  const args: string[] = ['-y', '-fflags', '+genpts'];

  const startClean = sanitizeTimeInput(settings.trimStart);
  const endClean = sanitizeTimeInput(settings.trimEnd);

  if (startClean) {
    args.push('-ss', startClean);
  }

  args.push('-i', inputPath);

  if (endClean) {
    if (startClean) {
      const startSec = parseTimeToSeconds(startClean);
      const endSec = parseTimeToSeconds(endClean);
      if (startSec !== null && endSec !== null && endSec > startSec) {
        args.push('-t', (endSec - startSec).toFixed(3));
      }
    } else {
      args.push('-to', endClean);
    }
  }

  // Pick main video + optional main audio, stripping incompatible AVCHD PGS timestamp streams
  args.push('-map', '0:v:0');

  if (settings.audio === 'mute') {
    args.push('-an');
  } else {
    args.push('-map', '0:a:0?');
  }

  if (settings.mode === 'remux') {
    args.push('-c:v', 'copy');
  } else {
    const filters: string[] = [];

    if (settings.deinterlace === 'auto') {
      filters.push('yadif=0:-1:1');
    } else if (settings.deinterlace === 'yadif-frame') {
      filters.push('yadif=0:-1:0');
    } else if (settings.deinterlace === 'yadif-bob') {
      filters.push('yadif=1:-1:0');
    }

    if (settings.resolution === '1080p') {
      filters.push('scale=-2:1080');
    } else if (settings.resolution === '720p') {
      filters.push('scale=-2:720');
    } else if (settings.resolution === '480p') {
      filters.push('scale=-2:480');
    }

    if (filters.length > 0) {
      args.push('-vf', filters.join(','));
    }

    args.push(
      '-c:v',
      'libx264',
      '-preset',
      engine === 'wasm' ? 'ultrafast' : 'veryfast',
      '-crf',
      CRF_BY_QUALITY[settings.quality],
      '-pix_fmt',
      'yuv420p'
    );
  }

  if (settings.audio === 'aac-192') {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  } else if (settings.audio === 'aac-320') {
    args.push('-c:a', 'aac', '-b:a', '320k', '-ac', '2');
  } else if (settings.audio === 'copy') {
    args.push('-c:a', 'copy');
  }

  if (settings.fastStart) {
    args.push('-movflags', '+faststart');
  }

  args.push(outputPath);
  return args;
}

export function formatCliPreview(originalName: string, settings: ConversionSettings, engine: EngineType): string {
  const outName = toMp4FileName(originalName);
  const args = buildFfmpegArgs(`"${originalName}"`, `"${outName}"`, settings, engine).filter((a) => a !== '-y');
  return `ffmpeg ${args.join(' ')}`;
}
