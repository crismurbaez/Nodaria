import { Injectable } from '@angular/core';

export interface StoredPdfRecord {
  fileKey: string;
  fileName: string;
  size: number;
  updatedAt: number;
  blob: Blob;
}

const DB_NAME = 'nodaria_pdf_storage';
const DB_VERSION = 1;
const STORE_NAME = 'pdf_files';

@Injectable({ providedIn: 'root' })
export class PdfStorageService {
  private dbPromise: Promise<IDBDatabase> | null = null;

  buildFileKey(file: File): string {
    const cleanName = file.name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .slice(0, 120);
    return `local://${cleanName}-${file.size}`;
  }

  async saveFile(fileKey: string, file: File): Promise<void> {
    const db = await this.openDb();
    const record: StoredPdfRecord = {
      fileKey,
      fileName: file.name,
      size: file.size,
      updatedAt: Date.now(),
      blob: file,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('No se pudo guardar el PDF en IndexedDB.'));
    });
  }

  async getFile(fileKey: string): Promise<StoredPdfRecord | null> {
    const db = await this.openDb();
    return new Promise<StoredPdfRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(fileKey);
      req.onsuccess = () => resolve((req.result as StoredPdfRecord | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('No se pudo leer el PDF desde IndexedDB.'));
    });
  }

  async deleteFile(fileKey: string): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(fileKey);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('No se pudo eliminar el PDF de IndexedDB.'));
    });
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'fileKey' });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('IndexedDB no disponible en este navegador.'));
    });

    return this.dbPromise;
  }
}
