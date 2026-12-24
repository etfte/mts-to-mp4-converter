/// <reference lib="esnext" />
/// <reference lib="webworker" />

const CORE_FALLBACK_URL = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.js';

const FFMessageType = {
  LOAD: 'LOAD',
  EXEC: 'EXEC',
  FFPROBE: 'FFPROBE',
  WRITE_FILE: 'WRITE_FILE',
  READ_FILE: 'READ_FILE',
  DELETE_FILE: 'DELETE_FILE',
  RENAME: 'RENAME',
  CREATE_DIR: 'CREATE_DIR',
  LIST_DIR: 'LIST_DIR',
  DELETE_DIR: 'DELETE_DIR',
  ERROR: 'ERROR',
  PROGRESS: 'PROGRESS',
  LOG: 'LOG',
  MOUNT: 'MOUNT',
  UNMOUNT: 'UNMOUNT',
} as const;

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB blocks — eliminates 2GB/4GB contiguous ArrayBuffer limit

interface EmscriptenNode {
  id: number;
  name: string;
  mode: number;
  rdev: number;
  parent: EmscriptenNode;
  contents: Record<string, EmscriptenNode> | Uint8Array | null;
  chunks?: Uint8Array[];
  usedBytes: number;
  timestamp: number;
  node_ops: Record<string, unknown>;
  stream_ops: Record<string, unknown>;
}

interface EmscriptenStream {
  node: EmscriptenNode;
  position: number;
}

interface EmscriptenFS {
  ErrnoError: new (errno: number) => Error;
  filesystems: Record<string, unknown>;
  createNode: (
    parent: EmscriptenNode | null,
    name: string,
    mode: number,
    dev: number
  ) => EmscriptenNode;
  isDir: (mode: number) => boolean;
  isFile: (mode: number) => boolean;
  lookupPath: (path: string) => { node: EmscriptenNode };
  mkdir: (path: string) => void;
  rmdir: (path: string) => void;
  readdir: (path: string) => string[];
  stat: (path: string) => { mode: number; size: number };
  unlink: (path: string) => void;
  rename: (oldPath: string, newPath: string) => void;
  writeFile: (path: string, data: Uint8Array | string) => void;
  readFile: (path: string, opts: { encoding?: string }) => Uint8Array | string;
  mount: (fs: unknown, opts: unknown, mountPoint: string) => void;
  unmount: (mountPoint: string) => void;
}

interface FFmpegCoreInstance {
  FS: EmscriptenFS;
  ret: number;
  setTimeout: (ms: number) => void;
  exec: (...args: string[]) => void;
  ffprobe: (...args: string[]) => void;
  reset: () => void;
  setLogger: (cb: (data: unknown) => void) => void;
  setProgress: (cb: (data: unknown) => void) => void;
}

declare const self: DedicatedWorkerGlobalScope & {
  createFFmpegCore?: (cfg: { mainScriptUrlOrBlob: string }) => Promise<FFmpegCoreInstance>;
};

let ffmpeg: FFmpegCoreInstance | null = null;
let chunkFsRegistered = false;

