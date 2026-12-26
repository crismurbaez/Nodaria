import { Injectable } from '@angular/core';

export type PermissionStateLike = 'granted' | 'denied' | 'prompt';

export interface NodariaFileSystemWritable {
  write(data: Blob | ArrayBuffer | Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface NodariaFileSystemFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<NodariaFileSystemWritable>;
  queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionStateLike>;
  requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionStateLike>;
}

export interface StoredPdfRecord {
  storageKey: string;
  fileKey: string;
  pdfFingerprint?: string;
  fileName: string;
  size: number;
  updatedAt: number;
  kind: 'blob' | 'handle';
  blob?: Blob;
  handle?: NodariaFileSystemFileHandle;
}

export type ResolvedLocalPdf =
  | {
      status: 'ready';
      blob: Blob;
      fileName: string;
      canWriteDirect: boolean;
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

interface OpenFilePickerOptions {
  multiple?: boolean;
  types?: Array<{
    description?: string;
    accept: Record<string, string[]>;
  }>;
}

const DB_NAME = 'nodaria_pdf_storage';
const DB_VERSION = 2;
const STORE_NAME = 'pdf_files';

@Injectable({ providedIn: 'root' })
export class PdfStorageService {
  private dbPromise: Promise<IDBDatabase> | null = null;

  supportsFileSystemAccess(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker ===
        'function'
    );
  }

  supportsSaveFilePicker(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker ===
        'function'
    );
  }

  async pickSavePdfHandle(
    suggestedName: string,
  ): Promise<NodariaFileSystemFileHandle | null> {
    if (!this.supportsSaveFilePicker()) {
      return null;
    }

    const savePicker = (
      window as unknown as {
        showSaveFilePicker: (options?: {
          suggestedName?: string;
          types?: Array<{
            description?: string;
            accept: Record<string, string[]>;
          }>;
        }) => Promise<NodariaFileSystemFileHandle>;
      }
    ).showSaveFilePicker;

    try {
      const handle = await savePicker({
        suggestedName,
        types: [
          {
            description: 'Documento PDF',
            accept: { 'application/pdf': ['.pdf'] },
          },
        ],
      });
      return handle ?? null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      throw err;
    }
  }

  buildFileKey(file: File, pdfFingerprint?: string): string {
    if (pdfFingerprint) {
      return `pdf://${pdfFingerprint}`;
    }
    const cleanName = file.name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .slice(0, 120);
    return `local://${cleanName}`;
  }

  async pickPdfWithFileSystemAccess(): Promise<{
    file: File;
    handle: NodariaFileSystemFileHandle;
  } | null> {
    if (!this.supportsFileSystemAccess()) {
      return null;
    }

    const picker = (
      window as unknown as {
        showOpenFilePicker: (
          options?: OpenFilePickerOptions,
        ) => Promise<NodariaFileSystemFileHandle[]>;
      }
    ).showOpenFilePicker;

    try {
      const [handle] = await picker({
        multiple: false,
        types: [
          {
            description: 'Documentos PDF',
            accept: { 'application/pdf': ['.pdf'] },
          },
        ],
      });
      if (!handle) {
        return null;
      }
      const file = await handle.getFile();
      return { file, handle };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      throw err;
    }
  }

  async saveFileHandle(
    fileKey: string,
    handle: NodariaFileSystemFileHandle,
    file: File,
    pdfFingerprint?: string,
  ): Promise<void> {
    const now = Date.now();
    const keysToSave = this.uniqueKeys(fileKey, pdfFingerprint);

    for (const storageKey of keysToSave) {
      await this.putRecord({
        storageKey,
        fileKey,
        pdfFingerprint,
        fileName: file.name,
        size: file.size,
        updatedAt: now,
        kind: 'handle',
        handle,
      });
    }
  }

  async saveFile(
    fileKey: string,
    file: File,
    pdfFingerprint?: string,
  ): Promise<void> {
    const now = Date.now();
    const keysToSave = this.uniqueKeys(fileKey, pdfFingerprint);

    for (const storageKey of keysToSave) {
      await this.putRecord({
        storageKey,
        fileKey,
        pdfFingerprint,
        fileName: file.name,
        size: file.size,
        updatedAt: now,
        kind: 'blob',
        blob: file,
      });
    }
  }

