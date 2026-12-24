import type { StreamProbeInfo } from '../types/converter.ts';

const STREAM_VIDEO_CODECS: Record<number, string> = {
  0x01: 'MPEG-1',
  0x02: 'MPEG-2',
  0x1b: 'H264',
  0x24: 'HEVC',
};

const STREAM_AUDIO_CODECS: Record<number, string> = {
  0x03: 'MP2',
  0x04: 'MP3',
  0x0f: 'AAC',
  0x11: 'AAC-LATM',
  0x80: 'LPCM',
  0x81: 'AC3',
  0x82: 'DTS',
  0x87: 'EAC3',
};

/**
 * Inspects the first 192 KB of a local .MTS / .M2TS / .TS file directly in the browser
 * to identify BDAV 192-byte or 188-byte MPEG-TS framing and PMT elementary stream codecs.
 */
export async function inspectMtsHeaderClient(file: File): Promise<StreamProbeInfo> {
  const sliceSize = Math.min(file.size, 192 * 1024);
  const buffer = await file.slice(0, sliceSize).arrayBuffer();
  const bytes = new Uint8Array(buffer);

  let packetSize: 188 | 192 | null = null;
  let syncOffset = 0;

  // Detect 192-byte BDAV/AVCHD (.mts/.m2ts) or 188-byte standard (.ts) sync pattern (0x47)
  for (const candidateSize of [192, 188] as const) {
    for (let start = 0; start < Math.min(bytes.length, candidateSize * 2); start++) {
      if (
        bytes[start] === 0x47 &&
        start + candidateSize < bytes.length &&
        bytes[start + candidateSize] === 0x47 &&
        start + candidateSize * 2 < bytes.length &&
        bytes[start + candidateSize * 2] === 0x47
      ) {
        packetSize = candidateSize;
        syncOffset = start;
        break;
      }
    }
    if (packetSize) break;
  }

  let videoCodec: string | null = null;
  let audioCodec: string | null = null;
  let hasSubtitleMetadata = false;
  let pmtPid: number | null = null;

  if (packetSize) {
    for (let pos = syncOffset; pos + 188 <= bytes.length; pos += packetSize) {
      if (bytes[pos] !== 0x47) continue;

      const payloadUnitStart = (bytes[pos + 1] & 0x40) !== 0;
      const pid = ((bytes[pos + 1] & 0x1f) << 8) | bytes[pos + 2];
      const adaptationCtrl = (bytes[pos + 3] >> 4) & 0x03;
      if ((adaptationCtrl & 0x01) === 0) continue; // no payload

      let payloadOffset = pos + 4;
      if (adaptationCtrl === 0x03) {
        const adaptLen = bytes[payloadOffset];
        payloadOffset += 1 + adaptLen;
      }
      if (payloadOffset >= pos + 188) continue;

      if (payloadUnitStart) {
        const pointerField = bytes[payloadOffset];
        payloadOffset += 1 + pointerField;
      }
      if (payloadOffset + 8 >= pos + 188) continue;

      // PAT (PID 0x0000) -> locate PMT PID
      if (pid === 0x0000 && pmtPid === null && bytes[payloadOffset] === 0x00) {
        const sectionLen = ((bytes[payloadOffset + 1] & 0x0f) << 8) | bytes[payloadOffset + 2];
        const tableEnd = Math.min(pos + 188, payloadOffset + 3 + sectionLen - 4);
        for (let p = payloadOffset + 8; p + 4 <= tableEnd; p += 4) {
          const programNum = (bytes[p] << 8) | bytes[p + 1];
          const progPid = ((bytes[p + 2] & 0x1f) << 8) | bytes[p + 3];
          if (programNum !== 0) {
            pmtPid = progPid;
            break;
          }
        }
      }

      // PMT -> read elementary stream types
      if (pmtPid !== null && pid === pmtPid && bytes[payloadOffset] === 0x02) {
        const sectionLen = ((bytes[payloadOffset + 1] & 0x0f) << 8) | bytes[payloadOffset + 2];
        const progInfoLen = ((bytes[payloadOffset + 10] & 0x0f) << 8) | bytes[payloadOffset + 11];
        const tableEnd = Math.min(pos + 188, payloadOffset + 3 + sectionLen - 4);

        let esPos = payloadOffset + 12 + progInfoLen;
        while (esPos + 5 <= tableEnd) {
          const streamType = bytes[esPos];
          const esInfoLen = ((bytes[esPos + 3] & 0x0f) << 8) | bytes[esPos + 4];

          if (!videoCodec && STREAM_VIDEO_CODECS[streamType]) {
            videoCodec = STREAM_VIDEO_CODECS[streamType];
          } else if (!audioCodec && STREAM_AUDIO_CODECS[streamType]) {
            audioCodec = STREAM_AUDIO_CODECS[streamType];
          } else if (streamType === 0x90) {
            hasSubtitleMetadata = true;
          }

          esPos += 5 + esInfoLen;
        }
        if (videoCodec) break;
      }
    }
  }

  return {
    container:
      packetSize === 192
        ? 'BDAV / AVCHD (192B)'
        : packetSize === 188
          ? 'MPEG-TS (188B)'
          : 'MPEG-TS',
    durationSec: 0,
    sizeBytes: file.size,
    bitrateKbps: null,
    videoCodec,
    videoProfile: null,
    width: null,
    height: null,
    fps: null,
    fieldOrder: null,
    isInterlaced: false,
    audioCodec,
    audioChannels: null,
    audioSampleRate: null,
    hasSubtitleMetadata,
  };
}