function registerChunkFs(fs: EmscriptenFS): void {
  if (chunkFsRegistered) return;
  const memfs = fs.filesystems.MEMFS as {
    createNode: (
      parent: EmscriptenNode | null,
      name: string,
      mode: number,
      dev: number
    ) => EmscriptenNode;
    ops_table: {
      dir: { node: Record<string, unknown>; stream: Record<string, unknown> };
    };
  };

  const resizeChunks = (node: EmscriptenNode, newSize: number) => {
    if (!node.chunks) node.chunks = [];
    if (newSize <= 0) {
      node.chunks = [];
      node.usedBytes = 0;
      return;
    }
    if (newSize < node.usedBytes) {
      const keepCount = Math.ceil(newSize / CHUNK_SIZE);
      node.chunks.length = keepCount;
      const tailRem = newSize - (keepCount - 1) * CHUNK_SIZE;
      const lastChunk = node.chunks[keepCount - 1];
      if (lastChunk && tailRem < CHUNK_SIZE) {
        lastChunk.fill(0, tailRem);
      }
    }
    node.usedBytes = newSize;
  };

  const fileNodeOps = {
    getattr(node: EmscriptenNode) {
      return {
        dev: 1,
        ino: node.id,
        mode: node.mode,
        nlink: 1,
        uid: 0,
        gid: 0,
        rdev: node.rdev,
        size: node.usedBytes,
        atime: new Date(node.timestamp),
        mtime: new Date(node.timestamp),
        ctime: new Date(node.timestamp),
        blksize: 4096,
        blocks: Math.ceil(node.usedBytes / 4096),
      };
    },
    setattr(node: EmscriptenNode, attr: { mode?: number; timestamp?: number; size?: number }) {
      if (attr.mode !== undefined) node.mode = attr.mode;
      if (attr.timestamp !== undefined) node.timestamp = attr.timestamp;
      if (attr.size !== undefined) resizeChunks(node, attr.size);
    },
  };

  const fileStreamOps = {
    llseek(stream: EmscriptenStream, offset: number, whence: number): number {
      let position = offset;
      if (whence === 1) {
        position += stream.position;
      } else if (whence === 2 && fs.isFile(stream.node.mode)) {
        position += stream.node.usedBytes;
      }
      if (position < 0) {
        throw new fs.ErrnoError(28);
      }
      return position;
    },
    read(
      stream: EmscriptenStream,
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number
    ): number {
      const node = stream.node;
      if (position >= node.usedBytes || length <= 0) return 0;
      const totalToRead = Math.min(node.usedBytes - position, length);
      const chunks = node.chunks ?? [];

      let readBytes = 0;
      while (readBytes < totalToRead) {
        const absPos = position + readBytes;
        const chunkIdx = Math.floor(absPos / CHUNK_SIZE);
        const chunkOff = absPos - chunkIdx * CHUNK_SIZE;
        const toCopy = Math.min(totalToRead - readBytes, CHUNK_SIZE - chunkOff);
        const chunk = chunks[chunkIdx];

        if (chunk) {
          buffer.set(chunk.subarray(chunkOff, chunkOff + toCopy), offset + readBytes);
        } else {
          buffer.fill(0, offset + readBytes, offset + readBytes + toCopy);
        }
        readBytes += toCopy;
      }
      return totalToRead;
    },
    write(
      stream: EmscriptenStream,
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number
    ): number {
      if (length <= 0) return 0;
      const node = stream.node;
      if (!node.chunks) node.chunks = [];
      node.timestamp = Date.now();

      let written = 0;
      while (written < length) {
        const absPos = position + written;
        const chunkIdx = Math.floor(absPos / CHUNK_SIZE);
        const chunkOff = absPos - chunkIdx * CHUNK_SIZE;
        const toCopy = Math.min(length - written, CHUNK_SIZE - chunkOff);

        let chunk = node.chunks[chunkIdx];
        if (!chunk) {
          chunk = new Uint8Array(CHUNK_SIZE);
          node.chunks[chunkIdx] = chunk;
        }
        chunk.set(buffer.subarray(offset + written, offset + written + toCopy), chunkOff);
        written += toCopy;
      }

      if (position + length > node.usedBytes) {
        node.usedBytes = position + length;
      }
      return length;
    },
    allocate(stream: EmscriptenStream, offset: number, length: number): void {
      const end = offset + length;
      if (end > stream.node.usedBytes) {
        stream.node.usedBytes = end;
      }
    },
  };

  const createChunkNode = (
    parent: EmscriptenNode | null,
    name: string,
    mode: number,
    dev: number
  ): EmscriptenNode => {
    if (fs.isDir(mode)) {
      const dirNode = memfs.createNode(parent, name, mode, dev);
      dirNode.node_ops = {
        ...memfs.ops_table.dir.node,
        mknod(p: EmscriptenNode, n: string, m: number, d: number) {
          return createChunkNode(p, n, m, d);
        },
      };
      return dirNode;
    }

    const node = fs.createNode(parent, name, mode, dev);
    node.chunks = [];
    node.usedBytes = 0;
    node.timestamp = Date.now();
    node.node_ops = fileNodeOps;
    node.stream_ops = fileStreamOps;
    if (parent && parent.contents && !Array.isArray(parent.contents) && !(parent.contents instanceof Uint8Array)) {
      parent.contents[name] = node;
      parent.timestamp = node.timestamp;
    }
    return node;
  };

  fs.filesystems.CHUNKFS = {
    mount() {
      return createChunkNode(null, '/', 16384 | 511, 0);
    },
  };
  chunkFsRegistered = true;
}

