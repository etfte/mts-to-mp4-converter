import { zipSync } from 'fflate';
import type { QueueItem } from '../types/converter.ts';

export async function downloadCompletedAsZip(items: QueueItem[]): Promise<void> {
  const completed = items.filter((item) => item.status === 'completed' && item.outputUrl);
  if (completed.length === 0) return;

  const archiveEntries: Record<string, Uint8Array> = {};
  const usedNames = new Set<string>();

  for (const item of completed) {
    let buffer: ArrayBuffer;
    if (item.outputBlob) {
      buffer = await item.outputBlob.arrayBuffer();
    } else if (item.outputUrl) {
      const res = await fetch(item.outputUrl);
      buffer = await res.arrayBuffer();
    } else {
      continue;
    }

    let candidateName = item.outputName;
    let suffix = 1;
    while (usedNames.has(candidateName.toLowerCase())) {
      const base = item.outputName.replace(/\.mp4$/i, '');
      candidateName = `${base}_${suffix}.mp4`;
      suffix++;
    }
    usedNames.add(candidateName.toLowerCase());

    // Store MP4 uncompressed (level 0) for instant archiving since H.264 is already compressed
    archiveEntries[candidateName] = new Uint8Array(buffer);
  }

  const zipped = zipSync(archiveEntries, { level: 0 });
  const zipBlob = new Blob([new Uint8Array(zipped)], { type: 'application/zip' });
  const url = URL.createObjectURL(zipBlob);

  const link = document.createElement('a');
  link.href = url;
  link.download = `avchd_mp4_export_${completed.length}_files.zip`;
  document.body.appendChild(link);
  link.click();
  link.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function triggerSingleDownload(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url.startsWith('/api/') ? `${url}?download=1` : url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
