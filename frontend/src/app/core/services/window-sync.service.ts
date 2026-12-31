import { Injectable, NgZone, OnDestroy, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { PdfAnnotationRect, TextAnnotation } from '../models/annotation.model';
import { ConceptEdge, ConceptNode } from '../models/graph.model';
import { StudyRelation } from './study-link.service';

export type WindowSyncMessageType =
  | 'popout_ready'
  | 'popout_closed'
  | 'ping_popouts'
  | 'close_popout'
  | 'focus_popout'
  | 'state_request'
  | 'state_snapshot'
  | 'graph_snapshot'
  | 'graph_refresh'
  | 'node_draft_request'
  | 'block_annotations'
  | 'annotation_updated'
  | 'annotation_deleted'
  | 'node_updated'
  | 'node_deleted'
  | 'relations_updated'
  | 'pdf_page_changed'
  | 'video_time_changed'
  | 'focus_annotation'
  | 'focus_node'
  | 'clear_focus'
  | 'jump_pdf'
  | 'jump_video'
  | 'jump_graph'
  | 'lesson_updated'
  | 'mascot_claim'
  | 'mascot_departed'
  | 'mascot_mode_changed';

export interface WindowSyncEnvelope<T = unknown> {
  senderId: string;
  lessonId: string | null;
  type: WindowSyncMessageType;
  payload?: T;
}

export interface StudyStateSnapshotPayload {
  nodes: ConceptNode[];
  edges: ConceptEdge[];
  annotationsByBlock: Record<string, TextAnnotation[]>;
  relations: StudyRelation[];
  activeVideoTimeByBlock: Record<string, number>;
  activePdfPageByBlock: Record<string, number>;
  focusedAnnotationId: string | null;
  focusedNodeId: string | null;
}

export type RemoteNodeDraftPayload =
  | {
      sourceKind: 'pdf';
      sourceBlockId: string;
      sourceAnnotationId: string | null;
      sourcePageNumber: number;
      sourceRectsJson?: PdfAnnotationRect[] | null;
      suggestedLabel: string;
      suggestedSummary: string;
    }
  | {
      sourceKind: 'video';
      sourceBlockId: string;
      sourceAnnotationId: string | null;
      sourceTimestampSec: number;
      sourceEndSec?: number | null;
      suggestedLabel: string;
      suggestedSummary: string;
    };

const CHANNEL_NAME = 'nodaria-workspace-sync-v1';

@Injectable({ providedIn: 'root' })
export class WindowSyncService implements OnDestroy {
  readonly windowId = `win-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  readonly isPopoutMode = signal(false);
  readonly popoutLessonId = signal<string | null>(null);
  readonly popoutSectionKey = signal<string | null>(null);
  readonly popoutSectionTitle = signal<string>('');
  readonly popoutLessonTitle = signal<string>('');

  /** Map of lessonId -> array of sectionKeys currently open in secondary windows */
  readonly detachedKeysByLesson = signal<Record<string, string[]>>({});

  private readonly messageSubject = new Subject<WindowSyncEnvelope>();
  readonly messages$: Observable<WindowSyncEnvelope> = this.messageSubject.asObservable();

  private channel: BroadcastChannel | null = null;
  private readonly popoutWindows = new Map<string, Window>();
  private closedWatchTimer: ReturnType<typeof setInterval> | null = null;

  private readonly handleBeforeUnload = () => {
    if (this.isPopoutMode() && this.popoutLessonId() && this.popoutSectionKey()) {
      this.post(this.popoutLessonId(), 'popout_closed', {
        sectionKey: this.popoutSectionKey(),
      });
    }
  };

  constructor(private readonly ngZone: NgZone) {
    this.detectPopoutFromUrl();
    this.initBroadcastChannel();
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', this.handleBeforeUnload);
    }
  }

  ngOnDestroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.handleBeforeUnload);
    }
    if (this.closedWatchTimer) {
      clearInterval(this.closedWatchTimer);
      this.closedWatchTimer = null;
    }
    this.channel?.close();
    this.channel = null;
    this.messageSubject.complete();
  }

  isSectionDetached(lessonId: string | null | undefined, sectionKey: string): boolean {
    if (!lessonId || this.isPopoutMode()) return false;
    return (this.detachedKeysByLesson()[lessonId] ?? []).includes(sectionKey);
  }

  getDetachedKeys(lessonId: string | null | undefined): string[] {
    if (!lessonId || this.isPopoutMode()) return [];
    return this.detachedKeysByLesson()[lessonId] ?? [];
  }

  detachSection(lessonId: string, sectionKey: string): { ok: boolean; blocked: boolean } {
    if (typeof window === 'undefined') {
      return { ok: false, blocked: true };
    }
    const handleKey = `${lessonId}::${sectionKey}`;
    const existing = this.popoutWindows.get(handleKey);
    if (existing && !existing.closed) {
      existing.focus();
      this.markSectionDetached(lessonId, sectionKey);
      return { ok: true, blocked: false };
    }

    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const params = new URLSearchParams({
      popout: '1',
      lesson: lessonId,
      section: sectionKey,
    });
    const safeName = `nodaria_${lessonId}_${sectionKey}`.replace(/[^a-zA-Z0-9_]/g, '_');
    const popup = window.open(
      `${baseUrl}?${params.toString()}`,
      safeName,
      'popup=yes,width=1220,height=860,resizable=yes,scrollbars=yes',
    );
    if (!popup) {
      return { ok: false, blocked: true };
    }

    this.popoutWindows.set(handleKey, popup);
    this.markSectionDetached(lessonId, sectionKey);
    this.ensureClosedWatchTimer();
    try {
      popup.focus();
    } catch {
      // Ignore focus restrictions
    }
    return { ok: true, blocked: false };
  }

  focusDetachedSection(lessonId: string, sectionKey: string): void {
    const handleKey = `${lessonId}::${sectionKey}`;
    const win = this.popoutWindows.get(handleKey);
    if (win && !win.closed) {
      try {
        win.focus();
      } catch {
        // Ignore
      }
    }
    this.post(lessonId, 'focus_popout', { sectionKey });
  }

  reattachSection(lessonId: string, sectionKey: string): void {
    const handleKey = `${lessonId}::${sectionKey}`;
    const win = this.popoutWindows.get(handleKey);
    this.popoutWindows.delete(handleKey);
    this.unmarkSectionDetached(lessonId, sectionKey);
    this.post(lessonId, 'close_popout', { sectionKey });
    if (win && !win.closed) {
      try {
        win.close();
      } catch {
        // Ignore
      }
    }
  }

  reattachAllSections(lessonId: string): void {
    const keys = [...this.getDetachedKeys(lessonId)];
    for (const key of keys) {
      this.reattachSection(lessonId, key);
    }
  }

  closeSelfPopout(): void {
    const lessonId = this.popoutLessonId();
    const sectionKey = this.popoutSectionKey();
    if (lessonId && sectionKey) {
      this.post(lessonId, 'popout_closed', { sectionKey });
    }
    if (typeof window !== 'undefined') {
      try {
        window.opener?.focus();
      } catch {
        // Ignore
      }
      window.close();
      // Fallback if browser did not allow programmatic window.close()
      setTimeout(() => {
        if (!window.closed) {
          window.location.href = `${window.location.origin}${window.location.pathname}`;
        }
      }, 150);
    }
  }

  announcePopoutReady(lessonId: string, sectionKey: string): void {
    this.post(lessonId, 'popout_ready', { sectionKey });
    this.post(lessonId, 'state_request', { sectionKey });
  }

  pingPopouts(lessonId: string): void {
    this.post(lessonId, 'ping_popouts', {});
  }

  post<T = unknown>(lessonId: string | null, type: WindowSyncMessageType, payload?: T): void {
    if (!this.channel) return;
    const envelope: WindowSyncEnvelope<T> = {
      senderId: this.windowId,
      lessonId,
      type,
      payload,
    };
    try {
      this.channel.postMessage(envelope);
    } catch {
      // Ignore serialization errors
    }
  }

  private detectPopoutFromUrl(): void {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const isPop = params.get('popout') === '1';
    const lesson = params.get('lesson');
    const section = params.get('section');
    if (isPop && lesson && section) {
      this.isPopoutMode.set(true);
      this.popoutLessonId.set(lesson);
      this.popoutSectionKey.set(section);
    }
  }

  private initBroadcastChannel(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.channel = new BroadcastChannel(CHANNEL_NAME);
      this.channel.onmessage = (event: MessageEvent) => {
        const msg = event.data as WindowSyncEnvelope | null;
        if (!msg || typeof msg !== 'object' || msg.senderId === this.windowId) {
          return;
        }
        this.ngZone.run(() => {
          this.handleInternalLifecycle(msg);
          this.messageSubject.next(msg);
        });
      };
    } catch {
      this.channel = null;
    }
  }

  private handleInternalLifecycle(msg: WindowSyncEnvelope): void {
    if (this.isPopoutMode()) {
      const myLesson = this.popoutLessonId();
      const mySection = this.popoutSectionKey();
      if (msg.type === 'ping_popouts' && msg.lessonId === myLesson && myLesson && mySection) {
        this.post(myLesson, 'popout_ready', { sectionKey: mySection });
      } else if (
        msg.type === 'close_popout' &&
        msg.lessonId === myLesson &&
        (msg.payload as { sectionKey?: string } | undefined)?.sectionKey === mySection
      ) {
        if (typeof window !== 'undefined') {
          window.close();
        }
      } else if (
        msg.type === 'focus_popout' &&
        msg.lessonId === myLesson &&
        (msg.payload as { sectionKey?: string } | undefined)?.sectionKey === mySection
      ) {
        if (typeof window !== 'undefined') {
          try {
            window.focus();
          } catch {
            // Ignore
          }
        }
      }
      return;
    }

    // Main window lifecycle tracking
    const sectionKey = (msg.payload as { sectionKey?: string } | undefined)?.sectionKey;
    if (msg.type === 'popout_ready' && msg.lessonId && sectionKey) {
      this.markSectionDetached(msg.lessonId, sectionKey);
    } else if (msg.type === 'popout_closed' && msg.lessonId && sectionKey) {
      this.popoutWindows.delete(`${msg.lessonId}::${sectionKey}`);
      this.unmarkSectionDetached(msg.lessonId, sectionKey);
    }
  }

  private markSectionDetached(lessonId: string, sectionKey: string): void {
    const cur = this.detachedKeysByLesson();
    const list = cur[lessonId] ?? [];
    if (list.includes(sectionKey)) return;
    this.detachedKeysByLesson.set({
      ...cur,
      [lessonId]: [...list, sectionKey],
    });
  }

  private unmarkSectionDetached(lessonId: string, sectionKey: string): void {
    const cur = this.detachedKeysByLesson();
    const list = cur[lessonId] ?? [];
    if (!list.includes(sectionKey)) return;
    const next = list.filter((k) => k !== sectionKey);
    this.detachedKeysByLesson.set({
      ...cur,
      [lessonId]: next,
    });
  }

  private ensureClosedWatchTimer(): void {
    if (this.closedWatchTimer) return;
    this.closedWatchTimer = setInterval(() => {
      if (this.popoutWindows.size === 0) {
        if (this.closedWatchTimer) {
          clearInterval(this.closedWatchTimer);
          this.closedWatchTimer = null;
        }
        return;
      }
      for (const [handleKey, win] of Array.from(this.popoutWindows.entries())) {
        if (win.closed) {
          this.popoutWindows.delete(handleKey);
          const sep = handleKey.indexOf('::');
          if (sep > 0) {
            const lessonId = handleKey.slice(0, sep);
            const sectionKey = handleKey.slice(sep + 2);
            this.ngZone.run(() => this.unmarkSectionDetached(lessonId, sectionKey));
          }
        }
      }
    }, 1200);
  }
}
