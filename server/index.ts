import http from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import Busboy from 'busboy';
import { buildFfmpegArgs, parseTimeToSeconds, toMp4FileName } from '../src/lib/ffmpegArgs.ts';
import type { ConversionSettings, StreamProbeInfo } from '../src/types/converter.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const tempRoot = path.join(rootDir, '.temp_jobs');

const PORT = Number(process.env.PORT ?? 3456);
const API_ONLY = process.env.API_ONLY === '1';

interface ConversionJob {
  id: string;
  originalName: string;
  outputName: string;
  jobDir: string;
  inputPath: string;
  outputPath: string;
  status: 'converting' | 'completed' | 'error' | 'cancelled';
  progress: number;
  speedLabel: string | null;
  etaSec: number | null;
  durationSec: number;
  outputSizeBytes: number | null;
  elapsedMs: number | null;
  startedAt: number;
  errorMessage: string | null;
  probe: StreamProbeInfo | null;
  proc: ChildProcess | null;
  listeners: Set<http.ServerResponse>;
}

const jobs = new Map<string, ConversionJob>();

function detectFfmpegVersion(): string | null {
  try {
    const res = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 4000 });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.split(/\r?\n/)[0]?.trim() ?? '';
      const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
      return match ? match[1] : firstLine.slice(0, 48);
    }
  } catch {
    // ffmpeg not installed
  }
  return null;
}

const cachedFfmpegVersion = detectFfmpegVersion();

