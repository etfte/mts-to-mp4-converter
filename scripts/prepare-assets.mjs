import { copyFile, mkdir, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function copyFfmpegWasmCore() {
  const srcDir = path.join(rootDir, 'node_modules', '@ffmpeg', 'core', 'dist', 'esm');
  const destDir = path.join(rootDir, 'public', 'vendor', 'ffmpeg');
  await mkdir(destDir, { recursive: true });

  for (const fileName of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
    const srcFile = path.join(srcDir, fileName);
    const destFile = path.join(destDir, fileName);
    if (await exists(srcFile)) {
      await copyFile(srcFile, destFile);
      console.log(`[prepare-assets] Copied ${fileName} -> public/vendor/ffmpeg/${fileName}`);
    }
  }
}

async function generateSampleMts() {
  const sampleDir = path.join(rootDir, 'public', 'samples');
  const samplePath = path.join(sampleDir, 'sony_handycam_1080i_sample.mts');
  await mkdir(sampleDir, { recursive: true });

  if (await exists(samplePath)) {
    return;
  }

  const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    console.log('[prepare-assets] Native ffmpeg not in PATH, skipping sample .mts generation.');
    return;
  }

  const args = [
    '-y',
    '-f', 'lavfi',
    '-i', 'testsrc2=size=1920x1080:rate=25:duration=4',
    '-f', 'lavfi',
    '-i', 'sine=frequency=523.25:beep_factor=2:sample_rate=48000:duration=4',
    '-af', 'pan=stereo|c0=0.25*c0|c1=0.25*c0',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '28',
    '-pix_fmt', 'yuv420p',
    '-flags', '+ilme+ildct',
    '-x264opts', 'tff=1',
    '-c:a', 'ac3',
    '-b:a', '192k',
    '-f', 'mpegts',
    samplePath,
  ];

  const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (res.status === 0) {
    console.log('[prepare-assets] Generated real AVCHD sample: public/samples/sony_handycam_1080i_sample.mts');
  } else {
    console.warn('[prepare-assets] Sample generation skipped:', res.stderr?.slice(-300));
  }
}

await copyFfmpegWasmCore();
await generateSampleMts();
