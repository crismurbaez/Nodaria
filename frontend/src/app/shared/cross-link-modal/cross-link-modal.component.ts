import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  effect,
  EventEmitter,
  inject,
  Input,
  Output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { TextAnnotation } from '../../core/models/annotation.model';
import {
  LessonBlock,
  PdfDocumentContent,
  VideoInteractiveContent,
} from '../../core/models/block.model';
import { Lesson } from '../../core/models/lesson.model';
import { AnnotationApiService } from '../../core/services/annotation-api.service';
import { GraphApiService } from '../../core/services/graph-api.service';
import {
  classifyAnnotationEndpointKind,
  CrossLinkRequest,
  RelationEndpoint,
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
              <h3>Relacionar elementos de estudio</h3>
              <p class="cl-sub">
                Origen:
                <strong>
                  @if (r.sourceKind === 'pdf') {
                    PDF · pág. {{ r.sourcePageNumber ?? 1 }}
                  } @else if (r.sourceKind === 'video') {
                    Video · {{ formatSec(r.sourceTimestampSec ?? 0) }}
                  } @else {
                    Nodo del mapa
                  }
                </strong>
                — {{ r.suggestedLabel }}
              </p>
              <p class="cl-note-hint">
                Crea solo la relación directa (sin crear nodos automáticamente). Puedes relacionar uno
                o varios elementos a la vez, y opcionalmente crear notas, textos libres o un nodo si lo
                deseas.
              </p>
            </div>
            <button type="button" class="cl-close" (click)="close()" aria-label="Cerrar">×</button>
          </header>

          <div class="cl-body">
            @if (errorMsg()) {
              <div class="cl-error">{{ errorMsg() }}</div>
            }

            <!-- Section A: Relate with Video -->
            @if (videoBlocks().length > 0) {
              <section class="cl-section">
                <div class="cl-section-head">
                  <strong>🎬 Video</strong>
                  @if (videoBlocks().length > 1) {
                    <select
                      class="select cl-mini-select"
                      [ngModel]="selectedVideoBlockId()"
                      (ngModelChange)="onSelectVideoBlock($event)"
                    >
                      @for (vb of videoBlocks(); track vb.id) {
                        <option [value]="vb.id">{{ getVideoTitle(vb) }}</option>
                      }
                    </select>
                  } @else {
                    <span class="cl-block-name">{{ getVideoTitle(videoBlocks()[0]) }}</span>
                  }
                </div>

                <label class="cl-check-row">
                  <input
                    type="checkbox"
                    [checked]="linkVideoMoment()"
                    (change)="linkVideoMoment.set(!linkVideoMoment())"
                  />
                  <span>Relacionar con minuto y segundo del video</span>
                </label>

                @if (linkVideoMoment()) {
                  <div class="cl-inline-grid">
                    <label class="cl-field">
                      <span>Min:seg (mm:ss):</span>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="targetVideoTimeText()"
                        (ngModelChange)="targetVideoTimeText.set($event)"
                        placeholder="02:15"
                      />
                    </label>
                    <label class="cl-field">
                      <span>Descripción breve (opcional):</span>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="targetVideoLabel()"
                        (ngModelChange)="targetVideoLabel.set($event)"
                        placeholder="Ej. Explicación del tema"
                      />
                    </label>
                  </div>
                }

                @if (videoAnnotations().length > 0) {
                  <div class="cl-sub-label">Notas y textos libres del video (marca los que quieras relacionar):</div>
                  <div class="cl-items-list">
                    @for (vAnn of videoAnnotations(); track vAnn.id) {
                      <label
                        class="cl-item-row"
                        [class.selected]="selectedVideoAnnIds().has(vAnn.id)"
                      >
                        <input
                          type="checkbox"
                          [checked]="selectedVideoAnnIds().has(vAnn.id)"
                          (change)="toggleSet(selectedVideoAnnIds, vAnn.id)"
                        />
                        <span class="badge badge-primary">
                          {{ formatSec(vAnn.noteFormatJson?.videoStartSec ?? 0) }}
                        </span>
                        <span class="cl-item-kind">
                          {{ vAnn.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota' }}
                        </span>
                        <span class="cl-item-text">{{ formatAnnPreview(vAnn) }}</span>
                      </label>
                    }
                  </div>
                }

                <label class="cl-check-row cl-optional-create">
                  <input
                    type="checkbox"
                    [checked]="alsoCreateVideoItem()"
                    (change)="alsoCreateVideoItem.set(!alsoCreateVideoItem())"
                  />
                  <span>+ Crear también una nota o texto libre en este video y relacionarlo</span>
                </label>

                @if (alsoCreateVideoItem()) {
                  <div class="cl-create-box">
                    <div class="cl-inline-grid-3">
                      <select
                        class="select"
                        [ngModel]="newVideoItemKind()"
                        (ngModelChange)="newVideoItemKind.set($event)"
                      >
                        <option value="note">Nota en video</option>
                        <option value="free_text">Texto libre en video</option>
                      </select>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="newVideoStartText()"
                        (ngModelChange)="newVideoStartText.set($event)"
                        placeholder="Inicio mm:ss"
                        title="Inicio (mm:ss)"
                      />
                      <input
                        type="text"
                        class="input"
                        [ngModel]="newVideoEndText()"
                        (ngModelChange)="newVideoEndText.set($event)"
                        placeholder="Fin mm:ss"
                        title="Fin (mm:ss)"
                      />
                    </div>
                    <input
                      type="text"
                      class="input"
                      [ngModel]="newVideoItemText()"
                      (ngModelChange)="newVideoItemText.set($event)"
                      placeholder="Texto de la nueva nota o texto libre en el video…"
                    />
                  </div>
                }
              </section>
            }

            <!-- Section B: Relate with PDF -->
            @if (pdfBlocks().length > 0) {
              <section class="cl-section">
                <div class="cl-section-head">
                  <strong>📄 Documento PDF</strong>
                  @if (pdfBlocks().length > 1) {
                    <select
                      class="select cl-mini-select"
                      [ngModel]="selectedPdfBlockId()"
                      (ngModelChange)="onSelectPdfBlock($event)"
                    >
                      @for (pb of pdfBlocks(); track pb.id) {
                        <option [value]="pb.id">{{ getPdfTitle(pb) }}</option>
                      }
                    </select>
                  } @else {
                    <span class="cl-block-name">{{ getPdfTitle(pdfBlocks()[0]) }}</span>
                  }
                </div>

                <label class="cl-check-row">
                  <input
                    type="checkbox"
                    [checked]="linkPdfPage()"
                    (change)="linkPdfPage.set(!linkPdfPage())"
                  />
                  <span>Relacionar con una página del PDF</span>
                </label>

                @if (linkPdfPage()) {
                  <div class="cl-inline-grid">
                    <label class="cl-field">
                      <span>Página:</span>
                      <input
                        type="number"
                        class="input"
                        min="1"
                        [ngModel]="targetPdfPage()"
                        (ngModelChange)="targetPdfPage.set(+$event || 1)"
                      />
                    </label>
                    <label class="cl-field">
                      <span>Descripción breve (opcional):</span>
                      <input
                        type="text"
                        class="input"
                        [ngModel]="targetPdfLabel()"
                        (ngModelChange)="targetPdfLabel.set($event)"
                        placeholder="Ej. Definición en el libro"
                      />
                    </label>
                  </div>
                }

                @if (pdfAnnotations().length > 0) {
                  <input
                    type="text"
                    class="input cl-search"
                    placeholder="Filtrar resaltados, subrayados, notas o textos libres del PDF…"
                    [ngModel]="pdfFilterQuery()"
                    (ngModelChange)="pdfFilterQuery.set($event)"
                  />
                  <div class="cl-items-list">
                    @for (pAnn of filteredPdfAnnotations(); track pAnn.id) {
                      <label
                        class="cl-item-row"
                        [class.selected]="selectedPdfAnnIds().has(pAnn.id)"
                      >
                        <input
                          type="checkbox"
                          [checked]="selectedPdfAnnIds().has(pAnn.id)"
                          (change)="toggleSet(selectedPdfAnnIds, pAnn.id)"
                        />
                        <span class="badge">p. {{ pAnn.pageNumber ?? 1 }}</span>
                        <span class="cl-item-kind">{{ formatPdfKind(pAnn) }}</span>
                        <span class="cl-item-text">{{ formatAnnPreview(pAnn) }}</span>
                      </label>
                    }
                  </div>
                }

                <label class="cl-check-row cl-optional-create">
                  <input
                    type="checkbox"
                    [checked]="alsoCreatePdfItem()"
                    (change)="alsoCreatePdfItem.set(!alsoCreatePdfItem())"
                  />
                  <span>+ Crear también una nota o texto libre en este PDF y relacionarlo</span>
                </label>

                @if (alsoCreatePdfItem()) {
                  <div class="cl-create-box">
                    <div class="cl-inline-grid">
                      <select
                        class="select"
                        [ngModel]="newPdfItemKind()"
                        (ngModelChange)="newPdfItemKind.set($event)"
                      >
                        <option value="note">Nota en PDF</option>
                        <option value="free_text">Texto libre en PDF</option>
                      </select>
                      <input
                        type="number"
                        class="input"
                        min="1"
                        [ngModel]="newPdfItemPage()"
                        (ngModelChange)="newPdfItemPage.set(+$event || 1)"
                        placeholder="Página"
                      />
                    </div>
                    <input
                      type="text"
                      class="input"
                      [ngModel]="newPdfItemText()"
                      (ngModelChange)="newPdfItemText.set($event)"
                      placeholder="Texto de la nueva nota o texto libre en el PDF…"
                    />
                  </div>
                }
              </section>
            }

            <!-- Section C: Optional Concept Nodes -->
            <section class="cl-section">
              <div class="cl-section-head">
                <strong>◆ Mapa de conceptos (opcional)</strong>
              </div>

              @if (existingNodes().length > 0) {
                <div class="cl-items-list cl-nodes-list">
                  @for (n of existingNodes(); track n.id) {
                    <label
                      class="cl-item-row"
                      [class.selected]="selectedNodeIds().has(n.id)"
                    >
                      <input
                        type="checkbox"
                        [checked]="selectedNodeIds().has(n.id)"
                        (change)="toggleSet(selectedNodeIds, n.id)"
                      />
                      <span class="cl-item-kind">Nodo</span>
                      <span class="cl-item-text">{{ n.label }}</span>
                    </label>
                  }
                </div>
              }

              <label class="cl-check-row cl-optional-create">
                <input
                  type="checkbox"
                  [checked]="alsoCreateConceptNode()"
                  (change)="alsoCreateConceptNode.set(!alsoCreateConceptNode())"
                />
                <span>+ También crear un nodo nuevo en el mapa de conceptos y relacionarlo</span>
              </label>

              @if (alsoCreateConceptNode()) {
                <input
                  type="text"
                  class="input"
                  [ngModel]="newConceptNodeLabel()"
                  (ngModelChange)="newConceptNodeLabel.set($event)"
                  placeholder="Título del nuevo concepto en el mapa…"
                />
              }
            </section>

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
            <span class="cl-priority-tip">
              Prioridad al doble clic: PDF → Nodo → Video → Nota → Texto libre (clic derecho elige)
            </span>
            <div class="cl-footer-btns">
              <button type="button" class="btn btn-sm" (click)="close()">Cancelar</button>
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                [disabled]="saving() || !hasAnyTargetSelected()"
                (click)="submitRelations()"
              >
                {{ saving() ? 'Guardando relación…' : 'Guardar relación' }}
              </button>
            </div>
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
        width: min(640px, calc(100vw - 24px));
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
        padding: 0.85rem 1.1rem;
        border-bottom: 1px solid var(--border-color);
      }

      .cl-header h3 {
        margin: 0;
        font-size: 1rem;
      }

      .cl-sub {
        margin: 0.2rem 0 0;
        font-size: 0.82rem;
        color: var(--text-primary);
      }

      .cl-note-hint {
        margin: 0.25rem 0 0;
        font-size: 0.76rem;
        color: var(--text-muted);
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
        padding: 0.85rem 1.1rem;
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
        font-size: 0.83rem;
      }

      .cl-section {
        padding: 0.65rem 0.75rem;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-color);
        background-color: var(--bg-page);
        display: flex;
        flex-direction: column;
        gap: 0.45rem;
      }

      .cl-section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        font-size: 0.86rem;
      }

      .cl-block-name {
        font-size: 0.78rem;
        color: var(--text-muted);
      }

      .cl-mini-select {
        width: auto;
        max-width: 240px;
        padding: 0.2rem 0.45rem;
        font-size: 0.8rem;
      }

      .cl-check-row {
        display: inline-flex;
        align-items: center;
        gap: 0.45rem;
        font-size: 0.83rem;
        cursor: pointer;
      }

      .cl-optional-create {
        color: var(--accent-emerald);
        font-weight: 600;
        margin-top: 0.15rem;
      }

      .cl-sub-label {
        font-size: 0.76rem;
        color: var(--text-muted);
      }

      .cl-inline-grid {
        display: grid;
        grid-template-columns: 150px 1fr;
        gap: 0.5rem;
      }

      .cl-inline-grid-3 {
        display: grid;
        grid-template-columns: 1fr 110px 110px;
        gap: 0.45rem;
      }

      .cl-create-box {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        padding: 0.5rem;
        border-radius: var(--radius-sm);
        background-color: var(--bg-surface);
        border: 1px dashed var(--accent-emerald);
      }

      .cl-field {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        font-size: 0.8rem;
        font-weight: 600;
      }

      .cl-search {
        font-size: 0.82rem;
      }

      .cl-items-list {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        max-height: 150px;
        overflow-y: auto;
        padding: 0.3rem;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-color);
        background-color: var(--bg-surface);
      }

      .cl-nodes-list {
        max-height: 110px;
      }

      .cl-item-row {
        display: flex;
        align-items: center;
        gap: 0.45rem;
        padding: 0.32rem 0.45rem;
        border-radius: var(--radius-sm);
        border: 1px solid transparent;
        cursor: pointer;
        font-size: 0.81rem;
      }

      .cl-item-row:hover {
        background-color: var(--bg-subtle);
      }

      .cl-item-row.selected {
        background-color: var(--accent-primary-soft);
        border-color: var(--accent-primary);
      }

      .cl-item-kind {
        font-size: 0.72rem;
        color: var(--text-muted);
        flex-shrink: 0;
      }

      .cl-item-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }

      .cl-footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.7rem 1.1rem;
        border-top: 1px solid var(--border-color);
      }

      .cl-priority-tip {
        font-size: 0.72rem;
        color: var(--text-muted);
      }

      .cl-footer-btns {
        display: flex;
        gap: 0.45rem;
      }
    `,
  ],
})
export class CrossLinkModalComponent {
  private readonly annotationApi = inject(AnnotationApiService);
  private readonly graphApi = inject(GraphApiService);
  readonly studyLink = inject(StudyLinkService);

  @Input({ required: true }) lesson!: Lesson;
  @Output() blockAnnotationsAdded = new EventEmitter<{
    blockId: string;
    annotation: TextAnnotation;
  }>();

  readonly req = computed<CrossLinkRequest | null>(() => this.studyLink.crossLinkRequest());

  // Video target state
  readonly selectedVideoBlockId = signal<string>('');
  readonly linkVideoMoment = signal(false);
  readonly targetVideoTimeText = signal('00:00');
  readonly targetVideoLabel = signal('');
  readonly selectedVideoAnnIds = signal<Set<string>>(new Set());
  readonly alsoCreateVideoItem = signal(false);
  readonly newVideoItemKind = signal<'note' | 'free_text'>('note');
  readonly newVideoStartText = signal('00:00');
  readonly newVideoEndText = signal('00:10');
  readonly newVideoItemText = signal('');

  // PDF target state
  readonly selectedPdfBlockId = signal<string>('');
  readonly linkPdfPage = signal(false);
  readonly targetPdfPage = signal(1);
  readonly targetPdfLabel = signal('');
  readonly pdfFilterQuery = signal('');
  readonly selectedPdfAnnIds = signal<Set<string>>(new Set());
  readonly alsoCreatePdfItem = signal(false);
  readonly newPdfItemKind = signal<'note' | 'free_text'>('note');
  readonly newPdfItemPage = signal(1);
  readonly newPdfItemText = signal('');

  // Optional Concept Node state (NEVER forced!)
  readonly selectedNodeIds = signal<Set<string>>(new Set());
  readonly alsoCreateConceptNode = signal(false);
  readonly newConceptNodeLabel = signal('');

  readonly relationLabel = signal('');
  readonly saving = signal(false);
  readonly errorMsg = signal<string | null>(null);

  readonly videoBlocks = computed<LessonBlock[]>(() =>
    (this.lesson?.blocks ?? []).filter((b) => b.type === 'video_interactive'),
  );

  readonly pdfBlocks = computed<LessonBlock[]>(() =>
    (this.lesson?.blocks ?? []).filter((b) => b.type === 'pdf_document'),
  );

  readonly existingNodes = computed(() => {
    const r = this.req();
    return this.studyLink.nodes().filter((n) => n.id !== r?.sourceNodeId);
  });

  readonly videoAnnotations = computed<TextAnnotation[]>(() => {
    const blockId = this.selectedVideoBlockId();
    const r = this.req();
    if (!blockId) return [];
    const live = this.studyLink.annotations().filter((a) => a.blockId === blockId);
    const fallback = this.videoBlocks().find((b) => b.id === blockId)?.annotations ?? [];
    const list = live.length > 0 ? live : fallback;
    return list.filter((a) => a.id !== r?.sourceAnnotationId);
  });

  readonly pdfAnnotations = computed<TextAnnotation[]>(() => {
    const blockId = this.selectedPdfBlockId();
    const r = this.req();
    if (!blockId) return [];
    const live = this.studyLink.annotations().filter((a) => a.blockId === blockId);
    const fallback = this.pdfBlocks().find((b) => b.id === blockId)?.annotations ?? [];
    const list = live.length > 0 ? live : fallback;
    return list.filter((a) => a.id !== r?.sourceAnnotationId);
  });

  readonly filteredPdfAnnotations = computed<TextAnnotation[]>(() => {
    const q = this.pdfFilterQuery().trim().toLowerCase();
    const list = this.pdfAnnotations();
    const filtered = q
      ? list.filter((a) => this.formatAnnPreview(a).toLowerCase().includes(q))
      : list;
    return filtered.slice(0, 80);
  });

  constructor() {
    effect(
      () => {
        const r = this.req();
        if (!r) return;

        this.errorMsg.set(null);
        this.selectedVideoAnnIds.set(new Set());
        this.selectedPdfAnnIds.set(new Set());
        this.selectedNodeIds.set(new Set());
        this.alsoCreateVideoItem.set(false);
        this.alsoCreatePdfItem.set(false);
        this.alsoCreateConceptNode.set(false);
        this.newConceptNodeLabel.set(r.suggestedLabel);
        this.newVideoItemText.set('');
        this.newPdfItemText.set('');
        this.pdfFilterQuery.set('');
        this.targetVideoLabel.set('');
        this.targetPdfLabel.set('');

        const firstVideo = this.videoBlocks()[0];
        this.selectedVideoBlockId.set(firstVideo?.id ?? '');
        const liveSec = firstVideo
          ? (this.studyLink.activeVideoTimeByBlock()[firstVideo.id] ?? 0)
          : 0;
        this.targetVideoTimeText.set(formatTimestamp(liveSec));
        this.newVideoStartText.set(formatTimestamp(liveSec));
        this.newVideoEndText.set(formatTimestamp(liveSec + 10));

        const firstPdf = this.pdfBlocks()[0];
        this.selectedPdfBlockId.set(firstPdf?.id ?? '');
        const livePage = firstPdf
          ? (this.studyLink.activePdfPageByBlock()[firstPdf.id] ??
            (firstPdf.contentJson as PdfDocumentContent).lastPage ??
            1)
          : 1;
        this.targetPdfPage.set(livePage);
        this.newPdfItemPage.set(livePage);

        // Pre-check the natural opposite side without forcing any Concept Node!
        this.linkVideoMoment.set(r.sourceKind === 'pdf' && !!firstVideo);
        this.linkPdfPage.set(r.sourceKind === 'video' && !!firstPdf && this.pdfAnnotations().length === 0);
        this.relationLabel.set(
          r.sourceKind === 'pdf'
            ? 'explica en video'
            : r.sourceKind === 'video'
              ? 'ver en PDF'
              : '',
        );
      },
      { allowSignalWrites: true },
    );
  }

  onSelectVideoBlock(blockId: string): void {
    this.selectedVideoBlockId.set(blockId);
    this.selectedVideoAnnIds.set(new Set());
    const sec = this.studyLink.activeVideoTimeByBlock()[blockId] ?? 0;
    this.targetVideoTimeText.set(formatTimestamp(sec));
    this.newVideoStartText.set(formatTimestamp(sec));
    this.newVideoEndText.set(formatTimestamp(sec + 10));
  }

  onSelectPdfBlock(blockId: string): void {
    this.selectedPdfBlockId.set(blockId);
    this.selectedPdfAnnIds.set(new Set());
    const pb = this.pdfBlocks().find((b) => b.id === blockId);
    const pg =
      this.studyLink.activePdfPageByBlock()[blockId] ??
      (pb ? (pb.contentJson as PdfDocumentContent).lastPage : 1) ??
      1;
    this.targetPdfPage.set(pg);
    this.newPdfItemPage.set(pg);
  }

  toggleSet(sig: ReturnType<typeof signal<Set<string>>>, id: string): void {
    const next = new Set(sig());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    sig.set(next);
  }

  formatSec(sec: number): string {
    return formatTimestamp(sec);
  }

  getVideoTitle(block: LessonBlock): string {
    return (block.contentJson as VideoInteractiveContent).title || 'Video de YouTube';
  }

  getPdfTitle(block: LessonBlock): string {
    const c = block.contentJson as PdfDocumentContent;
    return c.title || c.fileName || 'Documento PDF';
  }

  formatPdfKind(ann: TextAnnotation): string {
    if (ann.annotationType === 'highlight') return 'Resaltado';
    if (ann.annotationType === 'underline') return 'Subrayado';
    return ann.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota';
  }

  formatAnnPreview(ann: TextAnnotation): string {
    const raw = ann.noteText ? stripNoteFormatting(ann.noteText) : (ann.selectedText ?? '');
    const clean = raw.trim();
    return clean ? clean.slice(0, 74) : `(Anotación ${ann.pageNumber ? 'p. ' + ann.pageNumber : ''})`;
  }

  hasAnyTargetSelected(): boolean {
    return (
      (this.linkVideoMoment() && !!this.selectedVideoBlockId()) ||
      this.selectedVideoAnnIds().size > 0 ||
      (this.alsoCreateVideoItem() &&
        !!this.selectedVideoBlockId() &&
        this.newVideoItemText().trim().length > 0) ||
      (this.linkPdfPage() && !!this.selectedPdfBlockId()) ||
      this.selectedPdfAnnIds().size > 0 ||
      (this.alsoCreatePdfItem() &&
        !!this.selectedPdfBlockId() &&
        this.newPdfItemText().trim().length > 0) ||
      this.selectedNodeIds().size > 0 ||
      (this.alsoCreateConceptNode() && this.newConceptNodeLabel().trim().length > 0)
    );
  }

  close(): void {
    this.studyLink.closeCrossLinkDialog();
  }

  async submitRelations(): Promise<void> {
    const r = this.req();
    if (!r || !this.hasAnyTargetSelected() || this.saving()) return;

    this.saving.set(true);
    this.errorMsg.set(null);

    try {
      const sourceEndpoint = this.buildSourceEndpoint(r);
      const targets: RelationEndpoint[] = [];

      // 1. Video timestamp moment (NO node created!)
      if (this.linkVideoMoment() && this.selectedVideoBlockId()) {
        const sec = parseMmSs(this.targetVideoTimeText());
        targets.push({
          kind: 'video_moment',
          media: 'video',
          blockId: this.selectedVideoBlockId(),
          timestampSec: sec,
          label: this.targetVideoLabel().trim() || `Video · ${formatTimestamp(sec)}`,
        });
      }

      // 2. Existing Video notes / free texts
      for (const annId of this.selectedVideoAnnIds()) {
        const ann = this.videoAnnotations().find((a) => a.id === annId);
        if (!ann) continue;
        targets.push({
          kind: classifyAnnotationEndpointKind(ann),
          media: 'video',
          blockId: ann.blockId,
          annotationId: ann.id,
          timestampSec: ann.noteFormatJson?.videoStartSec ?? 0,
          endSec: ann.noteFormatJson?.videoEndSec ?? null,
          label: this.formatAnnPreview(ann),
        });
      }

      // 3. Optional new Video note / free text
      if (
        this.alsoCreateVideoItem() &&
        this.selectedVideoBlockId() &&
        this.newVideoItemText().trim()
      ) {
        const startSec = parseMmSs(this.newVideoStartText());
        const rawEnd = parseMmSs(this.newVideoEndText());
        const endSec = rawEnd >= startSec ? rawEnd : startSec + 10;
        const kind = this.newVideoItemKind();
        const created = await firstValueFrom(
          this.annotationApi.createAnnotation(this.selectedVideoBlockId(), {
            annotationType: 'note',
            colorHex: '#FEF08A',
            noteText: this.newVideoItemText().trim(),
            noteFormatJson: {
              kind,
              isFreeNote: true,
              notePos: { x: 0.08, y: 0.14 },
              videoStartSec: startSec,
              videoEndSec: endSec,
            },
          }),
        );
        this.blockAnnotationsAdded.emit({
          blockId: this.selectedVideoBlockId(),
          annotation: created,
        });
        targets.push({
          kind: kind === 'free_text' ? 'free_text' : 'note',
          media: 'video',
          blockId: created.blockId,
          annotationId: created.id,
          timestampSec: startSec,
          endSec,
          label: this.newVideoItemText().trim().slice(0, 74),
        });
      }

      // 4. PDF page reference (NO node created!)
      if (this.linkPdfPage() && this.selectedPdfBlockId()) {
        const page = Math.max(1, Math.floor(this.targetPdfPage()));
        targets.push({
          kind: 'pdf_markup',
          media: 'pdf',
          blockId: this.selectedPdfBlockId(),
          pageNumber: page,
          label: this.targetPdfLabel().trim() || `PDF · pág. ${page}`,
        });
      }

      // 5. Existing PDF highlights / underlines / notes / free texts
      for (const annId of this.selectedPdfAnnIds()) {
        const ann = this.pdfAnnotations().find((a) => a.id === annId);
        if (!ann) continue;
        targets.push({
          kind: classifyAnnotationEndpointKind(ann),
          media: 'pdf',
          blockId: ann.blockId,
          annotationId: ann.id,
          pageNumber: ann.pageNumber ?? 1,
          rectsJson: ann.rectsJson ?? null,
          label: this.formatAnnPreview(ann),
        });
      }

      // 6. Optional new PDF note / free text
      if (
        this.alsoCreatePdfItem() &&
        this.selectedPdfBlockId() &&
        this.newPdfItemText().trim()
      ) {
        const page = Math.max(1, Math.floor(this.newPdfItemPage()));
        const kind = this.newPdfItemKind();
        const created = await firstValueFrom(
          this.annotationApi.createAnnotation(this.selectedPdfBlockId(), {
            annotationType: 'note',
            colorHex: '#FEF08A',
            pageNumber: page,
            rectsJson: [{ x: 0.08, y: 0.12, width: 0.28, height: 0.08 }],
            noteText: this.newPdfItemText().trim(),
            noteFormatJson: {
              kind,
              isFreeNote: true,
              notePos: { x: 0.08, y: 0.12 },
            },
          }),
        );
        this.blockAnnotationsAdded.emit({
          blockId: this.selectedPdfBlockId(),
          annotation: created,
        });
        targets.push({
          kind: kind === 'free_text' ? 'free_text' : 'note',
          media: 'pdf',
          blockId: created.blockId,
          annotationId: created.id,
          pageNumber: page,
          rectsJson: created.rectsJson ?? null,
          label: this.newPdfItemText().trim().slice(0, 74),
        });
      }

      // 7. Existing Concept Nodes (optional)
      for (const nodeId of this.selectedNodeIds()) {
        const node = this.existingNodes().find((n) => n.id === nodeId);
        if (!node) continue;
        targets.push({
          kind: 'node',
          media: 'graph',
          blockId: node.sourceBlockId,
          nodeId: node.id,
          annotationId: node.sourceAnnotationId,
          label: node.label,
        });
      }

      // 8. Optional NEW Concept Node (ONLY if user explicitly checked it!)
      let createdGraphNode = false;
      if (this.alsoCreateConceptNode() && this.newConceptNodeLabel().trim()) {
        const existingCount = this.studyLink.nodes().length;
        const createdNode = await firstValueFrom(
          this.graphApi.createNode(this.lesson.id, {
            label: this.newConceptNodeLabel().trim().slice(0, 180),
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
            posX: 140 + (existingCount % 4) * 210,
            posY: 140 + Math.floor(existingCount / 4) * 140,
          }),
        );
        createdGraphNode = true;
        targets.push({
          kind: 'node',
          media: 'graph',
          blockId: createdNode.sourceBlockId,
          nodeId: createdNode.id,
          annotationId: createdNode.sourceAnnotationId,
          label: createdNode.label,
        });
      }

      // Save all direct relations (origin <-> each selected/created target)
      const relLabel = this.relationLabel().trim() || null;
      for (const target of targets) {
        this.studyLink.addRelation(this.lesson.id, sourceEndpoint, target, relLabel);
      }

      // If multiple targets were chosen together, also link created items if desired;
      // refresh graph only if a Concept Node was created
      if (createdGraphNode) {
        this.studyLink.triggerGraphRefresh();
      }

      this.saving.set(false);
      this.close();
    } catch {
      this.errorMsg.set('No se pudo guardar la relación. Inténtalo nuevamente.');
      this.saving.set(false);
    }
  }

  private buildSourceEndpoint(r: CrossLinkRequest): RelationEndpoint {
    if (r.sourceKind === 'node') {
      return {
        kind: 'node',
        media: 'graph',
        blockId: r.sourceBlockId,
        nodeId: r.sourceNodeId ?? null,
        annotationId: r.sourceAnnotationId ?? null,
        label: r.suggestedLabel,
      };
    }
    if (r.sourceKind === 'video') {
      const kind = r.sourceEndpointKind ?? (r.sourceAnnotationId ? 'note' : 'video_moment');
      return {
        kind,
        media: 'video',
        blockId: r.sourceBlockId,
        annotationId: r.sourceAnnotationId ?? null,
        timestampSec: r.sourceTimestampSec ?? 0,
        endSec: r.sourceEndSec ?? null,
        label: r.suggestedLabel,
      };
    }
    const kind = r.sourceEndpointKind ?? 'pdf_markup';
    return {
      kind,
      media: 'pdf',
      blockId: r.sourceBlockId,
      annotationId: r.sourceAnnotationId ?? null,
      pageNumber: r.sourcePageNumber ?? 1,
      rectsJson: r.sourceRectsJson ?? null,
      label: r.suggestedLabel,
    };
  }
}
