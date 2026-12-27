import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, Input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { TextAnnotation } from '../../core/models/annotation.model';
import {
  LessonBlock,
  PdfDocumentContent,
  VideoInteractiveContent,
} from '../../core/models/block.model';
import { ConceptNode } from '../../core/models/graph.model';
import { Lesson } from '../../core/models/lesson.model';
import { GraphApiService } from '../../core/services/graph-api.service';
import {
  CrossLinkRequest,
  StudyLinkService,
} from '../../core/services/study-link.service';
import { stripNoteFormatting } from '../../core/utils/note-format.util';
import { formatTimestamp } from '../../features/interactive-video/youtube.util';

function parseMmSs(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Math.max(0, Number(s));
  const parts = s.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return Math.floor(parts[0] * 60 + parts[1]);
  if (parts.length === 3) return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  return 0;
}

@Component({
  selector: 'app-cross-link-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    @if (req(); as r) {
      <div
        class="cl-backdrop no-print"
        role="dialog"
        aria-modal="true"
        (click)="close()"
      >
        <div class="cl-card card" (click)="$event.stopPropagation()">
          <header class="cl-header">
            <div>
              <h3>
                {{
                  r.sourceKind === 'pdf'
                    ? 'Relacionar PDF con un video'
                    : 'Relacionar video con un PDF'
                }}
              </h3>
              <p class="cl-sub">
                Origen:
                <strong>
                  @if (r.sourceKind === 'pdf') {
                    PDF · pág. {{ r.sourcePageNumber ?? 1 }}
                  } @else {
                    Video · {{ formatSec(r.sourceTimestampSec ?? 0) }}
                  }
                </strong>
                — {{ r.suggestedLabel }}
              </p>
            </div>
            <button type="button" class="cl-close" (click)="close()" aria-label="Cerrar">×</button>
          </header>

          <div class="cl-body">
            @if (errorMsg()) {
              <div class="cl-error">{{ errorMsg() }}</div>
            }

            @if (r.sourceKind === 'pdf') {
              @if (videoBlocks().length === 0) {
                <p class="cl-empty">
                  Todavía no agregaste ningún video en esta lección. Usa
                  <strong>+ Video YouTube</strong> en la barra superior para agregar uno.
                </p>
              } @else {
                <label class="cl-field">
                  <span>1. Elige el video de destino:</span>
                  <select
                    class="select"
                    [ngModel]="selectedTargetBlockId()"
                    (ngModelChange)="onSelectTargetBlock($event)"
                  >
                    @for (vb of videoBlocks(); track vb.id) {
                      <option [value]="vb.id">{{ getVideoTitle(vb) }}</option>
                    }
                  </select>
                </label>

                <div class="cl-mode-row">
                  <label class="cl-radio">
                    <input
                      type="radio"
                      name="targetMode"
                      [checked]="targetMode() === 'position'"
                      (change)="targetMode.set('position')"
                    />
                    <span>Relacionar con un minuto y segundo</span>
                  </label>
                  <label class="cl-radio">
                    <input
                      type="radio"
                      name="targetMode"
                      [checked]="targetMode() === 'existing'"
                      (change)="targetMode.set('existing')"
                    />
                    <span>Relacionar con una nota, texto libre o concepto del video</span>
                  </label>
                </div>

                @if (targetMode() === 'position') {
                  <div class="cl-time-grid">
                    <label class="cl-field">
                      <span>Minuto y segundo (mm:ss):</span>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="targetTimeText()"
                        (ngModelChange)="targetTimeText.set($event)"
                        placeholder="02:15"
                      />
                    </label>
                    <label class="cl-field">
                      <span>Título corto para ese momento (opcional):</span>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="targetCustomLabel()"
                        (ngModelChange)="targetCustomLabel.set($event)"
                        placeholder="Ej. Explicación del algoritmo"
                      />
                    </label>
                  </div>
                } @else {
                  <div class="cl-items-list">
                    @if (targetVideoItems().length === 0) {
                      <p class="cl-empty">
                        Este video aún no tiene notas, textos libres ni conceptos. Puedes elegir
                        <strong>Relacionar con un minuto y segundo</strong>.
                      </p>
                    } @else {
                      @for (item of targetVideoItems(); track item.key) {
                        <label
                          class="cl-item-row"
                          [class.selected]="selectedTargetItemKey() === item.key"
                        >
                          <input
                            type="radio"
                            name="targetItem"
                            [checked]="selectedTargetItemKey() === item.key"
                            (change)="selectedTargetItemKey.set(item.key)"
                          />
                          <span class="badge badge-primary">{{ formatSec(item.sec) }}</span>
                          <span class="cl-item-kind">{{ item.kindLabel }}</span>
                          <span class="cl-item-text">{{ item.label }}</span>
                        </label>
                      }
                    }
                  </div>
                }
              }
            } @else {
              @if (pdfBlocks().length === 0) {
                <p class="cl-empty">
                  Todavía no agregaste ningún documento PDF en esta lección. Usa
                  <strong>+ PDF local</strong> en la barra superior para agregar uno.
                </p>
              } @else {
                <label class="cl-field">
                  <span>1. Elige el documento PDF de destino:</span>
                  <select
                    class="select"
                    [ngModel]="selectedTargetBlockId()"
                    (ngModelChange)="onSelectTargetBlock($event)"
                  >
                    @for (pb of pdfBlocks(); track pb.id) {
                      <option [value]="pb.id">{{ getPdfTitle(pb) }}</option>
                    }
                  </select>
                </label>

                <div class="cl-mode-row">
                  <label class="cl-radio">
                    <input
                      type="radio"
                      name="targetMode"
                      [checked]="targetMode() === 'existing'"
                      (change)="targetMode.set('existing')"
                    />
                    <span>Relacionar con un resaltado, subrayado, nota o texto libre del PDF</span>
                  </label>
                  <label class="cl-radio">
                    <input
                      type="radio"
                      name="targetMode"
                      [checked]="targetMode() === 'position'"
                      (change)="targetMode.set('position')"
                    />
                    <span>Relacionar con una página del PDF</span>
                  </label>
                </div>

                @if (targetMode() === 'position') {
                  <div class="cl-time-grid">
                    <label class="cl-field">
                      <span>Número de página:</span>
                      <input
                        type="number"
                        class="input"
                        min="1"
                        [ngModel]="targetPageNumber()"
                        (ngModelChange)="targetPageNumber.set(+$event || 1)"
                      />
                    </label>
                    <label class="cl-field">
                      <span>Título corto para esa referencia (opcional):</span>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="targetCustomLabel()"
                        (ngModelChange)="targetCustomLabel.set($event)"
                        placeholder="Ej. Definición en el libro"
                      />
                    </label>
                  </div>
                } @else {
                  <input
                    type="text"
                    class="input cl-search"
                    placeholder="Filtrar resaltados, notas o textos libres del PDF…"
                    [ngModel]="filterQuery()"
                    (ngModelChange)="filterQuery.set($event)"
                  />
                  <div class="cl-items-list">
                    @if (filteredPdfAnnotations().length === 0) {
                      <p class="cl-empty">
                        No se encontraron anotaciones en este PDF. Puedes elegir
                        <strong>Relacionar con una página del PDF</strong>.
                      </p>
                    } @else {
                      @for (ann of filteredPdfAnnotations(); track ann.id) {
                        <label
                          class="cl-item-row"
                          [class.selected]="selectedTargetItemKey() === 'ann:' + ann.id"
                        >
                          <input
                            type="radio"
                            name="targetItem"
                            [checked]="selectedTargetItemKey() === 'ann:' + ann.id"
                            (change)="selectedTargetItemKey.set('ann:' + ann.id)"
                          />
                          <span class="badge">p. {{ ann.pageNumber ?? 1 }}</span>
                          <span class="cl-item-kind">{{ formatPdfAnnKind(ann) }}</span>
                          <span class="cl-item-text">{{ formatPdfAnnText(ann) }}</span>
                        </label>
                      }
                    }
                  </div>
                }
              }
            }

            <label class="cl-field">
              <span>Etiqueta de la relación (opcional):</span>
              <input
                type="text"
                class="input"
                [ngModel]="relationLabel()"
                (ngModelChange)="relationLabel.set($event)"
                placeholder="Ej. explica en video, ejemplo práctico, ver en libro…"
              />
            </label>
          </div>

          <footer class="cl-footer">
            <button type="button" class="btn btn-sm" (click)="close()">Cancelar</button>
            <button
              type="button"
              class="btn btn-sm btn-emerald"
              [disabled]="saving() || !canSubmit()"
              (click)="submitCrossLink()"
            >
              {{ saving() ? 'Creando relación…' : 'Crear relación' }}
            </button>
          </footer>
        </div>
      </div>
    }
  `,
  styles: [
    `
      .cl-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2150;
        background-color: rgba(15, 23, 42, 0.58);
        backdrop-filter: blur(2px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1rem;
      }

      .cl-card {
        width: min(580px, calc(100vw - 24px));
        max-height: calc(100vh - 24px);
        background-color: var(--bg-surface);
        border: 1px solid var(--border-strong);
        box-shadow: var(--shadow-lg);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .cl-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.9rem 1.1rem;
        border-bottom: 1px solid var(--border-color);
      }

      .cl-header h3 {
        margin: 0;
        font-size: 1rem;
      }

      .cl-sub {
        margin: 0.25rem 0 0;
        font-size: 0.82rem;
        color: var(--text-secondary);
      }

      .cl-close {
        border: none;
        background: transparent;
        color: var(--text-muted);
        font-size: 1.4rem;
        line-height: 1;
        cursor: pointer;
      }

      .cl-body {
        padding: 0.95rem 1.1rem;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        overflow-y: auto;
        min-height: 0;
      }

      .cl-error {
        padding: 0.5rem 0.7rem;
        border-radius: var(--radius-sm);
        background-color: var(--danger-soft);
        color: var(--danger);
        font-size: 0.84rem;
      }

      .cl-field {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        font-size: 0.84rem;
        font-weight: 600;
      }

      .cl-mode-row {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
      }

      .cl-radio {
        display: inline-flex;
        align-items: center;
        gap: 0.45rem;
        font-size: 0.84rem;
        cursor: pointer;
      }

      .cl-time-grid {
        display: grid;
        grid-template-columns: 160px 1fr;
        gap: 0.65rem;
      }

      .cl-search {
        font-size: 0.84rem;
      }

      .cl-items-list {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        max-height: 210px;
        overflow-y: auto;
        padding: 0.35rem;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-color);
        background-color: var(--bg-page);
      }

      .cl-item-row {
        display: flex;
        align-items: center;
        gap: 0.45rem;
        padding: 0.38rem 0.5rem;
        border-radius: var(--radius-sm);
        border: 1px solid transparent;
        cursor: pointer;
        font-size: 0.82rem;
      }

      .cl-item-row:hover {
        background-color: var(--bg-subtle);
      }

      .cl-item-row.selected {
        background-color: var(--accent-primary-soft);
        border-color: var(--accent-primary);
      }

      .cl-item-kind {
        font-size: 0.74rem;
        color: var(--text-muted);
        flex-shrink: 0;
      }

      .cl-item-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }

      .cl-empty {
        margin: 0;
        font-size: 0.84rem;
        color: var(--text-muted);
      }

      .cl-footer {
        display: flex;
        justify-content: flex-end;
        gap: 0.5rem;
        padding: 0.75rem 1.1rem;
        border-top: 1px solid var(--border-color);
      }
    `,
  ],
})
export class CrossLinkModalComponent {
  private readonly graphApi = inject(GraphApiService);
  readonly studyLink = inject(StudyLinkService);

  @Input({ required: true }) lesson!: Lesson;

  readonly req = computed<CrossLinkRequest | null>(() => this.studyLink.crossLinkRequest());
  readonly selectedTargetBlockId = signal<string>('');
  readonly targetMode = signal<'position' | 'existing'>('position');
  readonly targetTimeText = signal('00:00');
  readonly targetPageNumber = signal(1);
  readonly targetCustomLabel = signal('');
  readonly selectedTargetItemKey = signal<string>('');
  readonly filterQuery = signal('');
  readonly relationLabel = signal('');
  readonly saving = signal(false);
  readonly errorMsg = signal<string | null>(null);

  readonly videoBlocks = computed<LessonBlock[]>(() =>
    (this.lesson?.blocks ?? []).filter((b) => b.type === 'video_interactive'),
  );

  readonly pdfBlocks = computed<LessonBlock[]>(() =>
    (this.lesson?.blocks ?? []).filter((b) => b.type === 'pdf_document'),
  );

  readonly targetVideoItems = computed<
    Array<{
      key: string;
      kind: 'ann' | 'node';
      kindLabel: string;
      sec: number;
      label: string;
      ann?: TextAnnotation;
      node?: ConceptNode;
    }>
  >(() => {
    const blockId = this.selectedTargetBlockId();
    if (!blockId) return [];
    const items: Array<{
      key: string;
      kind: 'ann' | 'node';
      kindLabel: string;
      sec: number;
      label: string;
      ann?: TextAnnotation;
      node?: ConceptNode;
    }> = [];

    const block = this.videoBlocks().find((b) => b.id === blockId);
    const anns = this.studyLink
      .annotations()
      .filter((a) => a.blockId === blockId);
    const mergedAnns = anns.length > 0 ? anns : (block?.annotations ?? []);
    for (const ann of mergedAnns) {
      const sec = ann.noteFormatJson?.videoStartSec ?? 0;
      const text = stripNoteFormatting(ann.noteText).trim() || `Anotación ${formatTimestamp(sec)}`;
      items.push({
        key: `ann:${ann.id}`,
        kind: 'ann',
        kindLabel: ann.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota',
        sec,
        label: text.slice(0, 72),
        ann,
      });
    }

    for (const node of this.studyLink.findNodesForBlock(blockId)) {
      if (node.sourceAnnotationId && items.some((i) => i.ann?.id === node.sourceAnnotationId)) {
        continue;
      }
      items.push({
        key: `node:${node.id}`,
        kind: 'node',
        kindLabel: 'Concepto',
        sec: node.styleJson?.sourceTimestampSec ?? 0,
        label: node.label,
        node,
      });
    }

    return items.sort((a, b) => a.sec - b.sec);
  });

  readonly filteredPdfAnnotations = computed<TextAnnotation[]>(() => {
    const blockId = this.selectedTargetBlockId();
    if (!blockId) return [];
    const block = this.pdfBlocks().find((b) => b.id === blockId);
    const live = this.studyLink.annotations().filter((a) => a.blockId === blockId);
    const list = live.length > 0 ? live : (block?.annotations ?? []);
    const q = this.filterQuery().trim().toLowerCase();
    const filtered = q
      ? list.filter((a) => this.formatPdfAnnText(a).toLowerCase().includes(q))
      : list;
    return filtered.slice(0, 80);
  });

  constructor() {
    effect(
      () => {
        const r = this.req();
        if (!r) return;
        this.errorMsg.set(null);
        this.filterQuery.set('');
        this.targetCustomLabel.set('');
        this.selectedTargetItemKey.set('');

        if (r.sourceKind === 'pdf') {
          this.relationLabel.set('explica en video');
          const firstVideo = this.videoBlocks()[0];
          this.selectedTargetBlockId.set(firstVideo?.id ?? '');
          const liveSec = firstVideo
            ? (this.studyLink.activeVideoTimeByBlock()[firstVideo.id] ?? 0)
            : 0;
          this.targetTimeText.set(formatTimestamp(liveSec));
          this.targetMode.set('position');
        } else {
          this.relationLabel.set('ver en PDF');
          const firstPdf = this.pdfBlocks()[0];
          this.selectedTargetBlockId.set(firstPdf?.id ?? '');
          const livePage = firstPdf
            ? (this.studyLink.activePdfPageByBlock()[firstPdf.id] ??
              (firstPdf.contentJson as PdfDocumentContent).lastPage ??
              1)
            : 1;
          this.targetPageNumber.set(livePage);
          this.targetMode.set(this.filteredPdfAnnotations().length > 0 ? 'existing' : 'position');
        }
      },
      { allowSignalWrites: true },
    );
  }

  onSelectTargetBlock(blockId: string): void {
    this.selectedTargetBlockId.set(blockId);
    this.selectedTargetItemKey.set('');
    const r = this.req();
    if (r?.sourceKind === 'pdf') {
      const sec = this.studyLink.activeVideoTimeByBlock()[blockId] ?? 0;
      this.targetTimeText.set(formatTimestamp(sec));
    } else if (r?.sourceKind === 'video') {
      const pb = this.pdfBlocks().find((b) => b.id === blockId);
      const pg =
        this.studyLink.activePdfPageByBlock()[blockId] ??
        (pb ? (pb.contentJson as PdfDocumentContent).lastPage : 1) ??
        1;
      this.targetPageNumber.set(pg);
    }
  }

  formatSec(sec: number): string {
    return formatTimestamp(sec);
  }

  getVideoTitle(block: LessonBlock): string {
    const c = block.contentJson as VideoInteractiveContent;
    return c.title || 'Video de YouTube';
  }

  getPdfTitle(block: LessonBlock): string {
    const c = block.contentJson as PdfDocumentContent;
    return c.title || c.fileName || 'Documento PDF';
  }

  formatPdfAnnKind(ann: TextAnnotation): string {
    if (ann.annotationType === 'highlight') return 'Resaltado';
    if (ann.annotationType === 'underline') return 'Subrayado';
    return ann.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota';
  }

  formatPdfAnnText(ann: TextAnnotation): string {
    const raw = ann.noteText ? stripNoteFormatting(ann.noteText) : (ann.selectedText ?? '');
    const clean = raw.trim();
    return clean ? clean.slice(0, 80) : `(Selección visual pág. ${ann.pageNumber ?? 1})`;
  }

  canSubmit(): boolean {
    const r = this.req();
    if (!r || !this.selectedTargetBlockId()) return false;
    if (this.targetMode() === 'existing') {
      return this.selectedTargetItemKey().length > 0;
    }
    return true;
  }

  close(): void {
    this.studyLink.closeCrossLinkDialog();
  }

  async submitCrossLink(): Promise<void> {
    const r = this.req();
    if (!r || !this.canSubmit() || this.saving()) return;

    this.saving.set(true);
    this.errorMsg.set(null);

    try {
      const existingNodes = this.studyLink.nodes();
      const baseX = 120 + (existingNodes.length % 4) * 210;
      const baseY = 120 + Math.floor(existingNodes.length / 4) * 140;

      // 1. Resolve or create Source Node
      let sourceNode: ConceptNode | null = r.sourceAnnotationId
        ? this.studyLink.findNodesForAnnotation(r.sourceAnnotationId)[0] ?? null
        : null;

      if (!sourceNode) {
        sourceNode = await firstValueFrom(
          this.graphApi.createNode(this.lesson.id, {
            label: r.suggestedLabel.slice(0, 180) || 'Concepto',
            summary: r.suggestedSummary?.trim() || null,
            sourceBlockId: r.sourceBlockId,
            sourceAnnotationId: r.sourceAnnotationId ?? null,
            sourcePageNumber: r.sourceKind === 'pdf' ? (r.sourcePageNumber ?? 1) : null,
            sourceRectsJson: r.sourceKind === 'pdf' ? (r.sourceRectsJson ?? null) : null,
            styleJson:
              r.sourceKind === 'video'
                ? {
                    sourceKind: 'video',
                    sourceTimestampSec: r.sourceTimestampSec ?? 0,
                    sourceEndSec: r.sourceEndSec ?? null,
                    shape: 'rounded',
                  }
                : { sourceKind: 'pdf', shape: 'rounded' },
            posX: baseX,
            posY: baseY,
          }),
        );
      }

      // 2. Resolve or create Target Node
      let targetNode: ConceptNode | null = null;
      const targetBlockId = this.selectedTargetBlockId();

      if (r.sourceKind === 'pdf') {
        if (this.targetMode() === 'existing') {
          const picked = this.targetVideoItems().find(
            (i) => i.key === this.selectedTargetItemKey(),
          );
          if (picked?.node) {
            targetNode = picked.node;
          } else if (picked?.ann) {
            targetNode =
              this.studyLink.findNodesForAnnotation(picked.ann.id)[0] ??
              (await firstValueFrom(
                this.graphApi.createNode(this.lesson.id, {
                  label: picked.label.slice(0, 180),
                  summary: stripNoteFormatting(picked.ann.noteText).trim() || null,
                  sourceBlockId: targetBlockId,
                  sourceAnnotationId: picked.ann.id,
                  sourcePageNumber: null,
                  styleJson: {
                    sourceKind: 'video',
                    sourceTimestampSec: picked.sec,
                    sourceEndSec: picked.ann.noteFormatJson?.videoEndSec ?? null,
                    shape: 'rounded',
                  },
                  posX: baseX + 260,
                  posY: baseY,
                }),
              ));
          }
        } else {
          const sec = parseMmSs(this.targetTimeText());
          const customLabel =
            this.targetCustomLabel().trim() || `Video · ${formatTimestamp(sec)}`;
          targetNode = await firstValueFrom(
            this.graphApi.createNode(this.lesson.id, {
              label: customLabel.slice(0, 180),
              summary: `Momento ${formatTimestamp(sec)} del video`,
              sourceBlockId: targetBlockId,
              sourceAnnotationId: null,
              sourcePageNumber: null,
              styleJson: {
                sourceKind: 'video',
                sourceTimestampSec: sec,
                shape: 'rounded',
              },
              posX: baseX + 260,
              posY: baseY,
            }),
          );
        }
      } else {
        // Video -> PDF
        if (this.targetMode() === 'existing') {
          const annId = this.selectedTargetItemKey().replace(/^ann:/, '');
          const ann = this.filteredPdfAnnotations().find((a) => a.id === annId);
          if (ann) {
            targetNode =
              this.studyLink.findNodesForAnnotation(ann.id)[0] ??
              (await firstValueFrom(
                this.graphApi.createNode(this.lesson.id, {
                  label: this.formatPdfAnnText(ann).slice(0, 180),
                  summary: (ann.noteText ? stripNoteFormatting(ann.noteText) : ann.selectedText) ?? null,
                  sourceBlockId: targetBlockId,
                  sourceAnnotationId: ann.id.startsWith('local-') ? null : ann.id,
                  sourcePageNumber: ann.pageNumber ?? 1,
                  sourceRectsJson: ann.rectsJson ?? null,
                  styleJson: { sourceKind: 'pdf', shape: 'rounded' },
                  posX: baseX + 260,
                  posY: baseY,
                }),
              ));
          }
        } else {
          const page = Math.max(1, Math.floor(this.targetPageNumber()));
          const customLabel = this.targetCustomLabel().trim() || `PDF · pág. ${page}`;
          targetNode = await firstValueFrom(
            this.graphApi.createNode(this.lesson.id, {
              label: customLabel.slice(0, 180),
              summary: `Referencia en página ${page} del PDF`,
              sourceBlockId: targetBlockId,
              sourceAnnotationId: null,
              sourcePageNumber: page,
              styleJson: { sourceKind: 'pdf', shape: 'rounded' },
              posX: baseX + 260,
              posY: baseY,
            }),
          );
        }
      }

      if (!targetNode || targetNode.id === sourceNode.id) {
        this.errorMsg.set('Elige un destino válido diferente al origen.');
        this.saving.set(false);
        return;
      }

      // 3. Connect them with an edge in the Concept Graph
      await firstValueFrom(
        this.graphApi.createEdge(this.lesson.id, {
          fromNodeId: sourceNode.id,
          toNodeId: targetNode.id,
          relationLabel: this.relationLabel().trim() || null,
        }),
      );

      this.studyLink.triggerGraphRefresh();
      this.studyLink.focusNode(sourceNode);
      this.saving.set(false);
      this.close();
    } catch {
      this.errorMsg.set('No se pudo crear la relación. Inténtalo nuevamente.');
      this.saving.set(false);
    }
  }
}
