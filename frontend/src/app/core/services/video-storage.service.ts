import { Injectable } from '@angular/core';
import {
  NodariaFileSystemFileHandle,
  PermissionStateLike,
} from './pdf-storage.service';

export interface StoredVideoRecord {
  fileKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  updatedAt: number;
  kind: 'blob' | 'handle';
  blob?: Blob;
  handle?: NodariaFileSystemFileHandle;
}

export type ResolvedLocalVideo =
  | {
      status: 'ready';
      file: Blob;
      fileName: string;
      mimeType: string;
      handle?: NodariaFileSystemFileHandle;
    }
  | {
      status: 'needs_permission';
      fileName: string;
      handle: NodariaFileSystemFileHandle;
    }
  | {
      status: 'missing';
    };

const VIDEO_DB_NAME = 'nodaria_video_storage_v1';
const VIDEO_DB_VERSION = 1;
const VIDEO_STORE = 'video_files';

@Injectable({ providedIn: 'root' })
export class VideoStorageService {
  private dbPromise: Promise<IDBDatabase> | null = null;

  supportsFileSystemAccess(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker ===
        'function'
    );
  }

  buildVideoKey(file: File): string {
    const clean = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    return `video://${clean}_${file.size}_${file.lastModified}`;
  }

  async pickVideoWithFileSystemAccess(): Promise<{
    file: File;
    handle: NodariaFileSystemFileHandle;
  } | null> {
    if (!this.supportsFileSystemAccess()) return null;

    const picker = (
      window as unknown as {
        showOpenFilePicker: (options?: {
          multiple?: boolean;
          types?: Array<{ description?: string; accept: Record<string, string[]> }>;
        }) => Promise<NodariaFileSystemFileHandle[]>;
      }
    ).showOpenFilePicker;

    try {
      const [handle] = await picker({
        multiple: false,
        types: [
          {
            description: 'Videos locales (MP4, WebM, OGG, MOV)',
            accept: {
              'video/*': ['.mp4', '.webm', '.ogg', '.ogv', '.mov', '.m4v'],
            },
          },
        ],
      });
      if (!handle) return null;
      const file = await handle.getFile();
      return { file, handle };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      throw err;
    }
  }

  async saveVideoHandle(
    fileKey: string,
    handle: NodariaFileSystemFileHandle,
    file: File,
  ): Promise<void> {
    const db = await this.openDb();
    const record: StoredVideoRecord = {
      fileKey,
      fileName: file.name,
      mimeType: file.type || 'video/mp4',
      size: file.size,
      updatedAt: Date.now(),
      kind: 'handle',
      handle,
    };
    await this.putRecord(db, record);
  }

  async saveVideoBlob(fileKey: string, file: File): Promise<void> {
    const db = await this.openDb();
    const record: StoredVideoRecord = {
      fileKey,
      fileName: file.name,
      mimeType: file.type || 'video/mp4',
      size: file.size,
      updatedAt: Date.now(),
      kind: 'blob',
      blob: file,
    };
    await this.putRecord(db, record);
  }

  async resolveLocalVideo(fileKey: string): Promise<ResolvedLocalVideo> {
    try {
      const db = await this.openDb();
      const record = await this.getRecord(db, fileKey);
      if (!record) return { status: 'missing' };

      if (record.kind === 'handle' && record.handle) {
        let perm: PermissionStateLike = 'granted';
        if (record.handle.queryPermission) {
          perm = await record.handle.queryPermission({ mode: 'read' });
        }
        if (perm === 'granted') {
          const file = await record.handle.getFile();
          return {
            status: 'ready',
            file,
            fileName: file.name,
            mimeType: file.type || record.mimeType || 'video/mp4',
            handle: record.handle,
          };
        }
        return {
          status: 'needs_permission',
          fileName: record.fileName,
          handle: record.handle,
        };
      }

      if (record.blob) {
        return {
          status: 'ready',
          file: record.blob,
          fileName: record.fileName,
          mimeType: record.mimeType || 'video/mp4',
        };
      }
      return { status: 'missing' };
    } catch {
      return { status: 'missing' };
    }
  }

  async requestHandlePermissionAndRead(
    handle: NodariaFileSystemFileHandle,
  ): Promise<File | null> {
    if (handle.requestPermission) {
      const perm = await handle.requestPermission({ mode: 'read' });
      if (perm !== 'granted') return null;
    }
    return handle.getFile();
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(VIDEO_DB_NAME, VIDEO_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VIDEO_STORE)) {
          db.createObjectStore(VIDEO_STORE, { keyPath: 'fileKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('No se pudo abrir almacenamiento local de video.'));
    });
    return this.dbPromise;
  }

  private putRecord(db: IDBDatabase, record: StoredVideoRecord): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VIDEO_STORE, 'readwrite');
      tx.objectStore(VIDEO_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudo guardar referencia de video.'));
    });
  }

  private getRecord(db: IDBDatabase, fileKey: string): Promise<StoredVideoRecord | undefined> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(VIDEO_STORE, 'readonly');
      const req = tx.objectStore(VIDEO_STORE).get(fileKey);
      req.onsuccess = () => resolve(req.result as StoredVideoRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error('No se pudo leer referencia de video.'));
    });
  }
}