function setCommonHeaders(res: http.ServerResponse): void {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  setCommonHeaders(res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function parseFrameRate(raw?: string): number | null {
  if (!raw || raw === '0/0') return null;
  const [numStr, denStr] = raw.split('/');
  const num = Number(numStr);
  const den = denStr ? Number(denStr) : 1;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  const fps = num / den;
  return fps > 0 && fps < 1000 ? Math.round(fps * 100) / 100 : null;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  field_order?: string;
  channels?: number;
  sample_rate?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    size?: string;
    bit_rate?: string;
  };
}

function runFfprobe(filePath: string, fallbackSize: number): Promise<StreamProbeInfo> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { shell: false }
    );

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `ffprobe завершился с кодом ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as FfprobeOutput;
        const streams = parsed.streams ?? [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const aStream = streams.find((s) => s.codec_type === 'audio');
        const hasSubs = streams.some(
          (s) => s.codec_type === 'subtitle' || s.codec_name === 'hdmv_pgs_subtitle'
        );

        const fieldOrder = vStream?.field_order ?? null;
        const isInterlaced = Boolean(
          fieldOrder && fieldOrder !== 'progressive' && fieldOrder !== 'unknown'
        );

        const durationSec = Number(parsed.format?.duration ?? 0) || 0;
        const sizeBytes = Number(parsed.format?.size ?? fallbackSize) || fallbackSize;
        const bitRateRaw = Number(parsed.format?.bit_rate ?? 0);

        resolve({
          container: parsed.format?.format_name?.includes('mpegts')
            ? 'MPEG-TS (AVCHD)'
            : (parsed.format?.format_name ?? 'MPEG-TS'),
          durationSec,
          sizeBytes,
          bitrateKbps: bitRateRaw > 0 ? Math.round(bitRateRaw / 1000) : null,
          videoCodec: vStream?.codec_name ? vStream.codec_name.toUpperCase() : null,
          videoProfile: vStream?.profile ?? null,
          width: vStream?.width ?? null,
          height: vStream?.height ?? null,
          fps: parseFrameRate(vStream?.avg_frame_rate) ?? parseFrameRate(vStream?.r_frame_rate),
          fieldOrder,
          isInterlaced,
          audioCodec: aStream?.codec_name ? aStream.codec_name.toUpperCase() : null,
          audioChannels: aStream?.channels ?? null,
          audioSampleRate: aStream?.sample_rate ? Number(aStream.sample_rate) : null,
          hasSubtitleMetadata: hasSubs,
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

interface UploadedPayload {
  filePath: string;
  originalName: string;
  sizeBytes: number;
  fields: Record<string, string>;
}

function receiveMultipartFile(req: http.IncomingMessage, targetDir: string): Promise<UploadedPayload> {
  return new Promise((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: 16 * 1024 * 1024 * 1024 }, // Up to 16 GB camcorder clips
    });

    const fields: Record<string, string> = {};
    let savedPath = '';
    let originalName = 'input.mts';
    let sizeBytes = 0;
    let fileWritePromise: Promise<void> | null = null;

    bb.on('field', (name, val) => {
      fields[name] = val;
    });

    bb.on('file', (_name, stream, info) => {
      originalName = info.filename || 'input.mts';
      const ext = path.extname(originalName).replace(/[^.a-zA-Z0-9]/g, '') || '.mts';
      savedPath = path.join(targetDir, `source${ext}`);
      const out = createWriteStream(savedPath);

      stream.on('data', (chunk: Buffer) => {
        sizeBytes += chunk.length;
      });

      fileWritePromise = new Promise<void>((resWrite, rejWrite) => {
        out.on('finish', () => resWrite());
        out.on('error', (err) => rejWrite(err));
        stream.on('error', (err) => rejWrite(err));
      });

      stream.pipe(out);
    });

    bb.on('error', (err) => reject(err));
    bb.on('close', async () => {
      try {
        if (!savedPath || !fileWritePromise) {
          reject(new Error('Файл не был передан в запросе'));
          return;
        }
        await fileWritePromise;
        resolve({ filePath: savedPath, originalName, sizeBytes, fields });
      } catch (err) {
        reject(err);
      }
    });

    req.pipe(bb);
  });
}

function broadcastJobUpdate(job: ConversionJob): void {
  const payload = JSON.stringify({
    id: job.id,
    status: job.status,
    progress: job.progress,
    speedLabel: job.speedLabel,
    etaSec: job.etaSec,
    outputSizeBytes: job.outputSizeBytes,
    elapsedMs: job.elapsedMs,
    probe: job.probe,
    errorMessage: job.errorMessage,
  });

  for (const client of job.listeners) {
    client.write(`data: ${payload}\n\n`);
    if (job.status === 'completed' || job.status === 'error' || job.status === 'cancelled') {
      client.end();
      job.listeners.delete(client);
    }
  }
}

function parseDefaultSettings(raw?: string): ConversionSettings {
  const fallback: ConversionSettings = {
    mode: 'remux',
    deinterlace: 'auto',
    quality: 'balanced',
    resolution: 'original',
    audio: 'aac-192',
    fastStart: true,
    trimStart: '',
    trimEnd: '',
  };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<ConversionSettings>;
    return {
      mode: parsed.mode === 'transcode' ? 'transcode' : 'remux',
      deinterlace:
        parsed.deinterlace === 'yadif-frame' ||
        parsed.deinterlace === 'yadif-bob' ||
        parsed.deinterlace === 'off'
          ? parsed.deinterlace
          : 'auto',
      quality:
        parsed.quality === 'high' || parsed.quality === 'compact' ? parsed.quality : 'balanced',
      resolution:
        parsed.resolution === '1080p' ||
        parsed.resolution === '720p' ||
        parsed.resolution === '480p'
          ? parsed.resolution
          : 'original',
      audio:
        parsed.audio === 'aac-320' || parsed.audio === 'copy' || parsed.audio === 'mute'
          ? parsed.audio
          : 'aac-192',
      fastStart: parsed.fastStart !== false,
      trimStart: typeof parsed.trimStart === 'string' ? parsed.trimStart : '',
      trimEnd: typeof parsed.trimEnd === 'string' ? parsed.trimEnd : '',
    };
  } catch {
    return fallback;
  }
}

function computeTargetDuration(totalDuration: number, settings: ConversionSettings): number {
  const s = parseTimeToSeconds(settings.trimStart) ?? 0;
  const e = parseTimeToSeconds(settings.trimEnd);
  if (e !== null && e > s) {
    return totalDuration > 0 ? Math.min(totalDuration - s, e - s) : e - s;
  }
  return Math.max(0, totalDuration - s);
}

function startFfmpegJob(job: ConversionJob, settings: ConversionSettings): void {
  const ffArgs = [
    '-hide_banner',
    '-nostats',
    '-progress',
    'pipe:1',
    ...buildFfmpegArgs(job.inputPath, job.outputPath, settings, 'native'),
  ];

  const targetDuration = computeTargetDuration(job.durationSec, settings);
  const proc = spawn('ffmpeg', ffArgs, { shell: false });
  job.proc = proc;

  let stdoutBuf = '';
  let stderrTail = '';

  proc.stdout.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? '';

    let outTimeSec: number | null = null;
    let speedNum: number | null = null;

    for (const line of lines) {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      const val = line.slice(eqIdx + 1).trim();

      if (key === 'out_time_us' || key === 'out_time_ms') {
        const us = Number(val);
        if (Number.isFinite(us) && us >= 0) {
          outTimeSec = us / 1_000_000;
        }
      } else if (key === 'speed') {
        const cleanSpeed = val.replace(/x$/i, '');
        const parsedSpeed = Number(cleanSpeed);
        if (Number.isFinite(parsedSpeed) && parsedSpeed > 0) {
          speedNum = parsedSpeed;
          job.speedLabel = `${parsedSpeed.toFixed(1)}×`;
        }
      }
    }

    if (outTimeSec !== null && targetDuration > 0) {
      const pct = Math.min(99, Math.max(1, Math.round((outTimeSec / targetDuration) * 100)));
      job.progress = pct;
      if (speedNum && speedNum > 0) {
        const remaining = Math.max(0, (targetDuration - outTimeSec) / speedNum);
        job.etaSec = Math.ceil(remaining);
      }
      broadcastJobUpdate(job);
    }
  });

  proc.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2500);
  });

  proc.on('error', (err) => {
    if (job.status === 'cancelled') return;
    job.status = 'error';
    job.errorMessage = `Ошибка запуска FFmpeg: ${err.message}`;
    broadcastJobUpdate(job);
  });

  proc.on('close', async (code) => {
    job.proc = null;
    if (job.status === 'cancelled') return;

    if (code === 0) {
      try {
        const outStat = await stat(job.outputPath);
        job.outputSizeBytes = outStat.size;
        job.elapsedMs = Date.now() - job.startedAt;
        job.progress = 100;
        job.etaSec = 0;
        job.status = 'completed';
        await rm(job.inputPath, { force: true });
      } catch {
        job.status = 'error';
        job.errorMessage = 'Выходной MP4 файл не был сформирован';
      }
    } else {
      job.status = 'error';
      const lastErrLine =
        stderrTail
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-2)
          .join(' ') || `Код выхода FFmpeg: ${code}`;
      job.errorMessage = lastErrLine;
      await rm(job.inputPath, { force: true }).catch(() => undefined);
    }
    broadcastJobUpdate(job);
  });
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveFileWithRange(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  contentType: string,
  downloadName?: string
): Promise<void> {
  const fileStat = await stat(filePath);
  const total = fileStat.size;

  setCommonHeaders(res);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');

  if (downloadName) {
    const encoded = encodeURIComponent(downloadName);
    const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
    );
  }

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? parseInt(match[2], 10) : total - 1;
      if (start >= 0 && start < total && end >= start && end < total) {
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', end - start + 1);
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', total);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

await mkdir(tempRoot, { recursive: true });

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      setCommonHeaders(res);
      res.statusCode = 204;
      res.end();
      return;
    }

    const urlObj = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = urlObj.pathname;

    // 1. Health check
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        available: Boolean(cachedFfmpegVersion),
        ffmpegVersion: cachedFfmpegVersion,
      });
      return;
    }

    // 2. Probe AVCHD / MTS stream metadata
    if (req.method === 'POST' && pathname === '/api/probe') {
      if (!cachedFfmpegVersion) {
        sendJson(res, 503, { error: 'Локальный FFmpeg не установлен' });
        return;
      }
      const probeDir = path.join(tempRoot, `probe_${randomUUID()}`);
      await mkdir(probeDir, { recursive: true });
      try {
        const uploaded = await receiveMultipartFile(req, probeDir);
        const info = await runFfprobe(uploaded.filePath, uploaded.sizeBytes);
        sendJson(res, 200, info);
      } finally {
        await rm(probeDir, { recursive: true, force: true }).catch(() => undefined);
      }
      return;
    }

    // 3. Start MTS -> MP4 conversion job
    if (req.method === 'POST' && pathname === '/api/convert') {
      if (!cachedFfmpegVersion) {
        sendJson(res, 503, { error: 'Локальный FFmpeg не установлен' });
        return;
      }
      const jobId = randomUUID();
      const jobDir = path.join(tempRoot, jobId);
      await mkdir(jobDir, { recursive: true });

      const uploaded = await receiveMultipartFile(req, jobDir);
      const settings = parseDefaultSettings(uploaded.fields.settings);
      const probe = await runFfprobe(uploaded.filePath, uploaded.sizeBytes).catch(() => null);
      const outputName = toMp4FileName(uploaded.originalName);
      const outputPath = path.join(jobDir, 'output.mp4');

      const job: ConversionJob = {
        id: jobId,
        originalName: uploaded.originalName,
        outputName,
        jobDir,
        inputPath: uploaded.filePath,
        outputPath,
        status: 'converting',
        progress: 1,
        speedLabel: null,
        etaSec: null,
        durationSec: probe?.durationSec ?? 0,
        outputSizeBytes: null,
        elapsedMs: null,
        startedAt: Date.now(),
        errorMessage: null,
        probe,
        proc: null,
        listeners: new Set(),
      };

      jobs.set(jobId, job);
      startFfmpegJob(job, settings);

      sendJson(res, 200, {
        jobId,
        probe,
      });
      return;
    }

    // 4. Job routes: /api/jobs/:id/(events|status|download) or DELETE /api/jobs/:id
    const jobMatch = pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})(?:\/(events|status|download))?$/i);
    if (jobMatch) {
      const jobId = jobMatch[1];
      const subAction = jobMatch[2] ?? '';
      const job = jobs.get(jobId);

      if (!job) {
        sendJson(res, 404, { error: 'Задача не найдена' });
        return;
      }

      if (req.method === 'DELETE' && !subAction) {
        job.status = 'cancelled';
        if (job.proc) {
          job.proc.kill('SIGKILL');
        }
        broadcastJobUpdate(job);
        jobs.delete(jobId);
        await rm(job.jobDir, { recursive: true, force: true }).catch(() => undefined);
        sendJson(res, 200, { cancelled: true });
        return;
      }

      if (req.method === 'GET' && subAction === 'status') {
        sendJson(res, 200, {
          id: job.id,
          status: job.status,
          progress: job.progress,
          speedLabel: job.speedLabel,
          etaSec: job.etaSec,
          outputSizeBytes: job.outputSizeBytes,
          elapsedMs: job.elapsedMs,
          probe: job.probe,
          errorMessage: job.errorMessage,
        });
        return;
      }

      if (req.method === 'GET' && subAction === 'events') {
        setCommonHeaders(res);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        const initial = JSON.stringify({
          id: job.id,
          status: job.status,
          progress: job.progress,
          speedLabel: job.speedLabel,
          etaSec: job.etaSec,
          outputSizeBytes: job.outputSizeBytes,
          elapsedMs: job.elapsedMs,
          probe: job.probe,
          errorMessage: job.errorMessage,
        });
        res.write(`data: ${initial}\n\n`);

        if (job.status === 'completed' || job.status === 'error' || job.status === 'cancelled') {
          res.end();
          return;
        }

        job.listeners.add(res);
        req.on('close', () => {
          job.listeners.delete(res);
        });
        return;
      }

      if (req.method === 'GET' && subAction === 'download') {
        if (job.status !== 'completed') {
          sendJson(res, 409, { error: 'Файл ещё не готов' });
          return;
        }
        const forceAttachment = urlObj.searchParams.get('download') === '1';
        await serveFileWithRange(req, res, job.outputPath, 'video/mp4', job.outputName);
        if (forceAttachment) {
          // Content-Disposition already set; attachment handled on client via <a download> or header
        }
        return;
      }
    }

    // 5. Production static serving from dist/
    if (!API_ONLY) {
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidate = path.resolve(distDir, relPath);
      if (candidate.startsWith(distDir)) {
        try {
          const s = await stat(candidate);
          if (s.isFile()) {
            const ext = path.extname(candidate).toLowerCase();
            await serveFileWithRange(
              req,
              res,
              candidate,
              MIME_BY_EXT[ext] ?? 'application/octet-stream'
            );
            return;
          }
        } catch {
          // Fallback to SPA index.html
        }
      }
      const indexHtml = path.join(distDir, 'index.html');
      try {
        await serveFileWithRange(req, res, indexHtml, 'text/html; charset=utf-8');
        return;
      } catch {
        sendJson(res, 404, { error: 'Сборка dist не найдена. Выполните npm run build.' });
        return;
      }
    }

    sendJson(res, 404, { error: 'Маршрут не найден' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Внутренняя ошибка сервера';
    if (!res.headersSent) {
      sendJson(res, 500, { error: message });
    } else {
      res.end();
    }
  }
});

// Periodic cleanup of jobs older than 2 hours
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, job] of jobs.entries()) {
    if (job.startedAt < cutoff && job.status !== 'converting') {
      jobs.delete(id);
      rm(job.jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}, 15 * 60 * 1000).unref();

async function cleanShutdown() {
  for (const job of jobs.values()) {
    job.proc?.kill('SIGKILL');
  }
  await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  process.exit(0);
}

process.on('SIGINT', cleanShutdown);
process.on('SIGTERM', cleanShutdown);

server.listen(PORT, '127.0.0.1', () => {
  console.log(
    `[AVCHD Server] Listening on http://127.0.0.1:${PORT} (FFmpeg: ${cachedFfmpegVersion ?? 'unavailable'})`
  );
});
