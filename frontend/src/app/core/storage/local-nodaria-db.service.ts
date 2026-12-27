import { Injectable } from '@angular/core';
import { LessonGraph } from '../models/graph.model';
import { Lesson, LessonSummary } from '../models/lesson.model';
import { UserPreference } from '../models/user-preference.model';
import { NodariaBackupBundle } from './nodaria-storage.repository';

const LOCAL_DB_NAME = 'nodaria_local_db_v1';
const LOCAL_DB_VERSION = 1;

const STORE_LESSONS = 'lessons';
const STORE_GRAPHS = 'graphs';
const STORE_PREFS = 'preferences';
const STORE_OUTBOX = 'outbox';

export type OutboxOperationKind =
  | 'update_lesson'
  | 'update_block'
  | 'reorder_blocks'
  | 'update_annotation'
  | 'update_node'
  | 'update_edge'
  | 'update_mascot';

export interface OutboxEntry {
  /** Coalesce key: repeated edits to the same item merge into ONE pending sync entry! */
  coalesceKey: string;
  kind: OutboxOperationKind;
  targetId: string;
  lessonId: string | null;
  payload: Record<string, unknown>;
  updatedAt: number;
}

interface StoredLessonRecord {
  id: string;
  lesson: Lesson;
  updatedAt: number;
}

interface StoredGraphRecord {
  lessonId: string;
  graph: LessonGraph;
  updatedAt: number;
}

interface StoredPrefRecord {
  key: string;
  preference: UserPreference;
  updatedAt: number;
}

