import { Directory, File, Paths } from 'expo-file-system';

export interface AudioFileAdapter {
  writeTempAudio(id: string, format: 'mp3' | 'wav' | 'opus', bytes: Uint8Array): Promise<string>;
  deleteFile(uri: string): void;
  clearDirectory(): void;
}

class ExpoAudioFileAdapter implements AudioFileAdapter {
  private readonly dir = new Directory(Paths.cache, 'luna-voice');

  async writeTempAudio(
    id: string,
    format: 'mp3' | 'wav' | 'opus',
    bytes: Uint8Array,
  ): Promise<string> {
    if (!this.dir.exists) {
      this.dir.create({ intermediates: true, idempotent: true });
    }
    const target = new File(this.dir, `${id}.${format}`);
    target.create({ intermediates: true, overwrite: true });
    target.write(bytes);
    return target.uri;
  }

  deleteFile(uri: string): void {
    try {
      const target = new File(uri);
      if (target.exists) {
        target.delete();
      }
    } catch {
      // Ignore cleanup errors for already-removed temp files.
    }
  }

  clearDirectory(): void {
    try {
      if (this.dir.exists) {
        this.dir.delete();
      }
    } catch {
      // Ignore directory cleanup failure.
    }
  }
}

interface CacheRecord {
  key: string;
  uri: string;
  createdAt: number;
}

export class VoiceAudioCache {
  private readonly entries = new Map<string, CacheRecord>();

  constructor(
    private readonly adapter: AudioFileAdapter = new ExpoAudioFileAdapter(),
    private readonly maxItems = 12,
    private readonly ttlMs = 10 * 60 * 1000,
  ) {}

  async put(
    key: string,
    format: 'mp3' | 'wav' | 'opus',
    bytes: Uint8Array,
  ): Promise<string> {
    this.evictExpired();

    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.adapter.deleteFile(existing.uri);
    }

    const safeId = `tts_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const uri = await this.adapter.writeTempAudio(safeId, format, bytes);
    this.entries.set(key, { key, uri, createdAt: Date.now() });

    while (this.entries.size > this.maxItems) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.adapter.deleteFile(oldest.uri);
      }
    }

    return uri;
  }

  get(key: string): string | null {
    this.evictExpired();
    const record = this.entries.get(key);
    if (!record) return null;
    // Refresh LRU order.
    this.entries.delete(key);
    this.entries.set(key, record);
    return record.uri;
  }

  remove(key: string): void {
    const record = this.entries.get(key);
    if (!record) return;
    this.entries.delete(key);
    this.adapter.deleteFile(record.uri);
  }

  clearAll(): void {
    for (const record of this.entries.values()) {
      this.adapter.deleteFile(record.uri);
    }
    this.entries.clear();
    this.adapter.clearDirectory();
  }

  size(): number {
    return this.entries.size;
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [key, record] of this.entries.entries()) {
      if (now - record.createdAt > this.ttlMs) {
        this.entries.delete(key);
        this.adapter.deleteFile(record.uri);
      }
    }
  }
}