  async resolveLocalPdf(params: {
    fileKey: string;
    pdfFingerprint?: string;
  }): Promise<ResolvedLocalPdf> {
    const record = await this.findRecord(params.pdfFingerprint, params.fileKey);
    if (!record) {
      return { status: 'missing' };
    }

    if (record.kind === 'handle' && record.handle) {
      const permission = record.handle.queryPermission
        ? await record.handle.queryPermission({ mode: 'read' })
        : 'granted';

      if (permission === 'granted') {
        try {
          const liveFile = await record.handle.getFile();
          return {
            status: 'ready',
            blob: liveFile,
            fileName: liveFile.name,
            canWriteDirect: true,
            handle: record.handle,
          };
        } catch {
          return { status: 'missing' };
        }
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
        blob: record.blob,
        fileName: record.fileName,
        canWriteDirect: false,
      };
    }

    return { status: 'missing' };
  }

  async authorizeAndReadHandle(
    handle: NodariaFileSystemFileHandle,
    mode: 'read' | 'readwrite' = 'readwrite',
  ): Promise<File | null> {
    if (handle.requestPermission) {
      const state = await handle.requestPermission({ mode });
      if (state !== 'granted') {
        return null;
      }
    }
    return handle.getFile();
  }

  async ensureWritePermission(handle: NodariaFileSystemFileHandle): Promise<boolean> {
    if (!handle.queryPermission || !handle.requestPermission) {
      return true;
    }
    let state = await handle.queryPermission({ mode: 'readwrite' });
    if (state !== 'granted') {
      state = await handle.requestPermission({ mode: 'readwrite' });
    }
    return state === 'granted';
  }

  async writeBlobToHandle(
    handle: NodariaFileSystemFileHandle,
    blob: Blob,
  ): Promise<void> {
    const allowed = await this.ensureWritePermission(handle);
    if (!allowed) {
      const err = new Error('Permiso de escritura denegado.');
      err.name = 'PermissionDeniedError';
      throw err;
    }

    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
  }

  private uniqueKeys(fileKey: string, pdfFingerprint?: string): string[] {
    const keys = new Set<string>();
    if (pdfFingerprint) {
      keys.add(`fp::${pdfFingerprint}`);
    }
    if (fileKey) {
      keys.add(fileKey);
    }
    return Array.from(keys);
  }

  private async findRecord(
    pdfFingerprint: string | undefined,
    fileKey: string,
  ): Promise<StoredPdfRecord | null> {
    if (pdfFingerprint) {
      const byFp = await this.getRecord(`fp::${pdfFingerprint}`);
      if (byFp) {
        return byFp;
      }
    }
    return this.getRecord(fileKey);
  }

  private async putRecord(record: StoredPdfRecord): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () =>
        reject(req.error ?? new Error('No se pudo guardar el archivo en el navegador.'));
    });
  }

  private async getRecord(storageKey: string): Promise<StoredPdfRecord | null> {
    const db = await this.openDb();
    return new Promise<StoredPdfRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(storageKey);
      req.onsuccess = () => {
        const raw = req.result as (StoredPdfRecord & { fileKey?: string }) | undefined;
        if (!raw) {
          resolve(null);
          return;
        }
        // Backwards compatibility with v1 records that lacked `kind`
        if (!raw.kind) {
          resolve({
            ...raw,
            storageKey: raw.storageKey ?? raw.fileKey ?? storageKey,
            kind: 'blob',
          });
          return;
        }
        resolve(raw);
      };
      req.onerror = () =>
        reject(req.error ?? new Error('No se pudo leer el archivo desde el navegador.'));
    });
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = request.result;
        if (event.oldVersion < 2 && db.objectStoreNames.contains(STORE_NAME)) {
          db.deleteObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'storageKey' });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(
          request.error ??
            new Error('El almacenamiento local del navegador no está disponible.'),
        );
    });

    return this.dbPromise;
  }
}