@Injectable({ providedIn: 'root' })
export class LocalNodariaDbService {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('Almacenamiento local no disponible en este entorno.'));
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_LESSONS)) {
          db.createObjectStore(STORE_LESSONS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_GRAPHS)) {
          db.createObjectStore(STORE_GRAPHS, { keyPath: 'lessonId' });
        }
        if (!db.objectStoreNames.contains(STORE_PREFS)) {
          db.createObjectStore(STORE_PREFS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'coalesceKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('No se pudo abrir la base local.'));
    });

    return this.dbPromise;
  }

  // --- Lessons ---
  async getAllLessons(): Promise<Lesson[]> {
    try {
      const db = await this.openDb();
      const records = await this.readAll<StoredLessonRecord>(db, STORE_LESSONS);
      return records
        .map((r) => r.lesson)
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    } catch {
      return [];
    }
  }

  async listLessonSummaries(): Promise<LessonSummary[]> {
    const lessons = await this.getAllLessons();
    return lessons.map((l) => ({
      id: l.id,
      title: l.title,
      slug: l.slug,
      bookTitle: l.bookTitle ?? null,
      chapterOrder: l.chapterOrder ?? null,
      description: l.description ?? null,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt,
    }));
  }

  async getLessonByIdOrSlug(idOrSlug: string): Promise<Lesson | null> {
    try {
      const db = await this.openDb();
      const direct = await this.readOne<StoredLessonRecord>(db, STORE_LESSONS, idOrSlug);
      if (direct) return direct.lesson;
      const all = await this.readAll<StoredLessonRecord>(db, STORE_LESSONS);
      const bySlug = all.find((r) => r.lesson.slug === idOrSlug);
      return bySlug ? bySlug.lesson : null;
    } catch {
      return null;
    }
  }

  async putLesson(lesson: Lesson): Promise<void> {
    try {
      const db = await this.openDb();
      const record: StoredLessonRecord = {
        id: lesson.id,
        lesson,
        updatedAt: Date.now(),
      };
      await this.writeOne(db, STORE_LESSONS, record);
    } catch {
      // Ignore IndexedDB unavailability
    }
  }

  async syncLessonSummariesCache(summaries: LessonSummary[]): Promise<void> {
    try {
      const existing = await this.getAllLessons();
      const existingMap = new Map(existing.map((l) => [l.id, l]));
      for (const s of summaries) {
        const cur = existingMap.get(s.id);
        const merged: Lesson = cur
          ? {
              ...cur,
              title: s.title,
              slug: s.slug,
              bookTitle: s.bookTitle ?? null,
              chapterOrder: s.chapterOrder ?? null,
              description: s.description ?? null,
              updatedAt: s.updatedAt,
            }
          : {
              id: s.id,
              title: s.title,
              slug: s.slug,
              bookTitle: s.bookTitle ?? null,
              chapterOrder: s.chapterOrder ?? null,
              description: s.description ?? null,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt,
              blocks: [],
            };
        await this.putLesson(merged);
      }
    } catch {
      // Ignore cache sync failure
    }
  }

  async deleteLesson(lessonId: string): Promise<void> {
    try {
      const db = await this.openDb();
      await this.removeOne(db, STORE_LESSONS, lessonId);
      await this.removeOne(db, STORE_GRAPHS, lessonId);
    } catch {
      // Ignore
    }
  }

  // --- Graphs ---
  async getGraph(lessonId: string): Promise<LessonGraph | null> {
    try {
      const db = await this.openDb();
      const record = await this.readOne<StoredGraphRecord>(db, STORE_GRAPHS, lessonId);
      return record ? record.graph : null;
    } catch {
      return null;
    }
  }

  async putGraph(lessonId: string, graph: LessonGraph): Promise<void> {
    try {
      const db = await this.openDb();
      const record: StoredGraphRecord = {
        lessonId,
        graph,
        updatedAt: Date.now(),
      };
      await this.writeOne(db, STORE_GRAPHS, record);
    } catch {
      // Ignore
    }
  }

  // --- Preferences ---
  async getPreferences(): Promise<UserPreference | null> {
    try {
      const db = await this.openDb();
      const record = await this.readOne<StoredPrefRecord>(db, STORE_PREFS, 'user');
      return record ? record.preference : null;
    } catch {
      return null;
    }
  }

  async putPreferences(preference: UserPreference): Promise<void> {
    try {
      const db = await this.openDb();
      const record: StoredPrefRecord = {
        key: 'user',
        preference,
        updatedAt: Date.now(),
      };
      await this.writeOne(db, STORE_PREFS, record);
    } catch {
      // Ignore
    }
  }

  // --- Coalesced Outbox Queue ---
  async enqueueOutbox(entry: OutboxEntry): Promise<void> {
    try {
      const db = await this.openDb();
      const existing = await this.readOne<OutboxEntry>(db, STORE_OUTBOX, entry.coalesceKey);
      const merged: OutboxEntry = existing
        ? {
            ...existing,
            payload: { ...existing.payload, ...entry.payload },
            updatedAt: entry.updatedAt,
          }
        : entry;
      await this.writeOne(db, STORE_OUTBOX, merged);
    } catch {
      // Ignore
    }
  }

  async getAllOutbox(): Promise<OutboxEntry[]> {
    try {
      const db = await this.openDb();
      const items = await this.readAll<OutboxEntry>(db, STORE_OUTBOX);
      return items.sort((a, b) => a.updatedAt - b.updatedAt);
    } catch {
      return [];
    }
  }

  async removeOutbox(coalesceKey: string): Promise<void> {
    try {
      const db = await this.openDb();
      await this.removeOne(db, STORE_OUTBOX, coalesceKey);
    } catch {
      // Ignore
    }
  }

  async clearOutboxForLesson(lessonId: string): Promise<void> {
    const items = await this.getAllOutbox();
    for (const item of items) {
      if (item.lessonId === lessonId) {
        await this.removeOutbox(item.coalesceKey);
      }
    }
  }

  // --- Portable Backup Export / Import (.nodaria.json) ---
  async exportFullBackup(): Promise<NodariaBackupBundle> {
    const lessons = await this.getAllLessons();
    const graphs: Record<string, LessonGraph> = {};
    for (const lesson of lessons) {
      const g = await this.getGraph(lesson.id);
      if (g) {
        graphs[lesson.id] = g;
      }
    }
    const preferences = await this.getPreferences();
    return {
      format: 'nodaria-backup-v1',
      exportedAt: new Date().toISOString(),
      preferences,
      lessons,
      graphs,
    };
  }

  async importFullBackup(bundle: NodariaBackupBundle): Promise<number> {
    if (!bundle || bundle.format !== 'nodaria-backup-v1' || !Array.isArray(bundle.lessons)) {
      throw new Error('El archivo seleccionado no es un respaldo válido de Nodaria.');
    }
    if (bundle.preferences) {
      await this.putPreferences(bundle.preferences);
    }
    for (const lesson of bundle.lessons) {
      if (lesson && typeof lesson.id === 'string') {
        await this.putLesson(lesson);
        const g = bundle.graphs?.[lesson.id];
        if (g) {
          await this.putGraph(lesson.id, g);
        }
      }
    }
    return bundle.lessons.length;
  }

  // --- Low-level IDB helpers ---
  private readOne<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | null> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  private readAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  }

  private writeOne<T>(db: IDBDatabase, storeName: string, value: T): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  private removeOne(db: IDBDatabase, storeName: string, key: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
