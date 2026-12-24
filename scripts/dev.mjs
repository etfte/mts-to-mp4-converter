import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const isWin = process.platform === 'win32';
const npxBin = isWin ? 'npx.cmd' : 'npx';

const apiPort = process.env.API_PORT ?? '3457';

const apiProc = spawn(npxBin, ['tsx', 'server/index.ts'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: isWin,
  env: { ...process.env, PORT: apiPort, API_ONLY: '1' },
});

const viteProc = spawn(npxBin, ['vite', '--port', '3456'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: isWin,
  env: { ...process.env, API_PORT: apiPort },
});

function shutdown() {
  apiProc.kill();
  viteProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
