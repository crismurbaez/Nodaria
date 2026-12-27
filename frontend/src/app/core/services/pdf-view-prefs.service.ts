import { Injectable } from '@angular/core';

import { PdfBookmarkItem } from './pdf-annotation-interop.service';

export interface SummaryItemPos {
  x: number;
  y: number;
  w?: number;
  h?: number;
  manual?: boolean;
  resized?: boolean;
}

export type TraySortMode = 'pdf' | 'alpha_asc' | 'alpha_desc' | 'custom';

export interface SavedPdfViewPrefs {
  lastPage: number;
  scale: number;
  fitWidth: boolean;
  pageLayout: 'single' | 'double';
  deletedExternalUids?: string[];
  showAnnotationsTray?: boolean;
  trayBodyHeightPx?: number | null;
  trayScope?: 'visible' | 'all' | 'range';
  rangeStartPage?: number;
  rangeEndPage?: number;
  trayGroupBy?: 'custom' | 'type_color' | 'color' | 'type' | 'page';
  activeGroupFilter?: string;
  trayViewMode?: 'cards' | 'summary';
  traySortMode?: TraySortMode;
  showTrayMetadata?: boolean;
  summaryFontSize?: 'sm' | 'md' | 'lg';
  summaryFreeLayout?: boolean;
  summaryPositions?: Record<string, SummaryItemPos>;
  summaryManualByScope?: Record<string, Record<string, SummaryItemPos>>;
  cardSizes?: Record<string, { w: number; h: number }>;
  showBookmarksPanel?: boolean;
  bookmarksDock?: 'left' | 'right' | 'top' | 'bottom';
  bookmarksPanelWidth?: number;
  bookmarksPanelHeight?: number;
  bookmarksFontSizePx?: number;
  customBookmarks?: PdfBookmarkItem[];
  bookmarksModified?: boolean;
  updatedAt: number;
}

const STORAGE_KEY = 'nodaria_pdf_view_prefs_v1';

@Injectable({ providedIn: 'root' })
export class PdfViewPrefsService {
  getPrefs(keys: Array<string | undefined | null>): SavedPdfViewPrefs | null {
    const map = this.readAll();
    for (const key of keys) {
      if (key && map[key]) {
        return map[key];
      }
    }
    return null;
  }

  savePrefs(
    keys: Array<string | undefined | null>,
    patch: Partial<SavedPdfViewPrefs>,
  ): void {
    const validKeys = keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0);
    if (validKeys.length === 0) {
      return;
    }
    const map = this.readAll();
    const existing = this.getPrefs(validKeys);
    const merged: SavedPdfViewPrefs = {
      ...(existing ?? {}),
      ...patch,
      lastPage: patch.lastPage ?? existing?.lastPage ?? 1,
      scale: patch.scale ?? existing?.scale ?? 1,
      fitWidth: patch.fitWidth ?? existing?.fitWidth ?? true,
      pageLayout: patch.pageLayout ?? existing?.pageLayout ?? 'single',
      deletedExternalUids: patch.deletedExternalUids ?? existing?.deletedExternalUids ?? [],
      updatedAt: Date.now(),
    };
    for (const k of validKeys) {
      map[k] = merged;
    }
    this.writeAll(map);
  }

  private readAll(): Record<string, SavedPdfViewPrefs> {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeAll(map: Record<string, SavedPdfViewPrefs>): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch {
      // Ignore storage quota errors
    }
  }
}
