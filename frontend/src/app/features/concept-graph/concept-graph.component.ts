import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  ElementRef,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  Output,
  signal,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConceptEdge, ConceptNode } from '../../core/models/graph.model';
import { GraphApiService } from '../../core/services/graph-api.service';
import { MascotService } from '../../core/services/mascot.service';
import { NodeFromPdfRequest } from '../pdf-viewer/pdf-viewer.component';

interface RenderEdge {
  edge: ConceptEdge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
  fromLabel: string;
  toLabel: string;
}

@Component({
  selector: 'app-concept-graph',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section class="graph-panel card">
      <header class="graph-header no-print">
        <div class="graph-title-wrap">
          <span class="badge badge-emerald">Red Conceptual</span>
          <h3>Mapa de conceptos</h3>
          <span class="graph-counts">{{ nodes().length }} nodos · {{ edges().length }} conexiones</span>
        </div>

        <div class="graph-header-actions">
          <button
            type="button"
            class="btn btn-sm btn-emerald"
            (click)="openBlankNodeForm()"
          >
            + Nuevo nodo
          </button>
          <button
            type="button"
            class="btn btn-sm"
            (click)="loadGraph()"
            [disabled]="loading()"
          >
            Actualizar
          </button>
        </div>
      </header>

      @if (errorMessage()) {
        <div class="graph-error">{{ errorMessage() }}</div>
      }

      <!-- New Node Form (standalone or linked from PDF selection/annotation) -->
      @if (showNewNodeForm()) {
        <form class="node-form no-print" (ngSubmit)="submitNewNode()">
          <div class="node-form-top">
            <strong>
              {{
                activeDraft()
                  ? 'Crear nodo desde PDF (pág. ' + activeDraft()!.sourcePageNumber + ')'
                  : 'Crear nodo conceptual'
              }}
            </strong>
            @if (activeDraft()) {
              <span class="badge badge-primary">
                Vinculado a pág. {{ activeDraft()!.sourcePageNumber }}
              </span>
            }
          </div>

          <div class="form-row">
            <input
              type="text"
              class="input"
              name="nodeLabel"
              placeholder="Título corto del concepto (ej. Búsqueda binaria)"
              [ngModel]="newNodeLabel()"
              (ngModelChange)="newNodeLabel.set($event)"
              required
            />
          </div>

          <div class="form-row">
            <textarea
              class="textarea"
              name="nodeSummary"
              rows="2"
              placeholder="Resumen o definición breve (opcional)"
              [ngModel]="newNodeSummary()"
              (ngModelChange)="newNodeSummary.set($event)"
            ></textarea>
          </div>

          <div class="form-actions">
            <button
              type="submit"
              class="btn btn-sm btn-emerald"
              [disabled]="saving() || !newNodeLabel().trim()"
            >
              Guardar nodo
            </button>
            <button type="button" class="btn btn-sm" (click)="cancelNewNodeForm()">
              Cancelar
            </button>
          </div>
        </form>
      }

      <!-- Interactive SVG Canvas -->
      <div class="svg-wrapper">
        @if (nodes().length === 0 && !loading()) {
          <div class="graph-empty">
            <p>
              Todavía no hay nodos en esta lección. Selecciona texto o un diagrama en el PDF y
              pulsa <strong>+ Nodo conceptual</strong>, o crea uno manualmente.
            </p>
          </div>
        } @else {
          <svg
            #graphSvg
            class="graph-svg"
            viewBox="0 0 820 440"
            preserveAspectRatio="xMidYMid meet"
            (pointermove)="onSvgPointerMove($event)"
            (pointerup)="onSvgPointerUp()"
            (pointerleave)="onSvgPointerUp()"
          >
            <defs>
              <marker
                id="nodaria-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" class="edge-arrow"></path>
              </marker>
            </defs>

            <!-- Edges -->
            @for (item of renderedEdges(); track item.edge.id) {
              <g class="edge-group">
                <line
                  [attr.x1]="item.x1"
                  [attr.y1]="item.y1"
                  [attr.x2]="item.x2"
                  [attr.y2]="item.y2"
                  class="edge-line"
                  marker-end="url(#nodaria-arrow)"
                ></line>
                @if (item.edge.relationLabel) {
                  <rect
                    [attr.x]="item.midX - 48"
                    [attr.y]="item.midY - 11"
                    width="96"
                    height="20"
                    rx="10"
                    class="edge-label-bg"
                  ></rect>
                  <text
                    [attr.x]="item.midX"
                    [attr.y]="item.midY + 3"
                    text-anchor="middle"
                    class="edge-label-text"
                  >
                    {{ truncate(item.edge.relationLabel, 14) }}
                  </text>
                }
              </g>
            }

            <!-- Nodes -->
            @for (node of nodes(); track node.id) {
              <g
                class="node-group"
                [class.is-selected]="selectedNodeId() === node.id"
                [class.has-pdf-link]="node.sourcePageNumber !== null"
                [attr.transform]="'translate(' + getNodeX(node) + ',' + getNodeY(node) + ')'"
                (pointerdown)="onNodePointerDown($event, node)"
              >
                <rect
                  x="-76"
                  y="-28"
                  width="152"
                  height="56"
                  rx="11"
                  class="node-rect"
                ></rect>
                <text x="0" [attr.y]="node.sourcePageNumber !== null ? -3 : 4" text-anchor="middle" class="node-label">
                  {{ truncate(node.label, 20) }}
                </text>
                @if (node.sourcePageNumber !== null) {
                  <text x="0" y="16" text-anchor="middle" class="node-page-tag">
                    PDF · pág. {{ node.sourcePageNumber }}
                  </text>
                }
              </g>
            }
          </svg>
        }
      </div>

      <!-- Connect Nodes Bar -->
      @if (nodes().length >= 2) {
        <form class="edge-creator no-print" (ngSubmit)="submitNewEdge()">
          <select
            class="select"
            name="fromNodeId"
            [ngModel]="edgeFromId()"
            (ngModelChange)="edgeFromId.set($event)"
            required
          >
            <option value="">Origen...</option>
            @for (node of nodes(); track node.id) {
              <option [value]="node.id">{{ node.label }}</option>
            }
          </select>

          <input
            type="text"
            class="input relation-input"
            name="relationLabel"
            placeholder="Relación (ej. usa, depende de)"
            [ngModel]="edgeRelation()"
            (ngModelChange)="edgeRelation.set($event)"
          />

          <select
            class="select"
            name="toNodeId"
            [ngModel]="edgeToId()"
            (ngModelChange)="edgeToId.set($event)"
            required
          >
            <option value="">Destino...</option>
            @for (node of nodes(); track node.id) {
              <option [value]="node.id">{{ node.label }}</option>
            }
          </select>

          <button
            type="submit"
            class="btn btn-sm btn-primary"
            [disabled]="saving() || !edgeFromId() || !edgeToId() || edgeFromId() === edgeToId()"
          >
            Conectar
          </button>
        </form>
      }

      <!-- Selected Node Inspector -->
      @if (selectedNode(); as current) {
        <div class="node-inspector no-print">
          <div class="inspector-header">
            <div>
              <strong>{{ current.label }}</strong>
              @if (current.sourcePageNumber !== null) {
                <button
                  type="button"
                  class="btn btn-sm btn-primary jump-btn"
                  (click)="emitJumpToPage(current)"
                >
                  Ir a pág. {{ current.sourcePageNumber }} del PDF
                </button>
              }
            </div>
            <button
              type="button"
              class="btn btn-sm btn-danger"
              (click)="deleteNode(current)"
            >
              Eliminar nodo
            </button>
          </div>

          <div class="inspector-edit-row">
            <input
              type="text"
              class="input"
              [ngModel]="editNodeLabel()"
              (ngModelChange)="editNodeLabel.set($event)"
              placeholder="Etiqueta del nodo"
            />
            <textarea
              class="textarea"
              rows="2"
              [ngModel]="editNodeSummary()"
              (ngModelChange)="editNodeSummary.set($event)"
              placeholder="Resumen o nota del concepto"
            ></textarea>
            <div class="inspector-actions">
              <button
                type="button"
                class="btn btn-sm btn-primary"
                [disabled]="saving() || !editNodeLabel().trim()"
                (click)="saveSelectedNodeEdits(current)"
              >
                Guardar cambios
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Edges List -->
      @if (renderedEdges().length > 0) {
        <div class="edges-list no-print">
          <span class="edges-list-title">Conexiones:</span>
          <div class="edges-chips">
            @for (item of renderedEdges(); track item.edge.id) {
              <span class="edge-chip">
                <span>{{ item.fromLabel }}</span>
                <strong class="edge-chip-rel">→ {{ item.edge.relationLabel || 'relacionado con' }} →</strong>
                <span>{{ item.toLabel }}</span>
                <button
                  type="button"
                  class="chip-delete"
                  (click)="deleteEdge(item.edge)"
                  aria-label="Eliminar conexión"
                >
                  ×
                </button>
              </span>
            }
          </div>
        </div>
      }
    </section>
  `,
  styleUrl: './concept-graph.component.css',
})
export class ConceptGraphComponent implements OnChanges {
  private readonly graphApi = inject(GraphApiService);
  private readonly mascot = inject(MascotService);

  @Input({ required: true }) lessonId!: string;
  @Input() pendingNodeDraft: NodeFromPdfRequest | null = null;
  @Input() refreshToken = 0;

  @Output() draftConsumed = new EventEmitter<void>();
  @Output() jumpToPdfPage = new EventEmitter<{ blockId: string | null; pageNumber: number }>();

  @ViewChild('graphSvg') svgRef?: ElementRef<SVGSVGElement>;

  readonly nodes = signal<ConceptNode[]>([]);
  readonly edges = signal<ConceptEdge[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly errorMessage = signal<string | null>(null);

  readonly showNewNodeForm = signal(false);
  readonly activeDraft = signal<NodeFromPdfRequest | null>(null);
  readonly newNodeLabel = signal('');
  readonly newNodeSummary = signal('');

  readonly edgeFromId = signal('');
  readonly edgeToId = signal('');
  readonly edgeRelation = signal('');

  readonly selectedNodeId = signal<string | null>(null);
  readonly editNodeLabel = signal('');
  readonly editNodeSummary = signal('');

  readonly selectedNode = computed(() => {
    const id = this.selectedNodeId();
    return id ? (this.nodes().find((n) => n.id === id) ?? null) : null;
  });

  readonly renderedEdges = computed<RenderEdge[]>(() => {
    const nodeMap = new Map<string, ConceptNode>();
    for (const n of this.nodes()) {
      nodeMap.set(n.id, n);
    }

    const result: RenderEdge[] = [];
    for (const edge of this.edges()) {
      const from = nodeMap.get(edge.fromNodeId);
      const to = nodeMap.get(edge.toNodeId);
      if (!from || !to) {
        continue;
      }

      const fx = this.getNodeX(from);
      const fy = this.getNodeY(from);
      const tx = this.getNodeX(to);
      const ty = this.getNodeY(to);

      const dx = tx - fx;
      const dy = ty - fy;
      const dist = Math.hypot(dx, dy) || 1;
      const startPad = 42;
      const endPad = 48;

      const x1 = fx + (dx / dist) * Math.min(startPad, dist / 2);
      const y1 = fy + (dy / dist) * Math.min(startPad, dist / 2);
      const x2 = tx - (dx / dist) * Math.min(endPad, dist / 2);
      const y2 = ty - (dy / dist) * Math.min(endPad, dist / 2);

      result.push({
        edge,
        x1,
        y1,
        x2,
        y2,
        midX: (x1 + x2) / 2,
        midY: (y1 + y2) / 2,
        fromLabel: from.label,
        toLabel: to.label,
      });
    }

    return result;
  });

  private loadedLessonId: string | null = null;
  private dragState: {
    nodeId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['lessonId'] && this.lessonId && this.lessonId !== this.loadedLessonId) {
      this.loadedLessonId = this.lessonId;
      this.selectedNodeId.set(null);
      this.loadGraph();
    } else if (changes['refreshToken'] && this.refreshToken > 0 && this.lessonId) {
      this.loadGraph();
    }

    if (changes['pendingNodeDraft'] && this.pendingNodeDraft) {
      this.activeDraft.set(this.pendingNodeDraft);
      this.newNodeLabel.set(this.pendingNodeDraft.suggestedLabel);
      this.newNodeSummary.set(this.pendingNodeDraft.suggestedSummary);
      this.showNewNodeForm.set(true);
    }
  }

  loadGraph(): void {
    if (!this.lessonId) {
      return;
    }
    this.loading.set(true);
    this.errorMessage.set(null);

    this.graphApi.getLessonGraph(this.lessonId).subscribe({
      next: (graph) => {
        this.nodes.set(graph.nodes);
        this.edges.set(graph.edges);
        this.loading.set(false);
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo cargar la red conceptual.');
        this.loading.set(false);
      },
    });
  }

  openBlankNodeForm(): void {
    this.activeDraft.set(null);
    this.newNodeLabel.set('');
    this.newNodeSummary.set('');
    this.showNewNodeForm.set(true);
  }

  cancelNewNodeForm(): void {
    this.showNewNodeForm.set(false);
    this.activeDraft.set(null);
    this.draftConsumed.emit();
  }

  submitNewNode(): void {
    const label = this.newNodeLabel().trim();
    if (!label) {
      return;
    }

    const count = this.nodes().length;
    const defaultX = 140 + (count % 4) * 180;
    const defaultY = 90 + Math.floor(count / 4) * 120;
    const draft = this.activeDraft();

    this.saving.set(true);
    this.errorMessage.set(null);

    this.graphApi
      .createNode(this.lessonId, {
        label,
        summary: this.newNodeSummary().trim() || null,
        sourceBlockId: draft?.sourceBlockId ?? null,
        sourceAnnotationId: draft?.sourceAnnotationId ?? null,
        sourcePageNumber: draft?.sourcePageNumber ?? null,
        posX: defaultX,
        posY: Math.min(390, defaultY),
      })
      .subscribe({
        next: (created) => {
          this.nodes.set([...this.nodes(), created]);
          this.selectNode(created, false);
          this.showNewNodeForm.set(false);
          this.activeDraft.set(null);
          this.newNodeLabel.set('');
          this.newNodeSummary.set('');
          this.saving.set(false);
          this.draftConsumed.emit();
          this.mascot.onNodeCreated(created.label);
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo crear el nodo conceptual.');
          this.saving.set(false);
        },
      });
  }

  submitNewEdge(): void {
    const fromNodeId = this.edgeFromId();
    const toNodeId = this.edgeToId();
    if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) {
      return;
    }

    this.saving.set(true);
    this.errorMessage.set(null);

    this.graphApi
      .createEdge(this.lessonId, {
        fromNodeId,
        toNodeId,
        relationLabel: this.edgeRelation().trim() || null,
      })
      .subscribe({
        next: (created) => {
          this.edges.set([...this.edges(), created]);
          this.edgeRelation.set('');
          this.saving.set(false);
          this.mascot.onEdgeCreated();
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo crear la conexión.');
          this.saving.set(false);
        },
      });
  }

  onNodePointerDown(event: PointerEvent, node: ConceptNode): void {
    event.stopPropagation();
    const target = event.currentTarget as Element;
    target.setPointerCapture?.(event.pointerId);

    this.dragState = {
      nodeId: node.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origX: this.getNodeX(node),
      origY: this.getNodeY(node),
      moved: false,
    };
  }

  onSvgPointerMove(event: PointerEvent): void {
    if (!this.dragState || !this.svgRef) {
      return;
    }

    const svgEl = this.svgRef.nativeElement;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }

    const scaleX = 820 / rect.width;
    const scaleY = 440 / rect.height;
    const dx = (event.clientX - this.dragState.startClientX) * scaleX;
    const dy = (event.clientY - this.dragState.startClientY) * scaleY;

    if (Math.hypot(dx, dy) > 4) {
      this.dragState.moved = true;
    }

    if (!this.dragState.moved) {
      return;
    }

    const nextX = Math.round(Math.max(82, Math.min(738, this.dragState.origX + dx)));
    const nextY = Math.round(Math.max(36, Math.min(404, this.dragState.origY + dy)));
    const draggingId = this.dragState.nodeId;

    this.nodes.set(
      this.nodes().map((n) => (n.id === draggingId ? { ...n, posX: nextX, posY: nextY } : n)),
    );
  }

  onSvgPointerUp(): void {
    if (!this.dragState) {
      return;
    }

    const state = this.dragState;
    this.dragState = null;

    const node = this.nodes().find((n) => n.id === state.nodeId);
    if (!node) {
      return;
    }

    if (state.moved) {
      this.graphApi
        .updateNode(node.id, {
          posX: this.getNodeX(node),
          posY: this.getNodeY(node),
        })
        .subscribe({
          error: () => {
            this.errorMessage.set('No se pudo guardar la nueva posición del nodo.');
          },
        });
    } else {
      this.selectNode(node, true);
    }
  }

  selectNode(node: ConceptNode, triggerJump: boolean): void {
    this.selectedNodeId.set(node.id);
    this.editNodeLabel.set(node.label);
    this.editNodeSummary.set(node.summary ?? '');

    if (triggerJump && node.sourcePageNumber !== null) {
      this.emitJumpToPage(node);
    }
  }

  emitJumpToPage(node: ConceptNode): void {
    if (node.sourcePageNumber === null) {
      return;
    }
    this.jumpToPdfPage.emit({
      blockId: node.sourceBlockId,
      pageNumber: node.sourcePageNumber,
    });
  }

  saveSelectedNodeEdits(node: ConceptNode): void {
    const label = this.editNodeLabel().trim();
    if (!label) {
      return;
    }

    this.saving.set(true);
    this.graphApi
      .updateNode(node.id, {
        label,
        summary: this.editNodeSummary().trim() || null,
      })
      .subscribe({
        next: (updated) => {
          this.nodes.set(this.nodes().map((n) => (n.id === updated.id ? updated : n)));
          this.saving.set(false);
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo actualizar el nodo.');
          this.saving.set(false);
        },
      });
  }

  deleteNode(node: ConceptNode): void {
    this.graphApi.deleteNode(node.id).subscribe({
      next: () => {
        this.nodes.set(this.nodes().filter((n) => n.id !== node.id));
        this.edges.set(
          this.edges().filter((e) => e.fromNodeId !== node.id && e.toNodeId !== node.id),
        );
        if (this.selectedNodeId() === node.id) {
          this.selectedNodeId.set(null);
        }
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo eliminar el nodo.');
      },
    });
  }

  deleteEdge(edge: ConceptEdge): void {
    this.graphApi.deleteEdge(edge.id).subscribe({
      next: () => {
        this.edges.set(this.edges().filter((e) => e.id !== edge.id));
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo eliminar la conexión.');
      },
    });
  }

  getNodeX(node: ConceptNode): number {
    if (typeof node.posX === 'number' && Number.isFinite(node.posX)) {
      return node.posX;
    }
    const idx = this.nodes().findIndex((n) => n.id === node.id);
    return 140 + (Math.max(0, idx) % 4) * 180;
  }

  getNodeY(node: ConceptNode): number {
    if (typeof node.posY === 'number' && Number.isFinite(node.posY)) {
      return node.posY;
    }
    const idx = this.nodes().findIndex((n) => n.id === node.id);
    return 90 + Math.floor(Math.max(0, idx) / 4) * 120;
  }

  truncate(text: string, maxLen: number): string {
    return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
  }
}
