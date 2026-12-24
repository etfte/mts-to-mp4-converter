export type EngineType = 'native' | 'wasm';

export type ConversionMode = 'remux' | 'transcode';

export type DeinterlaceMode = 'auto' | 'yadif-frame' | 'yadif-bob' | 'off';

export type QualityPreset = 'high' | 'balanced' | 'compact';

export type ResolutionPreset = 'original' | '1080p' | '720p' | '480p';

export type AudioPreset = 'aac-192' | 'aac-320' | 'copy' | 'mute';

export interface ConversionSettings {
  mode: ConversionMode;
  deinterlace: DeinterlaceMode;
  quality: QualityPreset;
  resolution: ResolutionPreset;
  audio: AudioPreset;
  fastStart: boolean;
  trimStart: string;
  trimEnd: string;
}

export interface StreamProbeInfo {
  container: string;
  durationSec: number;
  sizeBytes: number;
  bitrateKbps: number | null;
  videoCodec: string | null;
  videoProfile: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  fieldOrder: string | null;
  isInterlaced: boolean;
  audioCodec: string | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  hasSubtitleMetadata: boolean;
}

export type QueueItemStatus =
  | 'queued'
  | 'probing'
  | 'converting'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface QueueItem {
  id: string;
  file: File;
  outputName: string;
  status: QueueItemStatus;
  progress: number;
  speedLabel: string | null;
  etaSec: number | null;
  probe: StreamProbeInfo | null;
  outputUrl: string | null;
  outputBlob: Blob | null;
  outputSizeBytes: number | null;
  elapsedMs: number | null;
  engineUsed: EngineType | null;
  commandPreview: string;
  errorMessage: string | null;
}

export interface ServerHealthResponse {
  available: boolean;
  ffmpegVersion: string | null;
}