async function load({
  coreURL: rawCoreURL,
  wasmURL: rawWasmURL,
  workerURL: rawWorkerURL,
}: {
  coreURL?: string;
  wasmURL?: string;
  workerURL?: string;
}): Promise<boolean> {
  const first = !ffmpeg;
  const coreURL = rawCoreURL || CORE_FALLBACK_URL;

  try {
    importScripts(coreURL);
  } catch {
    self.createFFmpegCore = (
      (await import(/* @vite-ignore */ coreURL)) as {
        default: typeof self.createFFmpegCore;
      }
    ).default;
    if (!self.createFFmpegCore) {
      throw new Error('Не удалось загрузить модуль ffmpeg-core.js');
    }
  }

  const wasmURL = rawWasmURL || coreURL.replace(/\.js$/g, '.wasm');
  const workerURL = rawWorkerURL || coreURL.replace(/\.js$/g, '.worker.js');

  ffmpeg = await self.createFFmpegCore!({
    mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL }))}`,
  });

  registerChunkFs(ffmpeg.FS);

  ffmpeg.setLogger((data) => self.postMessage({ type: FFMessageType.LOG, data }));
  ffmpeg.setProgress((data) => self.postMessage({ type: FFMessageType.PROGRESS, data }));
  return first;
}

function readAndDetachOutput(
  path: string,
  encoding: string | undefined,
  transferList: Transferable[]
): unknown {
  const inst = ffmpeg!;
  if (encoding && encoding !== 'binary') {
    return inst.FS.readFile(path, { encoding });
  }

  const { node } = inst.FS.lookupPath(path);

  // Zero-copy extraction from 16 MB CHUNKFS output blocks
  if (Array.isArray(node.chunks)) {
    const totalSize = node.usedBytes;
    const fullCount = Math.floor(totalSize / CHUNK_SIZE);
    const rem = totalSize - fullCount * CHUNK_SIZE;
    const parts: Uint8Array[] = [];
    const seenBuffers = new Set<ArrayBufferLike>();

    for (let i = 0; i < fullCount; i++) {
      const block = node.chunks[i] ?? new Uint8Array(CHUNK_SIZE);
      parts.push(block);
      if (!seenBuffers.has(block.buffer)) {
        seenBuffers.add(block.buffer);
        transferList.push(block.buffer as ArrayBuffer);
      }
    }

    if (rem > 0) {
      const lastBlock = node.chunks[fullCount];
      const view = lastBlock ? lastBlock.subarray(0, rem) : new Uint8Array(rem);
      parts.push(view);
      if (!seenBuffers.has(view.buffer)) {
        seenBuffers.add(view.buffer);
        transferList.push(view.buffer as ArrayBuffer);
      }
    }

    node.chunks = [];
    node.usedBytes = 0;
    try {
      inst.FS.unlink(path);
    } catch {
      // ignore if already unlinked
    }

    return { __chunkedBlobParts: true, parts, totalSize };
  }

  const buf = inst.FS.readFile(path, { encoding: 'binary' });
  if (buf instanceof Uint8Array) {
    transferList.push(buf.buffer as ArrayBuffer);
  }
  return buf;
}

self.onmessage = async ({
  data: { id, type, data: payload },
}: MessageEvent<{ id: number; type: string; data: Record<string, unknown> }>) => {
  const trans: Transferable[] = [];
  let result: unknown;

  try {
    if (type !== FFMessageType.LOAD && !ffmpeg) {
      throw new Error('FFmpeg worker ещё не инициализирован');
    }

    switch (type) {
      case FFMessageType.LOAD:
        result = await load(payload as { coreURL?: string; wasmURL?: string; workerURL?: string });
        break;
      case FFMessageType.EXEC: {
        const { args, timeout = -1 } = payload as { args: string[]; timeout?: number };
        ffmpeg!.setTimeout(timeout);
        ffmpeg!.exec(...args);
        result = ffmpeg!.ret;
        ffmpeg!.reset();
        break;
      }
      case FFMessageType.FFPROBE: {
        const { args, timeout = -1 } = payload as { args: string[]; timeout?: number };
        ffmpeg!.setTimeout(timeout);
        ffmpeg!.ffprobe(...args);
        result = ffmpeg!.ret;
        ffmpeg!.reset();
        break;
      }
      case FFMessageType.WRITE_FILE: {
        const { path, data } = payload as { path: string; data: Uint8Array | string };
        ffmpeg!.FS.writeFile(path, data);
        result = true;
        break;
      }
      case FFMessageType.READ_FILE: {
        const { path, encoding } = payload as { path: string; encoding?: string };
        result = readAndDetachOutput(path, encoding, trans);
        break;
      }
      case FFMessageType.DELETE_FILE: {
        const { path } = payload as { path: string };
        ffmpeg!.FS.unlink(path);
        result = true;
        break;
      }
      case FFMessageType.RENAME: {
        const { oldPath, newPath } = payload as { oldPath: string; newPath: string };
        ffmpeg!.FS.rename(oldPath, newPath);
        result = true;
        break;
      }
      case FFMessageType.CREATE_DIR: {
        const { path } = payload as { path: string };
        ffmpeg!.FS.mkdir(path);
        result = true;
        break;
      }
      case FFMessageType.LIST_DIR: {
        const { path } = payload as { path: string };
        const names = ffmpeg!.FS.readdir(path);
        result = names.map((name) => {
          const st = ffmpeg!.FS.stat(`${path}/${name}`);
          return { name, isDir: ffmpeg!.FS.isDir(st.mode) };
        });
        break;
      }
      case FFMessageType.DELETE_DIR: {
        const { path } = payload as { path: string };
        ffmpeg!.FS.rmdir(path);
        result = true;
        break;
      }
      case FFMessageType.MOUNT: {
        const { fsType, options, mountPoint } = payload as {
          fsType: string;
          options: unknown;
          mountPoint: string;
        };
        const fsImpl = ffmpeg!.FS.filesystems[fsType];
        if (!fsImpl) {
          result = false;
        } else {
          ffmpeg!.FS.mount(fsImpl, options, mountPoint);
          result = true;
        }
        break;
      }
      case FFMessageType.UNMOUNT: {
        const { mountPoint } = payload as { mountPoint: string };
        ffmpeg!.FS.unmount(mountPoint);
        result = true;
        break;
      }
      default:
        throw new Error(`Неизвестный тип команды worker: ${type}`);
    }
  } catch (err) {
    self.postMessage({
      id,
      type: FFMessageType.ERROR,
      data: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  self.postMessage({ id, type, data: result }, trans);
};
