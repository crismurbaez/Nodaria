import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  effect,
  ElementRef,
  EventEmitter,
  HostListener,
  inject,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  signal,
  SimpleChanges,
  untracked,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import {
  ConceptEdge,
  ConceptEdgeStyle,
  ConceptNode,
  ConceptNodeShape,
  ConceptNodeStyle,
  EdgeCurveType,
  EdgeLineStyle,
  EdgeMarkerType,
  EdgePortSide,
} from '../../core/models/graph.model';
import { AnnotationApiService } from '../../core/services/annotation-api.service';
import { GraphApiService } from '../../core/services/graph-api.service';
import { MascotService } from '../../core/services/mascot.service';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import { NodariaToastService } from '../../core/services/nodaria-toast.service';
import {
  SelectionRibbonItem,
  SelectionToolbarState,
} from '../../core/services/selection-toolbar.service';
import {
  formatEndpointKindLabel,
  ResolvedRelationTarget,
  StudyLinkService,
} from '../../core/services/study-link.service';
import {
  renderFormattedNoteHtml,
  stripNoteFormatting,
} from '../../core/utils/note-format.util';
import { KeepInViewportDirective } from '../../shared/directives/keep-in-viewport.directive';
import { RichNoteEditorComponent } from '../../shared/rich-note-editor/rich-note-editor.component';
import {
  UndoHistoryDisplayItem,
  UndoSplitButtonComponent,
} from '../../shared/undo-split-button/undo-split-button.component';
import { SelectionRibbonComponent } from '../../shared/selection-ribbon/selection-ribbon.component';
import { NodeFromVideoRequest } from '../interactive-video/youtube-player.component';
import { formatTimestamp } from '../interactive-video/youtube.util';
import { NodeFromPdfRequest } from '../pdf-viewer/pdf-viewer.component';

export type PendingConceptDraft = NodeFromPdfRequest | NodeFromVideoRequest;

interface RenderEdge {
  edge: ConceptEdge;
  pathD: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  startHandleX: number;
  startHandleY: number;
  endHandleX: number;
  endHandleY: number;
  bendX: number;
  bendY: number;
  curveMidX: number;
  curveMidY: number;
  bendHandleX: number;
  bendHandleY: number;
  labelX: number;
  labelY: number;
  fromLabel: string;
  toLabel: string;
}

interface PendingConnectionDrag {
  fromNodeId: string;
  fromPort: EdgePortSide;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  hoverTargetId: string | null;
  hoverTargetPort: EdgePortSide;
}

interface EdgeEndpointDrag {
  edge: ConceptEdge;
  end: 'start' | 'end';
  curX: number;
  curY: number;
  hoverNodeId: string | null;
  hoverPort: EdgePortSide;
}

interface GraphContextMenuState {
  x: number;
  y: number;
  worldX: number;
  worldY: number;
  node: ConceptNode | null;
  edge: ConceptEdge | null;
}

interface InlineNodeEditorState {
  mode: 'create' | 'edit';
  editingNodeId: string | null;
  worldX: number;
  worldY: number;
  draft: PendingConceptDraft | null;
  labelHtml: string;
  summary: string;
  colorHex: string;
  shape: ConceptNodeShape;
  fontSize: 'sm' | 'md' | 'lg';
}

interface InlineEdgeLabelEditorState {
  edgeId: string;
  worldX: number;
  worldY: number;
  labelHtml: string;
}

type GraphUndoAction =
  | { kind: 'create_node'; nodeId: string; label: string }
  | { kind: 'update_node'; before: ConceptNode; label: string }
  | { kind: 'batch_move_nodes'; beforeNodes: ConceptNode[]; label: string }
  | { kind: 'delete_node'; node: ConceptNode; edges: ConceptEdge[]; label: string }
  | { kind: 'delete_nodes_batch'; nodes: ConceptNode[]; edges: ConceptEdge[]; label: string }
  | { kind: 'create_edge'; edgeId: string; label: string }
  | { kind: 'update_edge'; before: ConceptEdge; label: string }
  | { kind: 'delete_edge'; edge: ConceptEdge; label: string };

@Component({
  selector: 'app-concept-graph',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    KeepInViewportDirective,
    RichNoteEditorComponent,
    UndoSplitButtonComponent,
    SelectionRibbonComponent,
  ],
  template: `
    <section #graphSection class="graph-panel card">
      <header class="graph-header no-print">
        <div class="graph-title-wrap">
          <span class="badge badge-emerald">Red Conceptual</span>
          <h3>{{ sectionTitle }}</h3>
          <span class="graph-counts">{{ nodes().length }} conceptos · {{ edges().length }} conexiones</span>
        </div>

        <div class="graph-header-actions">
          <div class="graph-tool-group" role="group" aria-label="Herramienta del mapa">
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="canvasTool() === 'select' && !spacePanning()"
              (click)="canvasTool.set('select')"
              title="Arrastra en el fondo para seleccionar con un recuadro · Shift / Ctrl + clic selecciona varios conceptos"
            >
              ⬚ Seleccionar
            </button>
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="canvasTool() === 'pan' || spacePanning()"
              (click)="canvasTool.set('pan')"
              title="Desplazarse por el lienzo infinito con la mano (también puedes mantener Espacio + arrastrar o botón central)"
            >
              ✋ Mover
            </button>
          </div>

          <div class="graph-tool-group" role="group" aria-label="Zoom del mapa">
            <button type="button" class="btn btn-sm" (click)="adjustZoom(-0.15)" title="Alejar">
              −
            </button>
            <span class="graph-zoom-pct">{{ (zoom() * 100) | number: '1.0-0' }}%</span>
            <button type="button" class="btn btn-sm" (click)="adjustZoom(0.15)" title="Acercar">
              +
            </button>
            <button type="button" class="btn btn-sm" (click)="fitAllNodes()" title="Centrar todos los conceptos en pantalla">
              Centrar
            </button>
          </div>

          <button
            type="button"
            class="btn btn-sm"
            [class.btn-primary]="showNodeOrigins()"
            (click)="toggleNodeOrigins()"
            title="Mostrar u ocultar las etiquetas de página de origen (PDF · pág. X) en los conceptos"
          >
            {{ showNodeOrigins() ? 'Ocultar orígenes' : 'Mostrar orígenes' }}
          </button>

          <app-undo-split-button
            [items]="undoDisplayItems()"
            [busy]="undoBusy()"
            tooltip="Deshacer último cambio en el mapa (Ctrl+Z)"
            (undoOne)="undoLastGraphAction()"
            (undoItem)="undoGraphActionAt($event)"
            (undoAll)="undoAllGraphActions()"
          />

          <button
            type="button"
            class="btn btn-sm btn-emerald"
            (click)="openInlineCreateNode()"
          >
            + Nuevo concepto
          </button>
        </div>
      </header>

      <!-- Dedicated Fixed Contextual Bar for the Concept Graph section (zero layout shift!) -->
      <app-selection-ribbon
        [state]="graphContextRibbon()"
        emptyText="Haz clic en un concepto o conexión para ver aquí sus herramientas · Arrastra para selección múltiple · Doble clic va al origen"
      />

      <!-- Infinite Interactive SVG Canvas + In-Place Floating Editors -->
      <div
        #canvasWrapper
        class="svg-wrapper"
        [class.is-panning]="isPanningCanvas()"
        [class.is-marquee-dragging]="!!marqueeWorldRect()"
        [class.pan-cursor]="canvasTool() === 'pan' || spacePanning()"
      >
        <svg
          #graphSvg
          class="graph-svg"
          (pointerdown)="onCanvasPointerDown($event)"
          (pointermove)="onSvgPointerMove($event)"
          (pointerup)="onSvgPointerUp($event)"
          (pointerleave)="onSvgPointerUp($event)"
          (wheel)="onSvgWheel($event)"
          (contextmenu)="onCanvasContextMenu($event)"
        >
          <defs>
            <pattern
              id="nodaria-infinite-grid"
              [attr.x]="gridOffsetX()"
              [attr.y]="gridOffsetY()"
              [attr.width]="gridStep()"
              [attr.height]="gridStep()"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="1.5" cy="1.5" r="1.15" class="grid-dot"></circle>
            </pattern>

            <!-- Context-stroke markers inherit each edge's exact color automatically! -->
            <marker
              id="nodaria-m-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="context-stroke"></path>
            </marker>

            <marker
              id="nodaria-m-open-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="8"
              markerHeight="8"
              orient="auto-start-reverse"
            >
              <path
                d="M 1 1.5 L 9 5 L 1 8.5"
                fill="none"
                stroke="context-stroke"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              ></path>
            </marker>

            <marker
              id="nodaria-m-dot"
              viewBox="0 0 10 10"
              refX="5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
            >
              <circle cx="5" cy="5" r="3.6" fill="context-stroke"></circle>
            </marker>

            <marker
              id="nodaria-m-diamond"
              viewBox="0 0 12 12"
              refX="6"
              refY="6"
              markerWidth="8"
              markerHeight="8"
              orient="auto-start-reverse"
            >
              <path d="M 1 6 L 6 1.5 L 11 6 L 6 10.5 z" fill="context-stroke"></path>
            </marker>
          </defs>

          <rect
            class="canvas-bg-rect"
            x="0"
            y="0"
            width="100%"
            height="100%"
            fill="url(#nodaria-infinite-grid)"
          ></rect>

          <!-- Infinite World Viewport -->
          <g [attr.transform]="'translate(' + panX() + ',' + panY() + ') scale(' + zoom() + ')'">
            <!-- Edges -->
            @for (item of renderedEdges(); track item.edge.id) {
              @let eStyle = getEdgeStyle(item.edge);
              <g
                class="edge-group"
                [class.is-selected]="selectedEdgeId() === item.edge.id"
                [class.is-related]="isEdgeRelated(item.edge.id)"
                (pointerdown)="onEdgePointerDown($event, item.edge)"
                (click)="selectEdge(item.edge, $event)"
                (dblclick)="openInlineEdgeLabelEditor(item.edge, $event)"
                (contextmenu)="onEdgeContextMenu($event, item.edge)"
              >
                <path [attr.d]="item.pathD" class="edge-hit-path"></path>
                <path
                  [attr.d]="item.pathD"
                  class="edge-line"
                  [style.stroke]="eStyle.colorHex || null"
                  [attr.stroke-dasharray]="getLineDashArray(eStyle.lineStyle)"
                  [attr.marker-start]="markerUrl(eStyle.startMarker)"
                  [attr.marker-end]="markerUrl(eStyle.endMarker)"
                ></path>

                <!-- Draggable & Formatted Edge Label ALWAYS centered ON TOP of the connection path -->
                @if (item.edge.relationLabel || eStyle.labelHtml) {
                  <g
                    class="edge-label-group"
                    [attr.transform]="'translate(' + item.labelX + ',' + item.labelY + ')'"
                  >
                    <foreignObject x="-90" y="-20" width="180" height="40" class="edge-label-fo">
                      <div xmlns="http://www.w3.org/1999/xhtml" class="edge-label-center">
                        <div
                          class="edge-label-pill"
                          [class.is-selected]="selectedEdgeId() === item.edge.id"
                          [innerHTML]="formatEdgeLabelHtml(item.edge)"
                          (pointerdown)="onEdgeLabelPointerDown($event, item.edge)"
                          (dblclick)="openInlineEdgeLabelEditor(item.edge, $event)"
                        ></div>
                      </div>
                    </foreignObject>
                  </g>
                }
              </g>
            }

            <!-- Live Preview while dragging a new connection from a port -->
            @if (pendingConnection(); as conn) {
              <path
                [attr.d]="buildCurvePath(conn.startX, conn.startY, conn.curX, conn.curY, 'curved', 0, 0)"
                class="edge-preview-line"
                marker-end="url(#nodaria-m-arrow)"
              ></path>
            }

            <!-- Live Preview while re-attaching an existing edge tip -->
            @if (endpointDrag(); as epDrag) {
              @if (getEndpointDragCoords(epDrag); as coords) {
                <path
                  [attr.d]="buildCurvePath(coords.x1, coords.y1, coords.x2, coords.y2, 'curved', 0, 0)"
                  class="edge-preview-line"
                  marker-end="url(#nodaria-m-arrow)"
                ></path>
              }
            }

            <!-- Nodes (custom shapes, custom colors, custom sizes, rich formatted labels, 4 ports & resize handle!) -->
            @for (node of nodes(); track node.id) {
              @let nStyle = getNodeStyle(node);
              @let dims = getNodeDims(node);
              <g
                class="node-group"
                [class.is-selected]="selectedNodeId() === node.id || selectedNodeIds().has(node.id)"
                [class.is-related]="isNodeRelated(node.id)"
                [class.has-pdf-link]="node.sourcePageNumber !== null || isVideoNode(node)"
                [class.is-connect-target]="
                  pendingConnection()?.hoverTargetId === node.id ||
                  endpointDrag()?.hoverNodeId === node.id ||
                  (connectFromNodeId() !== null && connectFromNodeId() !== node.id)
                "
                [attr.transform]="'translate(' + getNodeX(node) + ',' + getNodeY(node) + ')'"
                (pointerdown)="onNodePointerDown($event, node)"
                (dblclick)="onNodeDblClick($event, node)"
                (contextmenu)="onNodeContextMenu($event, node)"
              >
                @switch (nStyle.shape) {
                  @case ('rect') {
                    <rect
                      [attr.x]="-dims.rx"
                      [attr.y]="-dims.ry"
                      [attr.width]="dims.w"
                      [attr.height]="dims.h"
                      rx="2"
                      class="node-shape"
                      [style.fill]="nStyle.colorHex || null"
                    ></rect>
                  }
                  @case ('pill') {
                    <rect
                      [attr.x]="-dims.rx"
                      [attr.y]="-dims.ry"
                      [attr.width]="dims.w"
                      [attr.height]="dims.h"
                      [attr.rx]="dims.ry"
                      class="node-shape"
                      [style.fill]="nStyle.colorHex || null"
                    ></rect>
                  }
                  @case ('ellipse') {
                    <ellipse
                      cx="0"
                      cy="0"
                      [attr.rx]="dims.rx"
                      [attr.ry]="dims.ry"
                      class="node-shape"
                      [style.fill]="nStyle.colorHex || null"
                    ></ellipse>
                  }
                  @case ('diamond') {
                    <polygon
                      [attr.points]="'0,' + (-dims.ry) + ' ' + dims.rx + ',0 0,' + dims.ry + ' ' + (-dims.rx) + ',0'"
                      class="node-shape"
                      [style.fill]="nStyle.colorHex || null"
                    ></polygon>
                  }
                  @case ('hexagon') {
                    <polygon
                      [attr.points]="getHexagonPoints(dims.rx, dims.ry)"
                      class="node-shape"
                      [style.fill]="nStyle.colorHex || null"
                    ></polygon>
                  }
                  @default {
                    <rect
                      [attr.x]="-dims.rx"
                      [attr.y]="-dims.ry"
                      [attr.width]="dims.w"
                      [attr.height]="dims.h"
                      rx="12"
                      class="node-shape"
                      [style.fill]="nStyle.colorHex || null"
                    ></rect>
                  }
                }

                <!-- Rich WYSIWYG label rendered directly inside the node -->
                <foreignObject
                  [attr.x]="-dims.rx + 12"
                  [attr.y]="-dims.ry + 6"
                  [attr.width]="Math.max(40, dims.w - 24)"
                  [attr.height]="Math.max(28, dims.h - 12)"
                  class="node-label-fo"
                >
                  <div
                    xmlns="http://www.w3.org/1999/xhtml"
                    class="node-label-box"
                    [class.has-custom-bg]="!!nStyle.colorHex"
                    [class.font-sm]="nStyle.fontSize === 'sm'"
                    [class.font-lg]="nStyle.fontSize === 'lg'"
                  >
                    <div
                      class="node-rich-title"
                      [innerHTML]="formatNodeLabelHtml(node)"
                    ></div>
                    @if (showNodeOrigins() && isVideoNode(node)) {
                      <div class="node-page-badge">
                        Video · {{ formatVideoTimestamp(node.styleJson?.sourceTimestampSec ?? 0) }}
                      </div>
                    } @else if (showNodeOrigins() && node.sourcePageNumber !== null) {
                      <div class="node-page-badge">PDF · pág. {{ node.sourcePageNumber }}</div>
                    }
                  </div>
                </foreignObject>

                <!-- 4 Connection Ports (drag from any port to connect) -->
                <circle
                  cx="0"
                  [attr.cy]="getPortOffset(node, 'top').y"
                  r="6"
                  class="node-port"
                  (pointerdown)="onPortPointerDown($event, node, 'top')"
                >
                  <title>Arrastra hacia otro concepto para conectar</title>
                </circle>
                <circle
                  [attr.cx]="getPortOffset(node, 'right').x"
                  cy="0"
                  r="6"
                  class="node-port"
                  (pointerdown)="onPortPointerDown($event, node, 'right')"
                >
                  <title>Arrastra hacia otro concepto para conectar</title>
                </circle>
                <circle
                  cx="0"
                  [attr.cy]="getPortOffset(node, 'bottom').y"
                  r="6"
                  class="node-port"
                  (pointerdown)="onPortPointerDown($event, node, 'bottom')"
                >
                  <title>Arrastra hacia otro concepto para conectar</title>
                </circle>
                <circle
                  [attr.cx]="getPortOffset(node, 'left').x"
                  cy="0"
                  r="6"
                  class="node-port"
                  (pointerdown)="onPortPointerDown($event, node, 'left')"
                >
                  <title>Arrastra hacia otro concepto para conectar</title>
                </circle>

                <!-- Bottom-right Corner Resize Handle for any node! -->
                <rect
                  [attr.x]="dims.rx - 7"
                  [attr.y]="dims.ry - 7"
                  width="11"
                  height="11"
                  rx="2.5"
                  class="node-resize-handle"
                  (pointerdown)="onNodeResizePointerDown($event, node)"
                >
                  <title>Arrastra para cambiar el tamaño de este concepto</title>
                </rect>
              </g>
            }

            <!-- TOPMOST LAYER: Draggable Endpoint Tips & Bend Handle rendered ABOVE all nodes! -->
            @if (selectedRenderedEdge(); as selItem) {
              <g class="selected-edge-handles-layer">
                <circle
                  [attr.cx]="selItem.startHandleX"
                  [attr.cy]="selItem.startHandleY"
                  r="8.5"
                  class="edge-tip-handle is-start"
                  (pointerdown)="onEdgeTipPointerDown($event, selItem.edge, 'start')"
                >
                  <title>Arrastra esta punta para mover el inicio a otro lado o a otro concepto</title>
                </circle>
                <circle
                  [attr.cx]="selItem.endHandleX"
                  [attr.cy]="selItem.endHandleY"
                  r="8.5"
                  class="edge-tip-handle is-end"
                  (pointerdown)="onEdgeTipPointerDown($event, selItem.edge, 'end')"
                >
                  <title>Arrastra esta punta para mover el destino a otro lado o a otro concepto</title>
                </circle>
                <line
                  [attr.x1]="selItem.curveMidX"
                  [attr.y1]="selItem.curveMidY"
                  [attr.x2]="selItem.bendHandleX"
                  [attr.y2]="selItem.bendHandleY"
                  class="edge-bend-stem"
                />
                <rect
                  [attr.x]="selItem.bendHandleX - 6.5"
                  [attr.y]="selItem.bendHandleY - 6.5"
                  width="13"
                  height="13"
                  rx="2.5"
                  [attr.transform]="'rotate(45 ' + selItem.bendHandleX + ' ' + selItem.bendHandleY + ')'"
                  class="edge-bend-handle"
                  (pointerdown)="onEdgeBendPointerDown($event, selItem.edge)"
                >
                  <title>Arrastra esta manija para curvar o doblar la conexión</title>
                </rect>
              </g>
            }

            <!-- Rubber-band Marquee Selection Rectangle in World Space -->
            @if (marqueeWorldRect(); as mr) {
              <rect
                class="graph-marquee-rect"
                [attr.x]="mr.x"
                [attr.y]="mr.y"
                [attr.width]="mr.w"
                [attr.height]="mr.h"
              ></rect>
            }
          </g>
        </svg>

        <!-- Floating Edge Style Popover positioned RIGHT NEAR the Selected Connection (always visible in viewport!) -->
        @if (showEdgeStylePopover() && selectedRenderedEdge(); as selItem) {
          @let selEdge = selItem.edge;
          @let eStyle = getEdgeStyle(selEdge);
          @let popPos = worldToViewportPos(selItem.bendX, selItem.bendY - 75, 350, 210);
          <div
            class="inline-edge-style-popover card no-print"
            [appKeepInViewport]="popPos.x + ',' + popPos.y + ',' + selEdge.id"
            [style.left.px]="popPos.x"
            [style.top.px]="popPos.y"
            (pointerdown)="$event.stopPropagation()"
            (click)="$event.stopPropagation()"
          >
            <div class="inline-editor-header">
              <strong>Formato de conexión</strong>
              <button
                type="button"
                class="inline-close-btn"
                (click)="showEdgeStylePopover.set(false)"
                title="Cerrar ventana"
              >
                ×
              </button>
            </div>

            <div class="edge-pop-row">
              <div class="edge-bar-group">
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="eStyle.curveType === 'curved'"
                  (click)="updateEdgeStyle(selEdge, { curveType: 'curved' })"
                >
                  Curva
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="eStyle.curveType === 'straight'"
                  (click)="updateEdgeStyle(selEdge, { curveType: 'straight' })"
                >
                  Recta
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="eStyle.curveType === 'orthogonal'"
                  (click)="updateEdgeStyle(selEdge, { curveType: 'orthogonal' })"
                >
                  Codo
                </button>
              </div>

              <div class="edge-bar-group">
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="eStyle.lineStyle === 'solid'"
                  (click)="updateEdgeStyle(selEdge, { lineStyle: 'solid' })"
                >
                  Llena
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="eStyle.lineStyle === 'dashed'"
                  (click)="updateEdgeStyle(selEdge, { lineStyle: 'dashed' })"
                >
                  Guiones
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="eStyle.lineStyle === 'dotted'"
                  (click)="updateEdgeStyle(selEdge, { lineStyle: 'dotted' })"
                >
                  Punteada
                </button>
              </div>
            </div>

            <div class="edge-pop-row">
              <label class="edge-select-wrap">
                <span>Inicio:</span>
                <select
                  class="select edge-mini-select"
                  [ngModel]="eStyle.startMarker"
                  (ngModelChange)="updateEdgeStyle(selEdge, { startMarker: $event })"
                >
                  <option value="none">Ninguna</option>
                  <option value="arrow">Flecha</option>
                  <option value="open_arrow">Flecha abierta</option>
                  <option value="dot">Círculo</option>
                  <option value="diamond">Rombo</option>
                </select>
              </label>

              <label class="edge-select-wrap">
                <span>Fin:</span>
                <select
                  class="select edge-mini-select"
                  [ngModel]="eStyle.endMarker"
                  (ngModelChange)="updateEdgeStyle(selEdge, { endMarker: $event })"
                >
                  <option value="arrow">Flecha</option>
                  <option value="open_arrow">Flecha abierta</option>
                  <option value="dot">Círculo</option>
                  <option value="diamond">Rombo</option>
                  <option value="none">Ninguna</option>
                </select>
              </label>
            </div>

            <div class="edge-pop-row">
              <div class="edge-bar-group">
                @for (c of edgeColors; track c) {
                  <button
                    type="button"
                    class="color-dot-sm"
                    [style.backgroundColor]="c"
                    [class.active]="(eStyle.colorHex || '') === c"
                    (click)="updateEdgeStyle(selEdge, { colorHex: c })"
                    [title]="'Color de conexión'"
                  ></button>
                }
              </div>

              <div class="edge-bar-group">
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="reverseEdgeDirection(selEdge)"
                  title="Intercambiar puntas"
                >
                  ⇄ Invertir
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="openInlineEdgeLabelEditor(selEdge)"
                >
                  Etiqueta
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-danger"
                  (click)="deleteEdge(selEdge)"
                >
                  Eliminar
                </button>
              </div>
            </div>
          </div>
        }

        <!-- In-Place Floating WYSIWYG Node Creator / Editor (viewport-clamped so it is NEVER cut off!) -->
        @if (inlineNodeEditor(); as editor) {
          @let pos = worldToViewportPos(editor.worldX, editor.worldY, 340, 480);
          <div
            class="inline-canvas-editor card no-print"
            [appKeepInViewport]="pos.x + ',' + pos.y + ',' + editor.mode + ',' + !!duplicateConflict()"
            [style.left.px]="pos.x"
            [style.top.px]="pos.y"
            (pointerdown)="$event.stopPropagation()"
            (click)="$event.stopPropagation()"
          >
            <div class="inline-editor-header">
              <strong>
                {{
                  editor.mode === 'create'
                    ? editor.draft
                      ? isVideoDraft(editor.draft)
                        ? 'Nuevo concepto (video ' + formatVideoTimestamp(editor.draft.sourceTimestampSec) + ')'
                        : 'Nuevo concepto (pág. ' + editor.draft.sourcePageNumber + ')'
                      : 'Nuevo concepto en el mapa'
                    : 'Editar concepto'
                }}
              </strong>
              <button type="button" class="inline-close-btn" (click)="closeInlineNodeEditor()">
                ×
              </button>
            </div>

            <!-- Live visual preview mimicking how the node will look! -->
            <div
              class="node-live-preview"
              [class]="'node-live-preview shape-' + editor.shape"
              [class.has-custom-bg]="!!editor.colorHex"
              [class.font-sm]="editor.fontSize === 'sm'"
              [class.font-lg]="editor.fontSize === 'lg'"
              [style.backgroundColor]="editor.colorHex || null"
            >
              <div
                class="preview-text"
                [innerHTML]="formatHtmlPreview(editor.labelHtml, 'Vista previa del concepto')"
              ></div>
            </div>

            <!-- Duplicate Conflict Notice inside the inline editor -->
            @if (duplicateConflict(); as conflict) {
              <div class="inline-dup-alert">
                <span>Ya existe <strong>“{{ conflict.existingNode.label }}”</strong>.</span>
                <div class="inline-dup-actions">
                  <button
                    type="button"
                    class="btn btn-sm btn-primary"
                    (click)="goToExistingDuplicate(conflict.existingNode)"
                  >
                    Ir al existente
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm btn-emerald"
                    (click)="saveInlineNodeEditor(true)"
                  >
                    Crear duplicado
                  </button>
                </div>
              </div>
            }

            <!-- Node Color & Shape Pickers -->
            <div class="node-style-controls">
              <div class="style-palette-row">
                <span class="style-mini-label">Color:</span>
                <button
                  type="button"
                  class="color-dot-sm is-default-dot"
                  [class.active]="!editor.colorHex"
                  (click)="patchInlineNodeEditor({ colorHex: '' })"
                  title="Color por defecto del tema"
                ></button>
                @for (color of nodeColors; track color) {
                  <button
                    type="button"
                    class="color-dot-sm"
                    [style.backgroundColor]="color"
                    [class.active]="editor.colorHex === color"
                    (click)="patchInlineNodeEditor({ colorHex: color })"
                  ></button>
                }
              </div>

              <div class="style-shapes-row">
                <span class="style-mini-label">Forma:</span>
                @for (sh of nodeShapes; track sh.id) {
                  <button
                    type="button"
                    class="shape-btn"
                    [class.active]="editor.shape === sh.id"
                    (click)="patchInlineNodeEditor({ shape: sh.id })"
                    [title]="sh.label"
                  >
                    {{ sh.icon }}
                  </button>
                }
              </div>
            </div>

            <!-- WYSIWYG Rich Editor for the Node Title (ONLY shown on the node in the graph!) -->
            <label class="inline-field-label">
              Texto del nodo <span class="inline-field-hint">(solo visible en el mapa)</span>
            </label>
            <app-rich-note-editor
              [value]="editor.labelHtml"
              [fontSize]="editor.fontSize"
              [showList]="false"
              [singleLine]="true"
              [compact]="true"
              placeholder="Escribe el texto que mostrará el nodo…"
              (valueChange)="patchInlineNodeEditor({ labelHtml: $event }); duplicateConflict.set(null)"
              (fontSizeChange)="patchInlineNodeEditor({ fontSize: $event })"
              (commit)="saveInlineNodeEditor(false)"
              (cancel)="closeInlineNodeEditor()"
            />

            <label class="inline-field-label">
              @if (isEditorLinkedToPdf(editor)) {
                Texto vinculado al PDF y anotaciones
              } @else {
                Nota o resumen breve (opcional)
              }
            </label>
            <textarea
              class="textarea inline-summary-input"
              rows="2"
              [placeholder]="
                isEditorLinkedToPdf(editor)
                  ? 'Texto de la nota o texto libre vinculado en el PDF…'
                  : 'Nota o resumen breve (opcional)'
              "
              [ngModel]="editor.summary"
              (ngModelChange)="patchInlineNodeEditor({ summary: $event })"
            ></textarea>

            <div class="inline-editor-footer">
              <button type="button" class="btn btn-sm" (click)="closeInlineNodeEditor()">
                Cancelar
              </button>
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                [disabled]="saving() || !hasPlainText(editor.labelHtml)"
                (click)="saveInlineNodeEditor(false)"
              >
                {{ editor.mode === 'create' ? 'Crear concepto' : 'Guardar cambios' }}
              </button>
            </div>
          </div>
        }

        <!-- In-Place Floating WYSIWYG Edge Label Editor (viewport-clamped!) -->
        @if (inlineEdgeEditor(); as edgeEd) {
          @let pos = worldToViewportPos(edgeEd.worldX, edgeEd.worldY, 280, 175);
          <div
            class="inline-edge-editor card no-print"
            [appKeepInViewport]="pos.x + ',' + pos.y + ',' + edgeEd.edgeId"
            [style.left.px]="pos.x"
            [style.top.px]="pos.y"
            (pointerdown)="$event.stopPropagation()"
            (click)="$event.stopPropagation()"
          >
            <div class="inline-editor-header">
              <strong>Etiqueta de la relación</strong>
              <button type="button" class="inline-close-btn" (click)="inlineEdgeEditor.set(null)">
                ×
              </button>
            </div>
            <app-rich-note-editor
              [value]="edgeEd.labelHtml"
              [showList]="false"
              [showFontSize]="false"
              [singleLine]="true"
              [compact]="true"
              placeholder="Ej. usa, depende de, optimiza…"
              (valueChange)="patchInlineEdgeEditor($event)"
              (commit)="saveInlineEdgeLabel()"
              (cancel)="inlineEdgeEditor.set(null)"
            />
            <div class="inline-editor-footer">
              <button type="button" class="btn btn-sm" (click)="inlineEdgeEditor.set(null)">
                Cancelar
              </button>
              <button
                type="button"
                class="btn btn-sm btn-primary"
                [disabled]="saving()"
                (click)="saveInlineEdgeLabel()"
              >
                Guardar
              </button>
            </div>
          </div>
        }

        @if (nodes().length === 0 && !loading() && !inlineNodeEditor()) {
          <div class="graph-empty-overlay">
            <p>
              Todavía no hay conceptos en este mapa. Selecciona texto en el PDF y pulsa
              <strong>+ Nodo conceptual</strong>, o haz clic derecho aquí para crear uno.
            </p>
          </div>
        }
      </div>

      <!-- Context Menu (Right-click on Node, Edge, or Empty Canvas) -->
      @if (contextMenu(); as menu) {
        <div
          class="graph-context-menu no-print"
          [appKeepInViewport]="menu.x + ',' + menu.y + ',' + (menu.node?.id || menu.edge?.id || 'canvas')"
          [style.left.px]="menu.x"
          [style.top.px]="menu.y"
          (click)="$event.stopPropagation()"
          (contextmenu)="$event.preventDefault()"
        >
          @if (menu.node; as n) {
            <div class="ctx-header">
              <strong>{{ truncate(n.label, 28) }}</strong>
            </div>
            <button type="button" class="ctx-item" (click)="openInlineEditNode(n); closeContextMenu()">
              Editar concepto, color y forma
            </button>
            @if (isVideoNode(n)) {
              <button type="button" class="ctx-item" (click)="emitJumpToVideo(n); closeContextMenu()">
                Ir al momento del video ({{ formatVideoTimestamp(n.styleJson?.sourceTimestampSec ?? 0) }})
              </button>
            } @else if (n.sourcePageNumber !== null) {
              <button type="button" class="ctx-item" (click)="emitJumpToPage(n); closeContextMenu()">
                Ir al origen en el PDF (p. {{ n.sourcePageNumber }})
              </button>
            }
            <button type="button" class="ctx-item" (click)="startClickConnectMode(n); closeContextMenu()">
              Conectar con otro concepto…
            </button>
            <button type="button" class="ctx-item" (click)="relateNodeToMedia(n); closeContextMenu()">
              🔗 Relacionar con PDF o video…
            </button>

            @if (getResolvedRelationsForNode(n); as relTargets) {
              @if (relTargets.length > 0) {
                <div class="ctx-divider"></div>
                <div style="font-size:0.74rem;color:var(--text-muted);padding:0.15rem 0.45rem;">
                  Ir a relación ({{ relTargets.length }}):
                </div>
                @for (rt of relTargets; track $index) {
                  <div style="display:flex;align-items:center;gap:0.25rem;">
                    <button
                      type="button"
                      class="ctx-item"
                      style="flex:1;"
                      (click)="studyLink.navigateToTarget(rt); closeContextMenu()"
                    >
                      {{ formatRelationTargetLabel(rt) }}
                    </button>
                    @if (rt.relationId) {
                      <button
                        type="button"
                        class="btn btn-sm"
                        title="Quitar relación"
                        (click)="studyLink.removeRelation(rt.relationId); closeContextMenu()"
                      >
                        ×
                      </button>
                    }
                  </div>
                }
              }
            }
            <button type="button" class="ctx-item" (click)="duplicateNode(n); closeContextMenu()">
              Duplicar concepto
            </button>
            <div class="ctx-divider"></div>
            @if (selectedNodeIds().size > 1 && selectedNodeIds().has(n.id)) {
              <button
                type="button"
                class="ctx-item ctx-danger"
                (click)="requestDeleteSelectedNodes(); closeContextMenu()"
              >
                Eliminar {{ selectedNodeIds().size }} conceptos seleccionados
              </button>
            } @else {
              <button type="button" class="ctx-item ctx-danger" (click)="requestDeleteNode(n); closeContextMenu()">
                Eliminar concepto
              </button>
            }
          } @else if (menu.edge) {
            @let e = menu.edge!;
            <div class="ctx-header">
              <strong>Conexión</strong>
            </div>
            <button type="button" class="ctx-item" (click)="showEdgeStylePopover.set(true); closeContextMenu()">
              Formato de conexión y puntas
            </button>
            <button type="button" class="ctx-item" (click)="openInlineEdgeLabelEditor(e); closeContextMenu()">
              Editar etiqueta de relación
            </button>
            <button type="button" class="ctx-item" (click)="reverseEdgeDirection(e); closeContextMenu()">
              ⇄ Invertir dirección
            </button>
            <button type="button" class="ctx-item" (click)="resetEdgeShape(e); closeContextMenu()">
              Restablecer curvatura y posición
            </button>
            <div class="ctx-divider"></div>
            <button type="button" class="ctx-item ctx-danger" (click)="deleteEdge(e); closeContextMenu()">
              Eliminar conexión
            </button>
          } @else {
            <button
              type="button"
              class="ctx-item"
              (click)="openInlineCreateNodeAt(menu.worldX, menu.worldY); closeContextMenu()"
            >
              + Crear concepto aquí
            </button>
            <button type="button" class="ctx-item" (click)="fitAllNodes(); closeContextMenu()">
              Centrar todo el mapa
            </button>
          }
        </div>
      }
    </section>
  `,
  styleUrl: './concept-graph.component.css',
})
export class ConceptGraphComponent implements OnChanges {
  private readonly graphApi = inject(GraphApiService);
  private readonly annotationApi = inject(AnnotationApiService);
  private readonly mascot = inject(MascotService);
  private readonly dialog = inject(NodariaDialogService);
  private readonly toast = inject(NodariaToastService);
  private readonly sanitizer = inject(DomSanitizer);
  readonly studyLink = inject(StudyLinkService);

  @Input({ required: true }) lessonId!: string;
  @Input() sectionTitle = 'Mapa de conceptos';
  @Input() pendingNodeDraft: PendingConceptDraft | null = null;
  @Input() refreshToken = 0;

  @Output() draftConsumed = new EventEmitter<void>();
  @Output() jumpToPdfPage = new EventEmitter<{
    blockId: string | null;
    pageNumber: number;
    annotationId: string | null;
    nodeId: string;
  }>();

  @ViewChild('graphSection') sectionRef?: ElementRef<HTMLElement>;
  @ViewChild('graphSvg') svgRef?: ElementRef<SVGSVGElement>;
  @ViewChild('canvasWrapper') wrapperRef?: ElementRef<HTMLDivElement>;

  readonly nodeColors = [
    '#FEF08A',
    '#BFDBFE',
    '#BBF7D0',
    '#FBCFE8',
    '#FED7AA',
    '#DDD6FE',
    '#E2E8F0',
  ];

  readonly edgeColors = [
    '#64748B',
    '#2563EB',
    '#059669',
    '#DC2626',
    '#EA580C',
    '#7C3AED',
  ];

  readonly nodeShapes: Array<{ id: ConceptNodeShape; label: string; icon: string }> = [
    { id: 'rounded', label: 'Redondeado', icon: '▢' },
    { id: 'rect', label: 'Rectángulo', icon: '▭' },
    { id: 'pill', label: 'Cápsula', icon: '⬭' },
    { id: 'ellipse', label: 'Óvalo', icon: '◯' },
    { id: 'diamond', label: 'Rombo', icon: '◇' },
    { id: 'hexagon', label: 'Hexágono', icon: '⬡' },
  ];

  readonly Math = Math;

  readonly nodes = signal<ConceptNode[]>([]);
  readonly edges = signal<ConceptEdge[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly undoStack = signal<GraphUndoAction[]>([]);
  readonly undoBusy = signal(false);

  readonly undoDisplayItems = computed<UndoHistoryDisplayItem[]>(() =>
    this.undoStack().map((action) => ({
      label: action.label,
      detail: this.formatGraphUndoDetail(action),
    })),
  );
  readonly errorMessage = signal<string | null>(null);

  // Infinite Canvas Viewport state
  readonly panX = signal(40);
  readonly panY = signal(30);
  readonly zoom = signal(1.0);
  readonly canvasTool = signal<'select' | 'pan'>('select');
  readonly spacePanning = signal(false);
  readonly isPanningCanvas = signal(false);

  readonly gridStep = computed(() => Math.max(12, 24 * this.zoom()));
  readonly gridOffsetX = computed(
    () => ((this.panX() % this.gridStep()) + this.gridStep()) % this.gridStep(),
  );
  readonly gridOffsetY = computed(
    () => ((this.panY() % this.gridStep()) + this.gridStep()) % this.gridStep(),
  );

  // Selection & In-Place Editors
  readonly selectedNodeId = signal<string | null>(null);
  readonly selectedNodeIds = signal<Set<string>>(new Set());
  readonly marqueeWorldRect = signal<{ x: number; y: number; w: number; h: number } | null>(null);
  readonly selectedEdgeId = signal<string | null>(null);
  readonly showEdgeStylePopover = signal(false);
  readonly showNodeOrigins = signal<boolean>(this.readShowOriginsPref());
  readonly inlineNodeEditor = signal<InlineNodeEditorState | null>(null);
  readonly inlineEdgeEditor = signal<InlineEdgeLabelEditorState | null>(null);
  readonly duplicateConflict = signal<{ existingNode: ConceptNode } | null>(null);

  readonly pendingConnection = signal<PendingConnectionDrag | null>(null);
  readonly endpointDrag = signal<EdgeEndpointDrag | null>(null);
  readonly connectFromNodeId = signal<string | null>(null);
  readonly contextMenu = signal<GraphContextMenuState | null>(null);

  readonly selectedNode = computed(() => {
    const id = this.selectedNodeId();
    return id ? (this.nodes().find((n) => n.id === id) ?? null) : null;
  });

  readonly selectedEdge = computed(() => {
    const id = this.selectedEdgeId();
    return id ? (this.edges().find((e) => e.id === id) ?? null) : null;
  });

  readonly graphContextRibbon = computed<SelectionToolbarState | null>(() => {
    const sourceId = `graph:${this.lessonId || 'active'}`;

    if (this.connectFromNodeId()) {
      return {
        sourceId,
        badge: 'Modo conexión',
        hideClear: true,
        items: [
          {
            kind: 'hint',
            id: 'graph-connect-hint',
            text: 'Haz clic sobre el concepto destino para conectar (Esc cancela)',
          },
          {
            kind: 'button',
            id: 'graph-connect-cancel',
            label: 'Cancelar',
            onClick: () => this.connectFromNodeId.set(null),
          },
        ],
      };
    }

    const multiIds = this.selectedNodeIds();
    if (multiIds.size > 1) {
      const count = multiIds.size;
      return {
        sourceId,
        badge: `${count} conceptos`,
        items: [
          {
            kind: 'hint',
            id: 'graph-bulk-hint',
            text: 'Arrastra cualquiera para moverlos juntos',
          },
          {
            kind: 'button',
            id: 'graph-bulk-delete',
            label: `Eliminar (${count})`,
            danger: true,
            onClick: () => void this.requestDeleteSelectedNodes(),
          },
        ],
        onClear: () => this.clearNodeSelection(),
      };
    }

    const selNode = this.selectedNode();
    if (selNode) {
      const curColor = selNode.styleJson?.colorHex ?? '#E2E8F0';
      const curShape = selNode.styleJson?.shape ?? 'rounded';
      const items: SelectionRibbonItem[] = [
        {
          kind: 'color-dots',
          id: 'node-color',
          colors: this.nodeColors,
          activeColor: curColor,
          onSelect: (c) => {
            if (c) this.updateNodeStyleDirect(selNode, { colorHex: c });
          },
        },
        {
          kind: 'segmented',
          id: 'node-shape',
          label: 'Forma:',
          options: this.nodeShapes.map((sh) => ({
            label: sh.icon,
            title: sh.label,
            active: curShape === sh.id,
            onClick: () => this.updateNodeStyleDirect(selNode, { shape: sh.id }),
          })),
        },
        { kind: 'divider', id: 'node-div-1' },
        {
          kind: 'button',
          id: 'node-edit',
          label: 'Editar',
          onClick: () => this.openInlineEditNode(selNode),
        },
        {
          kind: 'button',
          id: 'node-connect',
          label: 'Conectar',
          onClick: () => this.startClickConnectMode(selNode),
        },
        {
          kind: 'button',
          id: 'node-relate',
          label: 'Relacionar',
          onClick: () => this.relateNodeToMedia(selNode),
        },
        {
          kind: 'button',
          id: 'node-dup',
          label: 'Duplicar',
          onClick: () => this.duplicateNode(selNode),
        },
      ];

      if (this.isVideoNode(selNode)) {
        items.push({
          kind: 'button',
          id: 'node-origin-vid',
          label: `Ir al video (${this.formatVideoTimestamp(selNode.styleJson?.sourceTimestampSec ?? 0)})`,
          primary: true,
          onClick: () => this.emitJumpToVideo(selNode),
        });
      } else if (selNode.sourcePageNumber !== null) {
        items.push({
          kind: 'button',
          id: 'node-origin-pdf',
          label: `Ir al PDF (p. ${selNode.sourcePageNumber})`,
          primary: true,
          onClick: () => this.emitJumpToPage(selNode),
        });
      }

      items.push({ kind: 'divider', id: 'node-div-2' });
      items.push({
        kind: 'button',
        id: 'node-delete',
        label: 'Eliminar',
        danger: true,
        onClick: () => void this.requestDeleteNode(selNode),
      });

      return {
        sourceId,
        badge: `Concepto · ${this.truncate(selNode.label, 24)}`,
        badgeColor: curColor,
        items,
        onClear: () => this.clearNodeSelection(),
      };
    }

    const selEdge = this.selectedEdge();
    if (selEdge) {
      const eStyle = this.getEdgeStyle(selEdge);
      const items: SelectionRibbonItem[] = [
        {
          kind: 'color-dots',
          id: 'edge-color',
          colors: this.edgeColors,
          activeColor: eStyle.colorHex ?? '#64748B',
          onSelect: (c) => {
            if (c) this.updateEdgeStyle(selEdge, { colorHex: c });
          },
        },
        {
          kind: 'segmented',
          id: 'edge-curve',
          options: [
            {
              label: 'Curva',
              active: eStyle.curveType === 'curved',
              onClick: () => this.updateEdgeStyle(selEdge, { curveType: 'curved' }),
            },
            {
              label: 'Recta',
              active: eStyle.curveType === 'straight',
              onClick: () => this.updateEdgeStyle(selEdge, { curveType: 'straight' }),
            },
            {
              label: 'Codo',
              active: eStyle.curveType === 'orthogonal',
              onClick: () => this.updateEdgeStyle(selEdge, { curveType: 'orthogonal' }),
            },
          ],
        },
        {
          kind: 'segmented',
          id: 'edge-line',
          options: [
            {
              label: 'Llena',
              active: eStyle.lineStyle === 'solid',
              onClick: () => this.updateEdgeStyle(selEdge, { lineStyle: 'solid' }),
            },
            {
              label: 'Guiones',
              active: eStyle.lineStyle === 'dashed',
              onClick: () => this.updateEdgeStyle(selEdge, { lineStyle: 'dashed' }),
            },
            {
              label: 'Punteada',
              active: eStyle.lineStyle === 'dotted',
              onClick: () => this.updateEdgeStyle(selEdge, { lineStyle: 'dotted' }),
            },
          ],
        },
        {
          kind: 'segmented',
          id: 'edge-tips',
          label: 'Puntas:',
          options: [
            {
              label: '—',
              title: 'Sin puntas',
              active: eStyle.startMarker === 'none' && eStyle.endMarker === 'none',
              onClick: () =>
                this.updateEdgeStyle(selEdge, { startMarker: 'none', endMarker: 'none' }),
            },
            {
              label: '→',
              title: 'Flecha al final',
              active: eStyle.startMarker === 'none' && eStyle.endMarker !== 'none',
              onClick: () =>
                this.updateEdgeStyle(selEdge, { startMarker: 'none', endMarker: 'arrow' }),
            },
            {
              label: '←',
              title: 'Flecha al inicio',
              active: eStyle.startMarker !== 'none' && eStyle.endMarker === 'none',
              onClick: () =>
                this.updateEdgeStyle(selEdge, { startMarker: 'arrow', endMarker: 'none' }),
            },
            {
              label: '↔',
              title: 'Flecha en ambos extremos',
              active: eStyle.startMarker !== 'none' && eStyle.endMarker !== 'none',
              onClick: () =>
                this.updateEdgeStyle(selEdge, { startMarker: 'arrow', endMarker: 'arrow' }),
            },
          ],
        },
        { kind: 'divider', id: 'edge-div-1' },
        {
          kind: 'button',
          id: 'edge-label',
          label: 'Etiqueta',
          onClick: () => this.openInlineEdgeLabelEditor(selEdge),
        },
        {
          kind: 'button',
          id: 'edge-reverse',
          label: '⇄ Invertir',
          onClick: () => this.reverseEdgeDirection(selEdge),
        },
        {
          kind: 'button',
          id: 'edge-more-style',
          label: 'Más estilo',
          onClick: () => this.showEdgeStylePopover.set(!this.showEdgeStylePopover()),
        },
        { kind: 'divider', id: 'edge-div-2' },
        {
          kind: 'button',
          id: 'edge-delete',
          label: 'Eliminar',
          danger: true,
          onClick: () => this.deleteEdge(selEdge),
        },
      ];

      return {
        sourceId,
        badge: selEdge.relationLabel ? `Conexión · ${selEdge.relationLabel}` : 'Conexión',
        badgeColor: eStyle.colorHex ?? '#64748B',
        items,
        onClear: () => {
          this.selectedEdgeId.set(null);
          this.showEdgeStylePopover.set(false);
        },
      };
    }

    if (this.canvasTool() === 'pan' || this.spacePanning()) {
      return {
        sourceId,
        badge: 'Mover mapa',
        hideClear: true,
        items: [
          {
            kind: 'hint',
            id: 'graph-pan-hint',
            text: 'Arrastra el lienzo para desplazarte · Ctrl + rueda para zoom',
          },
          {
            kind: 'button',
            id: 'graph-pan-done',
            label: 'Volver a Seleccionar',
            onClick: () => this.canvasTool.set('select'),
          },
        ],
      };
    }

    return null;
  });

  readonly selectedRenderedEdge = computed(() => {
    const id = this.selectedEdgeId();
    return id ? (this.renderedEdges().find((r) => r.edge.id === id) ?? null) : null;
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
      if (!from || !to) continue;

      const style = this.getEdgeStyle(edge);
      const { x1, y1, x2, y2 } = this.computeEdgeEndpoints(from, to, style);
      const bendOffsetX = style.controlOffsetX ?? 0;
      const bendOffsetY = style.controlOffsetY ?? 0;
      const curveType = style.curveType ?? 'curved';
      const pathD = this.buildCurvePath(
        x1,
        y1,
        x2,
        y2,
        curveType,
        bendOffsetX,
        bendOffsetY,
      );

      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const bendX = midX + bendOffsetX;
      const bendY = midY + bendOffsetY;

      // Label is ALWAYS mathematically glued onto the connection path at parameter labelT ∈ [0.15, 0.85]
      const labelT = Math.max(0.15, Math.min(0.85, style.labelT ?? 0.5));
      const labelPt = this.pointOnEdgePath(
        x1,
        y1,
        x2,
        y2,
        curveType,
        bendOffsetX,
        bendOffsetY,
        labelT,
      );

      // Compute midpoint on the actual rendered curve and separate the bend handle clearly from the label pill!
      const curveMidPt = this.pointOnEdgePath(
        x1,
        y1,
        x2,
        y2,
        curveType,
        bendOffsetX,
        bendOffsetY,
        0.5,
      );
      const edgeDx = x2 - x1;
      const edgeDy = y2 - y1;
      const edgeLen = Math.hypot(edgeDx, edgeDy) || 1;
      // Unit normal pointing cleanly upward/outward so the bend handle never collides with label text
      let nx = -edgeDy / edgeLen;
      let ny = edgeDx / edgeLen;
      if (ny > 0.2) {
        nx = -nx;
        ny = -ny;
      }
      const hasLabel = Boolean(edge.relationLabel || style.labelHtml);
      const nearLabel = Math.hypot(curveMidPt.x - labelPt.x, curveMidPt.y - labelPt.y) < 44;
      const offsetDist = hasLabel || nearLabel ? 36 : 22;
      const bendHandleX = curveMidPt.x + nx * offsetDist;
      const bendHandleY = curveMidPt.y + ny * offsetDist;

      // Place start/end tip handles slightly along the line so they sit cleanly clear of node borders
      const startPt = this.pointOnEdgePath(x1, y1, x2, y2, curveType, bendOffsetX, bendOffsetY, 0.04);
      const endPt = this.pointOnEdgePath(x1, y1, x2, y2, curveType, bendOffsetX, bendOffsetY, 0.96);

      result.push({
        edge,
        pathD,
        x1,
        y1,
        x2,
        y2,
        startHandleX: startPt.x,
        startHandleY: startPt.y,
        endHandleX: endPt.x,
        endHandleY: endPt.y,
        bendX,
        bendY,
        curveMidX: curveMidPt.x,
        curveMidY: curveMidPt.y,
        bendHandleX,
        bendHandleY,
        labelX: labelPt.x,
        labelY: labelPt.y,
        fromLabel: from.label,
        toLabel: to.label,
      });
    }

    return result;
  });

  private loadedLessonId: string | null = null;
  private lastFocusToken = 0;
  private lastNodeSyncToken = 0;
  private lastNodeDeleteToken = 0;

  private nodeDragState: {
    nodeId: string;
    startClientX: number;
    startClientY: number;
    items: Array<{ nodeId: string; origX: number; origY: number; beforeNode: ConceptNode }>;
    shiftKey: boolean;
    ctrlKey: boolean;
    moved: boolean;
  } | null = null;

  private canvasMarqueeState: {
    startWorldX: number;
    startWorldY: number;
    additive: boolean;
    baseIds: Set<string>;
    active: boolean;
  } | null = null;

  private nodeResizeState: {
    nodeId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    beforeNode: ConceptNode;
    moved: boolean;
  } | null = null;

  private canvasPanState: {
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
    moved: boolean;
  } | null = null;

  private edgeBendDragState: {
    edgeId: string;
    startClientX: number;
    startClientY: number;
    origOffsetX: number;
    origOffsetY: number;
    moved: boolean;
  } | null = null;

  private edgeLabelDragState: {
    edgeId: string;
    moved: boolean;
  } | null = null;

  constructor() {
    effect(
      () => {
        const err = this.errorMessage();
        const key = 'concept-graph-error';
        untracked(() => {
          if (err) {
            this.toast.error(err, {
              key,
              persistent: true,
              onDismiss: () => {
                if (this.errorMessage() === err) {
                  this.errorMessage.set(null);
                }
              },
            });
          } else {
            this.toast.dismissByKey(key);
          }
        });
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const req = this.studyLink.graphFocusRequest();
        if (!req || req.token === this.lastFocusToken) return;
        this.lastFocusToken = req.token;
        const target = this.nodes().find((n) => n.id === req.nodeId);
        if (target) {
          this.selectNode(target, false);
          this.centerOnNode(target);
          setTimeout(() => {
            this.sectionRef?.nativeElement.scrollIntoView({
              behavior: 'smooth',
              block: 'center',
            });
          }, 40);
        }
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const synced = this.studyLink.nodeSynced();
        if (!synced || synced.token === this.lastNodeSyncToken) return;
        this.lastNodeSyncToken = synced.token;
        const updated = synced.node;
        if (this.nodes().some((n) => n.id === updated.id)) {
          this.nodes.set(this.nodes().map((n) => (n.id === updated.id ? updated : n)));
        }
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const del = this.studyLink.nodeDeleted();
        if (!del || del.token === this.lastNodeDeleteToken) return;
        this.lastNodeDeleteToken = del.token;
        this.nodes.set(this.nodes().filter((n) => n.id !== del.nodeId));
        this.edges.set(
          this.edges().filter(
            (e) => e.fromNodeId !== del.nodeId && e.toNodeId !== del.nodeId,
          ),
        );
        if (this.selectedNodeId() === del.nodeId) {
          this.selectedNodeId.set(null);
        }
        if (this.selectedNodeIds().has(del.nodeId)) {
          const next = new Set(this.selectedNodeIds());
          next.delete(del.nodeId);
          this.selectedNodeIds.set(next);
        }
      },
      { allowSignalWrites: true },
    );
  }

  @HostListener('window:keyup', ['$event'])
  onWindowKeyUp(event: KeyboardEvent): void {
    if (event.code === 'Space' && this.spacePanning()) {
      this.spacePanning.set(false);
    }
  }

  @HostListener('window:keydown', ['$event'])
  onWindowKeyDown(event: KeyboardEvent): void {
    const isTyping = this.isEditableTarget(event.target);

    if (event.code === 'Space' && !isTyping && !event.repeat) {
      this.spacePanning.set(true);
    }

    if (event.key === 'Escape') {
      this.closeContextMenu();
      this.connectFromNodeId.set(null);
      this.pendingConnection.set(null);
      this.endpointDrag.set(null);
      this.inlineEdgeEditor.set(null);
      this.marqueeWorldRect.set(null);
      this.canvasMarqueeState = null;
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z' &&
      !isTyping &&
      this.undoStack().length > 0
    ) {
      const owner = this.studyLink.peekUndoOwner();
      if (owner === 'graph' || owner === null) {
        event.preventDefault();
        void this.undoLastGraphAction();
        return;
      }
    }

    if ((event.key === 'Delete' || event.key === 'Backspace') && !isTyping) {
      if (this.selectedNodeIds().size > 1) {
        event.preventDefault();
        void this.requestDeleteSelectedNodes();
        return;
      }
      const selNode = this.selectedNode();
      if (selNode) {
        event.preventDefault();
        void this.requestDeleteNode(selNode);
        return;
      }
      const selEdge = this.selectedEdge();
      if (selEdge) {
        event.preventDefault();
        this.deleteEdge(selEdge);
      }
    }
  }

  @HostListener('window:click')
  onWindowClick(): void {
    if (this.contextMenu()) {
      this.closeContextMenu();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['lessonId'] && this.lessonId && this.lessonId !== this.loadedLessonId) {
      this.loadedLessonId = this.lessonId;
      this.undoStack.set([]);
      this.restoredNodeIdMap.clear();
      this.studyLink.clearUndoOwner('graph');
      this.selectedNodeId.set(null);
      this.selectedEdgeId.set(null);
      this.inlineNodeEditor.set(null);
      this.inlineEdgeEditor.set(null);
      this.loadGraph(false);
    } else if (changes['refreshToken'] && this.refreshToken > 0 && this.lessonId) {
      this.loadGraph(true);
    }

    if (changes['pendingNodeDraft'] && this.pendingNodeDraft) {
      this.openInlineCreateNodeFromDraft(this.pendingNodeDraft);
    }
  }

  loadGraph(isRefresh = false): void {
    if (!this.lessonId) return;
    this.loading.set(true);
    this.errorMessage.set(null);

    this.graphApi.getLessonGraph(this.lessonId).subscribe({
      next: (graph) => {
        this.nodes.set(graph.nodes);
        this.edges.set(graph.edges);
        this.studyLink.setGraphSnapshot(graph.nodes, graph.edges);
        this.loading.set(false);
        if (!isRefresh) {
          const restored = this.restoreGraphViewport(this.lessonId);
          if (!restored && graph.nodes.length > 0) {
            setTimeout(() => this.fitAllNodes(), 0);
          }
        }
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo cargar el mapa de conceptos.');
        this.loading.set(false);
      },
    });
  }

  // --- Style Helpers ---
  getNodeStyle(node: ConceptNode): Required<Pick<ConceptNodeStyle, 'shape' | 'fontSize'>> & ConceptNodeStyle {
    const s = node.styleJson ?? {};
    return {
      shape: s.shape ?? 'rounded',
      fontSize: s.fontSize ?? 'md',
      colorHex: s.colorHex ?? '',
      borderColorHex: s.borderColorHex,
      labelHtml: s.labelHtml,
      width: s.width,
      height: s.height,
    };
  }

  getNodeDims(node: ConceptNode): { w: number; h: number; rx: number; ry: number } {
    const s = this.getNodeStyle(node);
    const defaultW =
      s.shape === 'diamond'
        ? 204
        : s.shape === 'hexagon'
          ? 188
          : s.shape === 'ellipse'
            ? 184
            : s.shape === 'pill'
              ? 180
              : 172;
    const defaultH =
      s.shape === 'diamond'
        ? 84
        : s.shape === 'ellipse'
          ? 72
          : s.shape === 'hexagon'
            ? 68
            : 64;
    const w =
      typeof s.width === 'number' && Number.isFinite(s.width)
        ? Math.max(110, Math.min(560, Math.round(s.width)))
        : defaultW;
    const h =
      typeof s.height === 'number' && Number.isFinite(s.height)
        ? Math.max(48, Math.min(360, Math.round(s.height)))
        : defaultH;
    return { w, h, rx: w / 2, ry: h / 2 };
  }

  getHexagonPoints(rx: number, ry: number): string {
    const innerX = Math.round(rx * 0.76);
    return `${-innerX},${-ry} ${innerX},${-ry} ${rx},0 ${innerX},${ry} ${-innerX},${ry} ${-rx},0`;
  }

  getEdgeStyle(edge: ConceptEdge): ConceptEdgeStyle {
    const s = edge.styleJson ?? {};
    return {
      fromPort: s.fromPort ?? 'auto',
      toPort: s.toPort ?? 'auto',
      lineStyle: s.lineStyle ?? 'solid',
      curveType: s.curveType ?? 'curved',
      startMarker: s.startMarker ?? 'none',
      endMarker: s.endMarker ?? 'arrow',
      colorHex: s.colorHex,
      controlOffsetX: s.controlOffsetX ?? 0,
      controlOffsetY: s.controlOffsetY ?? 0,
      labelOffsetX: s.labelOffsetX ?? 0,
      labelOffsetY: s.labelOffsetY ?? 0,
      labelHtml: s.labelHtml,
    };
  }

  getLineDashArray(lineStyle: EdgeLineStyle | undefined): string | null {
    if (lineStyle === 'dashed') return '8 5';
    if (lineStyle === 'dotted') return '2.5 4.5';
    return null;
  }

  markerUrl(marker: EdgeMarkerType | undefined): string | null {
    if (!marker || marker === 'none') return null;
    if (marker === 'arrow') return 'url(#nodaria-m-arrow)';
    if (marker === 'open_arrow') return 'url(#nodaria-m-open-arrow)';
    if (marker === 'dot') return 'url(#nodaria-m-dot)';
    if (marker === 'diamond') return 'url(#nodaria-m-diamond)';
    return null;
  }

  formatNodeLabelHtml(node: ConceptNode): SafeHtml {
    const html = node.styleJson?.labelHtml;
    return this.sanitizer.bypassSecurityTrustHtml(renderFormattedNoteHtml(html || node.label));
  }

  formatEdgeLabelHtml(edge: ConceptEdge): SafeHtml {
    const html = edge.styleJson?.labelHtml;
    return this.sanitizer.bypassSecurityTrustHtml(
      renderFormattedNoteHtml(html || edge.relationLabel || ''),
    );
  }

  formatHtmlPreview(rawHtml: string, fallback: string): SafeHtml {
    if (!stripNoteFormatting(rawHtml)) {
      return this.sanitizer.bypassSecurityTrustHtml(
        `<span style="opacity:0.55">${fallback}</span>`,
      );
    }
    return this.sanitizer.bypassSecurityTrustHtml(renderFormattedNoteHtml(rawHtml));
  }

  toggleNodeOrigins(): void {
    const next = !this.showNodeOrigins();
    this.showNodeOrigins.set(next);
    try {
      localStorage.setItem('nodaria_graph_show_origins', next ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }

  private readShowOriginsPref(): boolean {
    try {
      return localStorage.getItem('nodaria_graph_show_origins') !== '0';
    } catch {
      return true;
    }
  }

  hasPlainText(rawHtml: string): boolean {
    return stripNoteFormatting(rawHtml).length > 0;
  }

  isNodeRelated(nodeId: string): boolean {
    return this.studyLink.relatedNodeIds().has(nodeId);
  }

  isEdgeRelated(edgeId: string): boolean {
    return this.studyLink.relatedEdgeIds().has(edgeId);
  }

  // --- Zoom & Infinite Pan ---
  adjustZoom(delta: number): void {
    const next = Math.round(Math.max(0.3, Math.min(2.4, this.zoom() + delta)) * 100) / 100;
    this.zoom.set(next);
    this.persistGraphViewport();
  }

  onSvgWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const svg = this.svgRef?.nativeElement;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const mouseY = event.clientY - rect.top;

    const oldZoom = this.zoom();
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.round(Math.max(0.3, Math.min(2.4, oldZoom * factor)) * 100) / 100;

    const worldX = (mouseX - this.panX()) / oldZoom;
    const worldY = (mouseY - this.panY()) / oldZoom;
    this.panX.set(mouseX - worldX * nextZoom);
    this.panY.set(mouseY - worldY * nextZoom);
    this.zoom.set(nextZoom);
    this.persistGraphViewport();
  }

  fitAllNodes(): void {
    const list = this.nodes();
    const svg = this.svgRef?.nativeElement;
    if (!svg || list.length === 0) {
      this.panX.set(40);
      this.panY.set(30);
      this.zoom.set(1.0);
      this.persistGraphViewport();
      return;
    }

    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const n of list) {
      const x = this.getNodeX(n);
      const y = this.getNodeY(n);
      const d = this.getNodeDims(n);
      minX = Math.min(minX, x - d.rx - 14);
      maxX = Math.max(maxX, x + d.rx + 14);
      minY = Math.min(minY, y - d.ry - 14);
      maxY = Math.max(maxY, y + d.ry + 14);
    }

    const contentW = Math.max(220, maxX - minX);
    const contentH = Math.max(140, maxY - minY);
    const pad = 48;
    const nextZoom = Math.max(
      0.35,
      Math.min(1.15, Math.min((rect.width - pad) / contentW, (rect.height - pad) / contentH)),
    );

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    this.zoom.set(Math.round(nextZoom * 100) / 100);
    this.panX.set(rect.width / 2 - centerX * this.zoom());
    this.panY.set(rect.height / 2 - centerY * this.zoom());
    this.persistGraphViewport();
  }

  centerOnNode(node: ConceptNode): void {
    const svg = this.svgRef?.nativeElement;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = this.getNodeX(node);
    const ny = this.getNodeY(node);
    const z = Math.max(0.85, this.zoom());
    this.zoom.set(z);
    this.panX.set(rect.width / 2 - nx * z);
    this.panY.set(rect.height / 2 - ny * z);
    this.persistGraphViewport();
  }

  private persistGraphViewport(): void {
    if (!this.lessonId) return;
    try {
      localStorage.setItem(
        `nodaria_graph_viewport_${this.lessonId}`,
        JSON.stringify({
          panX: Math.round(this.panX()),
          panY: Math.round(this.panY()),
          zoom: this.zoom(),
        }),
      );
    } catch {
      // Ignore storage errors
    }
  }

  private restoreGraphViewport(lessonId: string): boolean {
    try {
      const raw = localStorage.getItem(`nodaria_graph_viewport_${lessonId}`);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as { panX?: number; panY?: number; zoom?: number };
      if (
        typeof parsed.panX === 'number' &&
        typeof parsed.panY === 'number' &&
        typeof parsed.zoom === 'number' &&
        Number.isFinite(parsed.panX) &&
        Number.isFinite(parsed.panY) &&
        parsed.zoom >= 0.3 &&
        parsed.zoom <= 2.4
      ) {
        this.panX.set(parsed.panX);
        this.panY.set(parsed.panY);
        this.zoom.set(parsed.zoom);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  // --- In-Place Node Creation & Editing on Canvas ---
  openInlineCreateNode(): void {
    const svg = this.svgRef?.nativeElement;
    let wx = 180;
    let wy = 140;
    if (svg) {
      const rect = svg.getBoundingClientRect();
      wx = Math.round((rect.width / 2 - this.panX()) / this.zoom());
      wy = Math.round((rect.height / 2 - this.panY()) / this.zoom());
    }
    this.openInlineCreateNodeAt(wx, wy);
  }

  openInlineCreateNodeAt(worldX: number, worldY: number): void {
    this.inlineEdgeEditor.set(null);
    this.duplicateConflict.set(null);
    this.inlineNodeEditor.set({
      mode: 'create',
      editingNodeId: null,
      worldX: Math.round(worldX),
      worldY: Math.round(worldY),
      draft: null,
      labelHtml: '',
      summary: '',
      colorHex: '',
      shape: 'rounded',
      fontSize: 'md',
    });
  }

  openInlineCreateNodeFromDraft(draft: PendingConceptDraft): void {
    const count = this.nodes().length;
    const wx = 160 + (count % 4) * 220;
    const wy = 120 + Math.floor(count / 4) * 140;
    this.inlineEdgeEditor.set(null);
    this.duplicateConflict.set(null);
    this.inlineNodeEditor.set({
      mode: 'create',
      editingNodeId: null,
      worldX: wx,
      worldY: wy,
      draft,
      labelHtml: draft.suggestedLabel,
      summary: draft.suggestedSummary,
      colorHex: '',
      shape: 'rounded',
      fontSize: 'md',
    });
  }

  openInlineEditNode(node: ConceptNode): void {
    this.inlineEdgeEditor.set(null);
    this.duplicateConflict.set(null);
    const style = this.getNodeStyle(node);
    this.inlineNodeEditor.set({
      mode: 'edit',
      editingNodeId: node.id,
      worldX: this.getNodeX(node),
      worldY: this.getNodeY(node),
      draft: null,
      labelHtml: style.labelHtml || node.label,
      summary: node.summary ?? '',
      colorHex: style.colorHex ?? '',
      shape: style.shape,
      fontSize: style.fontSize,
    });
  }

  patchInlineNodeEditor(patch: Partial<InlineNodeEditorState>): void {
    const current = this.inlineNodeEditor();
    if (!current) return;
    this.inlineNodeEditor.set({ ...current, ...patch });
  }

  closeInlineNodeEditor(): void {
    this.inlineNodeEditor.set(null);
    this.duplicateConflict.set(null);
    this.draftConsumed.emit();
  }

  isEditorLinkedToPdf(editor: InlineNodeEditorState): boolean {
    if (editor.draft?.sourceAnnotationId) return true;
    if (editor.editingNodeId) {
      const node = this.nodes().find((n) => n.id === editor.editingNodeId);
      return Boolean(node?.sourceAnnotationId);
    }
    return false;
  }

  saveInlineNodeEditor(allowDuplicate: boolean): void {
    const ed = this.inlineNodeEditor();
    if (!ed) return;
    const plainLabel = stripNoteFormatting(ed.labelHtml).trim();
    if (!plainLabel) return;

    const styleJson: ConceptNodeStyle = {
      ...(ed.colorHex ? { colorHex: ed.colorHex } : {}),
      shape: ed.shape,
      fontSize: ed.fontSize,
      labelHtml: ed.labelHtml,
      ...(ed.draft && this.isVideoDraft(ed.draft)
        ? {
            sourceKind: 'video',
            sourceTimestampSec: ed.draft.sourceTimestampSec,
            sourceEndSec: ed.draft.sourceEndSec ?? null,
          }
        : {}),
    };

    if (ed.mode === 'create') {
      if (!allowDuplicate) {
        const normalized = plainLabel.toLowerCase();
        const existing = this.nodes().find((n) => n.label.trim().toLowerCase() === normalized);
        if (existing) {
          this.duplicateConflict.set({ existingNode: existing });
          return;
        }
      }

      const isVideo = Boolean(ed.draft && this.isVideoDraft(ed.draft));
      this.saving.set(true);
      this.errorMessage.set(null);
      this.graphApi
        .createNode(this.lessonId, {
          label: plainLabel.slice(0, 200),
          summary: ed.summary.trim() || null,
          sourceBlockId: ed.draft?.sourceBlockId ?? null,
          sourceAnnotationId: ed.draft?.sourceAnnotationId ?? null,
          sourcePageNumber: !isVideo && ed.draft && !this.isVideoDraft(ed.draft) ? ed.draft.sourcePageNumber : null,
          sourceRectsJson: !isVideo && ed.draft && !this.isVideoDraft(ed.draft) ? (ed.draft.sourceRectsJson ?? null) : null,
          styleJson,
          posX: ed.worldX,
          posY: ed.worldY,
        })
        .subscribe({
          next: (created) => {
            this.pushGraphUndo({ kind: 'create_node', nodeId: created.id, label: 'creación de concepto' });
            const nextNodes = [...this.nodes(), created];
            this.nodes.set(nextNodes);
            this.studyLink.setGraphSnapshot(nextNodes, this.edges());
            this.selectNode(created, true);
            this.centerOnNode(created);
            this.inlineNodeEditor.set(null);
            this.duplicateConflict.set(null);
            this.saving.set(false);
            this.draftConsumed.emit();
            this.mascot.onNodeCreated(created.label);
          },
          error: (err) => {
            this.errorMessage.set(err?.error?.error ?? 'No se pudo crear el concepto.');
            this.saving.set(false);
          },
        });
      return;
    }

    // Edit mode (in-place!) + bidirectional sync to linked PDF note/annotation!
    const existingNode = this.nodes().find((n) => n.id === ed.editingNodeId);
    if (!existingNode) return;

    const mergedEditStyle: ConceptNodeStyle = {
      ...(existingNode.styleJson?.width ? { width: existingNode.styleJson.width } : {}),
      ...(existingNode.styleJson?.height ? { height: existingNode.styleJson.height } : {}),
      ...(existingNode.styleJson?.sourceKind ? { sourceKind: existingNode.styleJson.sourceKind } : {}),
      ...(existingNode.styleJson?.sourceTimestampSec !== undefined
        ? { sourceTimestampSec: existingNode.styleJson.sourceTimestampSec }
        : {}),
      ...(existingNode.styleJson?.sourceEndSec !== undefined
        ? { sourceEndSec: existingNode.styleJson.sourceEndSec }
        : {}),
      ...styleJson,
    };

    const prevSummary = existingNode.summary ?? '';
    const beforeSnapshot = this.cloneObj(existingNode);
    const nextSummary = ed.summary.trim() || null;

    this.saving.set(true);
    this.graphApi
      .updateNode(existingNode.id, {
        label: plainLabel.slice(0, 200),
        summary: nextSummary,
        styleJson: mergedEditStyle,
      })
      .subscribe({
        next: (updated) => {
          this.pushGraphUndo({ kind: 'update_node', before: beforeSnapshot, label: 'edición de concepto' });
          const nextNodes = this.nodes().map((n) => (n.id === updated.id ? updated : n));
          this.nodes.set(nextNodes);
          this.studyLink.setGraphSnapshot(nextNodes, this.edges());
          this.inlineNodeEditor.set(null);
          this.saving.set(false);

          // ONLY sync to the linked PDF note/free text when the bottom field (summary) was changed!
          // Changing the top field (node title) NEVER modifies the PDF free text or annotations.
          if (
            updated.sourceAnnotationId &&
            (updated.summary ?? '') !== prevSummary &&
            updated.summary
          ) {
            this.annotationApi
              .updateAnnotation(updated.sourceAnnotationId, {
                noteText: updated.summary,
              })
              .subscribe({
                next: (updatedAnn) => this.studyLink.notifyAnnotationUpdated(updatedAnn),
              });
          }
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo actualizar el concepto.');
          this.saving.set(false);
        },
      });
  }

  updateNodeStyleDirect(node: ConceptNode, patch: Partial<ConceptNodeStyle>): void {
    const beforeSnapshot = this.cloneObj(node);
    const nextStyle: ConceptNodeStyle = {
      ...(node.styleJson ?? {}),
      ...patch,
    };
    const optimistic: ConceptNode = { ...node, styleJson: nextStyle };
    const nextNodes = this.nodes().map((n) => (n.id === node.id ? optimistic : n));
    this.nodes.set(nextNodes);
    this.studyLink.setGraphSnapshot(nextNodes, this.edges());

    this.graphApi
      .updateNode(node.id, { styleJson: nextStyle })
      .subscribe({
        next: (saved) => {
          this.pushGraphUndo({ kind: 'update_node', before: beforeSnapshot, label: 'estilo de concepto' });
          const synced = this.nodes().map((n) => (n.id === saved.id ? saved : n));
          this.nodes.set(synced);
          this.studyLink.setGraphSnapshot(synced, this.edges());
        },
        error: () => {
          this.errorMessage.set('No se pudo actualizar el estilo del concepto.');
        },
      });
  }

  goToExistingDuplicate(existingNode: ConceptNode): void {
    this.duplicateConflict.set(null);
    this.inlineNodeEditor.set(null);
    this.draftConsumed.emit();
    this.selectNode(existingNode, true);
    this.centerOnNode(existingNode);
  }

  duplicateNode(node: ConceptNode): void {
    const nextX = Math.round(this.getNodeX(node) + 45);
    const nextY = Math.round(this.getNodeY(node) + 45);
    this.saving.set(true);
    this.graphApi
      .createNode(this.lessonId, {
        label: `${node.label} (copia)`,
        summary: node.summary,
        sourceBlockId: node.sourceBlockId,
        sourceAnnotationId: node.sourceAnnotationId,
        sourcePageNumber: node.sourcePageNumber,
        sourceRectsJson: node.sourceRectsJson ?? null,
        styleJson: node.styleJson ?? null,
        posX: nextX,
        posY: nextY,
      })
      .subscribe({
        next: (created) => {
          const nextNodes = [...this.nodes(), created];
          this.nodes.set(nextNodes);
          this.studyLink.setGraphSnapshot(nextNodes, this.edges());
          this.selectNode(created, true);
          this.saving.set(false);
        },
        error: () => {
          this.errorMessage.set('No se pudo duplicar el concepto.');
          this.saving.set(false);
        },
      });
  }

  // --- In-Place Edge Label Editor, Re-Attaching Tips, Bending & Styling ---
  openInlineEdgeLabelEditor(edge: ConceptEdge, event?: MouseEvent): void {
    event?.stopPropagation();
    const renderItem = this.renderedEdges().find((r) => r.edge.id === edge.id);
    const wx = renderItem?.labelX ?? 200;
    const wy = renderItem?.labelY ?? 150;
    const style = this.getEdgeStyle(edge);
    this.inlineNodeEditor.set(null);
    this.inlineEdgeEditor.set({
      edgeId: edge.id,
      worldX: wx,
      worldY: wy,
      labelHtml: style.labelHtml || edge.relationLabel || '',
    });
  }

  patchInlineEdgeEditor(labelHtml: string): void {
    const current = this.inlineEdgeEditor();
    if (!current) return;
    this.inlineEdgeEditor.set({ ...current, labelHtml });
  }

  saveInlineEdgeLabel(): void {
    const ed = this.inlineEdgeEditor();
    if (!ed) return;
    const edge = this.edges().find((e) => e.id === ed.edgeId);
    if (!edge) return;

    const plainLabel = stripNoteFormatting(ed.labelHtml).trim() || null;
    const nextStyle: ConceptEdgeStyle = {
      ...this.getEdgeStyle(edge),
      labelHtml: plainLabel ? ed.labelHtml : undefined,
    };

    this.saving.set(true);
    this.graphApi
      .updateEdge(edge.id, {
        relationLabel: plainLabel,
        styleJson: nextStyle,
      })
      .subscribe({
        next: (updated) => {
          const nextEdges = this.edges().map((e) => (e.id === updated.id ? updated : e));
          this.edges.set(nextEdges);
          this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
          this.inlineEdgeEditor.set(null);
          this.saving.set(false);
        },
        error: () => {
          this.errorMessage.set('No se pudo guardar la etiqueta de la conexión.');
          this.saving.set(false);
        },
      });
  }

  updateEdgeStyle(edge: ConceptEdge, patch: Partial<ConceptEdgeStyle>): void {
    const beforeEdge = this.cloneObj(edge);
    const nextStyle: ConceptEdgeStyle = { ...this.getEdgeStyle(edge), ...patch };
    const optimistic = this.edges().map((e) =>
      e.id === edge.id ? { ...e, styleJson: nextStyle } : e,
    );
    this.edges.set(optimistic);
    this.studyLink.setGraphSnapshot(this.nodes(), optimistic);

    this.graphApi.updateEdge(edge.id, { styleJson: nextStyle }).subscribe({
      next: (updated) => {
        this.pushGraphUndo({ kind: 'update_edge', before: beforeEdge, label: 'formato de conexión' });
        const nextEdges = this.edges().map((e) => (e.id === updated.id ? updated : e));
        this.edges.set(nextEdges);
        this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
      },
    });
  }

  reverseEdgeDirection(edge: ConceptEdge): void {
    const beforeEdge = this.cloneObj(edge);
    const st = this.getEdgeStyle(edge);
    const nextStyle: ConceptEdgeStyle = {
      ...st,
      fromPort: st.toPort ?? 'auto',
      toPort: st.fromPort ?? 'auto',
    };
    this.graphApi
      .updateEdge(edge.id, {
        fromNodeId: edge.toNodeId,
        toNodeId: edge.fromNodeId,
        styleJson: nextStyle,
      })
      .subscribe({
        next: (updated) => {
          this.pushGraphUndo({ kind: 'update_edge', before: beforeEdge, label: 'invertir conexión' });
          const nextEdges = this.edges().map((e) => (e.id === updated.id ? updated : e));
          this.edges.set(nextEdges);
          this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
        },
      });
  }

  resetEdgeShape(edge: ConceptEdge): void {
    this.updateEdgeStyle(edge, {
      fromPort: 'auto',
      toPort: 'auto',
      controlOffsetX: 0,
      controlOffsetY: 0,
      labelT: 0.5,
      labelOffsetX: 0,
      labelOffsetY: 0,
    });
  }

  // --- Pointer Interactions (Marquee Select, Pan, Nodes, Ports, Edge Tips, Bend Handle, Edge Label Drag) ---
  onCanvasPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.button !== 1) return;
    this.closeContextMenu();
    this.selectedEdgeId.set(null);
    this.showEdgeStylePopover.set(false);

    const shouldPan =
      event.button === 1 || this.canvasTool() === 'pan' || this.spacePanning();

    if (shouldPan) {
      this.isPanningCanvas.set(true);
      this.canvasPanState = {
        startClientX: event.clientX,
        startClientY: event.clientY,
        origPanX: this.panX(),
        origPanY: this.panY(),
        moved: false,
      };
      return;
    }

    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const baseIds = additive ? new Set(this.selectedNodeIds()) : new Set<string>();
    if (!additive && !this.connectFromNodeId()) {
      this.selectedNodeId.set(null);
      this.selectedNodeIds.set(new Set());
      this.studyLink.clearFocus();
    }

    const world = this.clientToWorld(event.clientX, event.clientY);
    if (!world) return;

    this.svgRef?.nativeElement.setPointerCapture?.(event.pointerId);
    this.canvasMarqueeState = {
      startWorldX: world.x,
      startWorldY: world.y,
      additive,
      baseIds,
      active: false,
    };
  }

  onNodePointerDown(event: PointerEvent, node: ConceptNode): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.closeContextMenu();

    const fromConnectId = this.connectFromNodeId();
    if (fromConnectId) {
      if (fromConnectId !== node.id) {
        this.createConnectionBetween(fromConnectId, node.id, 'auto', 'auto');
      }
      this.connectFromNodeId.set(null);
      return;
    }

    if (this.canvasTool() === 'pan' || this.spacePanning()) {
      this.onCanvasPointerDown(event);
      return;
    }

    const target = event.currentTarget as Element;
    target.setPointerCapture?.(event.pointerId);

    const currentSel = this.selectedNodeIds();
    const moveGroupIds =
      currentSel.size > 1 && currentSel.has(node.id) && !event.ctrlKey && !event.metaKey
        ? Array.from(currentSel)
        : [node.id];

    const items = moveGroupIds
      .map((id) => this.nodes().find((n) => n.id === id))
      .filter((n): n is ConceptNode => Boolean(n))
      .map((n) => ({
        nodeId: n.id,
        origX: this.getNodeX(n),
        origY: this.getNodeY(n),
        beforeNode: this.cloneObj(n),
      }));

    this.nodeDragState = {
      nodeId: node.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      items,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey || event.metaKey,
      moved: false,
    };
  }

  onNodeResizePointerDown(event: PointerEvent, node: ConceptNode): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.closeContextMenu();
    this.svgRef?.nativeElement.setPointerCapture?.(event.pointerId);
    const dims = this.getNodeDims(node);
    this.selectedNodeId.set(node.id);
    this.nodeResizeState = {
      nodeId: node.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origX: this.getNodeX(node),
      origY: this.getNodeY(node),
      origW: dims.w,
      origH: dims.h,
      beforeNode: this.cloneObj(node),
      moved: false,
    };
  }

  onPortPointerDown(event: PointerEvent, node: ConceptNode, port: EdgePortSide): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.closeContextMenu();
    this.connectFromNodeId.set(null);

    const offset = this.getPortOffset(node, port);
    const startX = this.getNodeX(node) + offset.x;
    const startY = this.getNodeY(node) + offset.y;

    this.pendingConnection.set({
      fromNodeId: node.id,
      fromPort: port,
      startX,
      startY,
      curX: startX,
      curY: startY,
      hoverTargetId: null,
      hoverTargetPort: 'auto',
    });
  }

  onEdgeTipPointerDown(
    event: PointerEvent,
    edge: ConceptEdge,
    end: 'start' | 'end',
  ): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.svgRef?.nativeElement.setPointerCapture?.(event.pointerId);
    const world = this.clientToWorld(event.clientX, event.clientY);
    if (!world) return;
    this.endpointDrag.set({
      edge,
      end,
      curX: world.x,
      curY: world.y,
      hoverNodeId: null,
      hoverPort: 'auto',
    });
  }

  onEdgeBendPointerDown(event: PointerEvent, edge: ConceptEdge): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.svgRef?.nativeElement.setPointerCapture?.(event.pointerId);
    const st = this.getEdgeStyle(edge);
    this.edgeBendDragState = {
      edgeId: edge.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origOffsetX: st.controlOffsetX ?? 0,
      origOffsetY: st.controlOffsetY ?? 0,
      moved: false,
    };
  }

  onEdgeLabelPointerDown(event: PointerEvent, edge: ConceptEdge): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.svgRef?.nativeElement.setPointerCapture?.(event.pointerId);
    this.selectedEdgeId.set(edge.id);
    this.selectedNodeId.set(null);
    this.edgeLabelDragState = {
      edgeId: edge.id,
      moved: false,
    };
  }

  onSvgPointerMove(event: PointerEvent): void {
    // 0. Resizing a node via its bottom-right corner handle (keeps top-left anchored naturally!)
    if (this.nodeResizeState) {
      const z = this.zoom();
      const dx = (event.clientX - this.nodeResizeState.startClientX) / z;
      const dy = (event.clientY - this.nodeResizeState.startClientY) / z;
      if (Math.hypot(dx, dy) > 2) this.nodeResizeState.moved = true;
      if (!this.nodeResizeState.moved) return;

      const nextW = Math.round(Math.max(110, Math.min(560, this.nodeResizeState.origW + dx)));
      const nextH = Math.round(Math.max(48, Math.min(360, this.nodeResizeState.origH + dy)));
      const actualDw = nextW - this.nodeResizeState.origW;
      const actualDh = nextH - this.nodeResizeState.origH;
      const nextX = Math.round(this.nodeResizeState.origX + actualDw / 2);
      const nextY = Math.round(this.nodeResizeState.origY + actualDh / 2);

      const id = this.nodeResizeState.nodeId;
      this.nodes.set(
        this.nodes().map((n) =>
          n.id === id
            ? {
                ...n,
                posX: nextX,
                posY: nextY,
                styleJson: { ...this.getNodeStyle(n), width: nextW, height: nextH },
              }
            : n,
        ),
      );
      return;
    }

    // 1. Re-attaching an existing edge tip
    const epDrag = this.endpointDrag();
    if (epDrag) {
      const world = this.clientToWorld(event.clientX, event.clientY);
      if (world) {
        const forbiddenId = epDrag.end === 'start' ? epDrag.edge.toNodeId : epDrag.edge.fromNodeId;
        const hit = this.findNodeAndNearestPort(world.x, world.y, forbiddenId);
        this.endpointDrag.set({
          ...epDrag,
          curX: world.x,
          curY: world.y,
          hoverNodeId: hit?.node.id ?? null,
          hoverPort: hit?.port ?? 'auto',
        });
      }
      return;
    }

    // 2. Dragging edge bend/curve control handle
    if (this.edgeBendDragState) {
      const z = this.zoom();
      const dx = (event.clientX - this.edgeBendDragState.startClientX) / z;
      const dy = (event.clientY - this.edgeBendDragState.startClientY) / z;
      if (Math.hypot(dx, dy) > 2) this.edgeBendDragState.moved = true;
      const nextX = Math.round(this.edgeBendDragState.origOffsetX + dx);
      const nextY = Math.round(this.edgeBendDragState.origOffsetY + dy);
      const id = this.edgeBendDragState.edgeId;
      this.edges.set(
        this.edges().map((e) =>
          e.id === id
            ? { ...e, styleJson: { ...this.getEdgeStyle(e), controlOffsetX: nextX, controlOffsetY: nextY } }
            : e,
        ),
      );
      return;
    }

    // 3. Sliding edge label strictly ALONG the connection path (never detaches!)
    if (this.edgeLabelDragState) {
      const world = this.clientToWorld(event.clientX, event.clientY);
      if (!world) return;
      const id = this.edgeLabelDragState.edgeId;
      const item = this.renderedEdges().find((r) => r.edge.id === id);
      if (!item) return;

      const style = this.getEdgeStyle(item.edge);
      const bestT = this.projectPointOntoEdgeT(
        world.x,
        world.y,
        item.x1,
        item.y1,
        item.x2,
        item.y2,
        style.curveType ?? 'curved',
        style.controlOffsetX ?? 0,
        style.controlOffsetY ?? 0,
      );
      this.edgeLabelDragState.moved = true;

      this.edges.set(
        this.edges().map((e) =>
          e.id === id
            ? { ...e, styleJson: { ...this.getEdgeStyle(e), labelT: bestT } }
            : e,
        ),
      );
      return;
    }

    // 4. Dragging a brand new connection from a node port
    const conn = this.pendingConnection();
    if (conn) {
      const world = this.clientToWorld(event.clientX, event.clientY);
      if (world) {
        const hit = this.findNodeAndNearestPort(world.x, world.y, conn.fromNodeId);
        this.pendingConnection.set({
          ...conn,
          curX: world.x,
          curY: world.y,
          hoverTargetId: hit?.node.id ?? null,
          hoverTargetPort: hit?.port ?? 'auto',
        });
      }
      return;
    }

    // 5. Dragging one or multiple selected nodes anywhere on the infinite canvas
    if (this.nodeDragState) {
      const z = this.zoom();
      const dx = (event.clientX - this.nodeDragState.startClientX) / z;
      const dy = (event.clientY - this.nodeDragState.startClientY) / z;
      if (Math.hypot(dx, dy) > 4) this.nodeDragState.moved = true;
      if (!this.nodeDragState.moved) return;

      const deltaById = new Map<string, { x: number; y: number }>();
      for (const item of this.nodeDragState.items) {
        deltaById.set(item.nodeId, {
          x: Math.round(item.origX + dx),
          y: Math.round(item.origY + dy),
        });
      }
      this.nodes.set(
        this.nodes().map((n) => {
          const next = deltaById.get(n.id);
          return next ? { ...n, posX: next.x, posY: next.y } : n;
        }),
      );
      return;
    }

    // 6. Rubber-band Marquee Selection rectangle on infinite canvas
    if (this.canvasMarqueeState) {
      const world = this.clientToWorld(event.clientX, event.clientY);
      if (!world) return;
      const mq = this.canvasMarqueeState;
      const dx = world.x - mq.startWorldX;
      const dy = world.y - mq.startWorldY;
      if (!mq.active && Math.hypot(dx, dy) > 4 / Math.max(0.4, this.zoom())) {
        mq.active = true;
      }
      if (!mq.active) return;

      const x = Math.min(mq.startWorldX, world.x);
      const y = Math.min(mq.startWorldY, world.y);
      const w = Math.abs(dx);
      const h = Math.abs(dy);
      this.marqueeWorldRect.set({ x, y, w, h });

      const nextSel = new Set<string>(mq.additive ? mq.baseIds : []);
      for (const n of this.nodes()) {
        const nx = this.getNodeX(n);
        const ny = this.getNodeY(n);
        const dims = this.getNodeDims(n);
        const intersects =
          nx + dims.rx >= x && nx - dims.rx <= x + w && ny + dims.ry >= y && ny - dims.ry <= y + h;
        if (intersects) {
          nextSel.add(n.id);
        }
      }
      this.selectedNodeIds.set(nextSel);
      const firstId = Array.from(nextSel)[0] ?? null;
      this.selectedNodeId.set(firstId);
      return;
    }

    // 7. Panning infinite canvas
    if (this.canvasPanState) {
      const dx = event.clientX - this.canvasPanState.startClientX;
      const dy = event.clientY - this.canvasPanState.startClientY;
      if (Math.hypot(dx, dy) > 2) this.canvasPanState.moved = true;
      this.panX.set(this.canvasPanState.origPanX + dx);
      this.panY.set(this.canvasPanState.origPanY + dy);
    }
  }

  onSvgPointerUp(event?: PointerEvent): void {
    // Finish resizing node
    if (this.nodeResizeState) {
      const rz = this.nodeResizeState;
      this.nodeResizeState = null;
      if (rz.moved) {
        const resized = this.nodes().find((n) => n.id === rz.nodeId);
        if (resized) {
          this.graphApi
            .updateNode(resized.id, {
              posX: resized.posX,
              posY: resized.posY,
              styleJson: resized.styleJson ?? undefined,
            })
            .subscribe({
              next: (saved) => {
                this.pushGraphUndo({ kind: 'update_node', before: rz.beforeNode, label: 'tamaño de concepto' });
                const nextNodes = this.nodes().map((n) => (n.id === saved.id ? saved : n));
                this.nodes.set(nextNodes);
                this.studyLink.setGraphSnapshot(nextNodes, this.edges());
              },
            });
        }
      }
      return;
    }

    // Finish re-attaching edge endpoint
    const epDrag = this.endpointDrag();
    if (epDrag) {
      this.endpointDrag.set(null);
      if (epDrag.hoverNodeId) {
        const st = this.getEdgeStyle(epDrag.edge);
        if (epDrag.end === 'start') {
          this.graphApi
            .updateEdge(epDrag.edge.id, {
              fromNodeId: epDrag.hoverNodeId,
              styleJson: { ...st, fromPort: epDrag.hoverPort },
            })
            .subscribe({
              next: (updated) => {
                const nextEdges = this.edges().map((e) => (e.id === updated.id ? updated : e));
                this.edges.set(nextEdges);
                this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
              },
            });
        } else {
          this.graphApi
            .updateEdge(epDrag.edge.id, {
              toNodeId: epDrag.hoverNodeId,
              styleJson: { ...st, toPort: epDrag.hoverPort },
            })
            .subscribe({
              next: (updated) => {
                const nextEdges = this.edges().map((e) => (e.id === updated.id ? updated : e));
                this.edges.set(nextEdges);
                this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
              },
            });
        }
      }
      return;
    }

    // Finish bending edge
    if (this.edgeBendDragState) {
      const st = this.edgeBendDragState;
      this.edgeBendDragState = null;
      if (st.moved) {
        const edge = this.edges().find((e) => e.id === st.edgeId);
        if (edge) {
          this.graphApi.updateEdge(edge.id, { styleJson: this.getEdgeStyle(edge) }).subscribe();
        }
      }
      return;
    }

    // Finish dragging edge label
    if (this.edgeLabelDragState) {
      const st = this.edgeLabelDragState;
      this.edgeLabelDragState = null;
      if (st.moved) {
        const edge = this.edges().find((e) => e.id === st.edgeId);
        if (edge) {
          this.graphApi.updateEdge(edge.id, { styleJson: this.getEdgeStyle(edge) }).subscribe();
        }
      }
      return;
    }

    // Finish new port-drag connection
    const conn = this.pendingConnection();
    if (conn) {
      this.pendingConnection.set(null);
      let targetId = conn.hoverTargetId;
      let targetPort = conn.hoverTargetPort;
      if (!targetId && event) {
        const world = this.clientToWorld(event.clientX, event.clientY);
        if (world) {
          const hit = this.findNodeAndNearestPort(world.x, world.y, conn.fromNodeId);
          targetId = hit?.node.id ?? null;
          targetPort = hit?.port ?? 'auto';
        }
      }
      if (targetId && targetId !== conn.fromNodeId) {
        this.createConnectionBetween(conn.fromNodeId, targetId, conn.fromPort, targetPort);
      }
      return;
    }

    if (this.canvasMarqueeState) {
      this.canvasMarqueeState = null;
      this.marqueeWorldRect.set(null);
      const selIds = Array.from(this.selectedNodeIds());
      if (selIds.length === 1) {
        const single = this.nodes().find((n) => n.id === selIds[0]);
        if (single) this.studyLink.focusNode(single);
      }
      return;
    }

    if (this.canvasPanState) {
      const moved = this.canvasPanState.moved;
      this.canvasPanState = null;
      this.isPanningCanvas.set(false);
      if (moved) {
        this.persistGraphViewport();
      }
    }

    if (this.nodeDragState) {
      const state = this.nodeDragState;
      this.nodeDragState = null;
      const primaryNode = this.nodes().find((n) => n.id === state.nodeId);
      if (!primaryNode) return;

      if (state.moved) {
        this.studyLink.setGraphSnapshot(this.nodes(), this.edges());
        if (state.items.length === 1) {
          const single = state.items[0];
          const updated = this.nodes().find((n) => n.id === single.nodeId);
          if (updated) {
            this.graphApi
              .updateNode(updated.id, { posX: this.getNodeX(updated), posY: this.getNodeY(updated) })
              .subscribe({
                next: () => {
                  this.pushGraphUndo({
                    kind: 'update_node',
                    before: single.beforeNode,
                    label: 'mover concepto',
                  });
                },
                error: () => {
                  this.errorMessage.set('No se pudo guardar la nueva posición del concepto.');
                },
              });
          }
        } else {
          const beforeNodes = state.items.map((it) => it.beforeNode);
          this.pushGraphUndo({
            kind: 'batch_move_nodes',
            beforeNodes,
            label: `mover ${state.items.length} conceptos`,
          });
          for (const it of state.items) {
            const updated = this.nodes().find((n) => n.id === it.nodeId);
            if (updated) {
              this.graphApi
                .updateNode(updated.id, {
                  posX: this.getNodeX(updated),
                  posY: this.getNodeY(updated),
                })
                .subscribe();
            }
          }
        }
      } else if (state.ctrlKey) {
        const next = new Set(this.selectedNodeIds());
        if (next.has(primaryNode.id)) {
          next.delete(primaryNode.id);
        } else {
          next.add(primaryNode.id);
        }
        this.selectedNodeIds.set(next);
        this.selectedEdgeId.set(null);
        this.showEdgeStylePopover.set(false);
        const activeId = next.has(primaryNode.id)
          ? primaryNode.id
          : (Array.from(next)[next.size - 1] ?? null);
        this.selectedNodeId.set(activeId);
        const focusTarget = activeId ? this.nodes().find((n) => n.id === activeId) ?? null : null;
        if (focusTarget) this.studyLink.focusNode(focusTarget);
        else this.studyLink.clearFocus();
      } else if (state.shiftKey) {
        const next = new Set(this.selectedNodeIds());
        next.add(primaryNode.id);
        this.selectedNodeIds.set(next);
        this.selectedNodeId.set(primaryNode.id);
        this.selectedEdgeId.set(null);
        this.showEdgeStylePopover.set(false);
        this.studyLink.focusNode(primaryNode);
      } else {
        this.selectNode(primaryNode, true);
      }
    }
  }

  onNodeDblClick(event: MouseEvent, node: ConceptNode): void {
    event.stopPropagation();
    this.selectNode(node, true);
    const targets = this.studyLink.getResolvedTargetsForNode(node);
    if (targets.length > 0) {
      this.studyLink.navigateToTarget(targets[0]);
    } else {
      this.openInlineEditNode(node);
    }
  }

  // --- Context Menus ---
  onNodeContextMenu(event: MouseEvent, node: ConceptNode): void {
    event.preventDefault();
    event.stopPropagation();
    this.selectNode(node, true);
    const pos = this.clampMenuPosition(event.clientX, event.clientY, 240, 220);
    this.contextMenu.set({
      x: pos.x,
      y: pos.y,
      worldX: this.getNodeX(node),
      worldY: this.getNodeY(node),
      node,
      edge: null,
    });
  }

  onEdgeContextMenu(event: MouseEvent, edge: ConceptEdge): void {
    event.preventDefault();
    event.stopPropagation();
    this.selectedEdgeId.set(edge.id);
    this.selectedNodeId.set(null);
    const pos = this.clampMenuPosition(event.clientX, event.clientY, 230, 160);
    this.contextMenu.set({
      x: pos.x,
      y: pos.y,
      worldX: 0,
      worldY: 0,
      node: null,
      edge,
    });
  }

  onCanvasContextMenu(event: MouseEvent): void {
    event.preventDefault();
    const world = this.clientToWorld(event.clientX, event.clientY) ?? { x: 160, y: 120 };
    const pos = this.clampMenuPosition(event.clientX, event.clientY, 210, 110);
    this.contextMenu.set({
      x: pos.x,
      y: pos.y,
      worldX: world.x,
      worldY: world.y,
      node: null,
      edge: null,
    });
  }

  closeContextMenu(): void {
    this.contextMenu.set(null);
  }

  // --- Selection, Navigation & Smart Deletion ---
  selectNode(node: ConceptNode, syncFocus = true): void {
    this.selectedNodeId.set(node.id);
    this.selectedNodeIds.set(new Set([node.id]));
    this.selectedEdgeId.set(null);
    this.showEdgeStylePopover.set(false);
    if (syncFocus) {
      this.studyLink.focusNode(node);
    }
  }

  clearNodeSelection(): void {
    this.selectedNodeId.set(null);
    this.selectedNodeIds.set(new Set());
    this.studyLink.clearFocus();
  }

  async requestDeleteSelectedNodes(): Promise<void> {
    const ids = Array.from(this.selectedNodeIds());
    if (ids.length === 0) return;
    const totalNodes = this.nodes().length;
    const deletingWholeMap = totalNodes > 0 && ids.length >= totalNodes;

    if (ids.length === 1 && !deletingWholeMap) {
      const single = this.nodes().find((n) => n.id === ids[0]);
      if (single) await this.requestDeleteNode(single);
      return;
    }

    if (ids.length === 1 && deletingWholeMap) {
      const single = this.nodes().find((n) => n.id === ids[0]);
      if (single && this.studyLink.findAnnotationById(single.sourceAnnotationId)) {
        await this.requestDeleteNode(single);
        return;
      }
    }

    const ok = await this.dialog.confirm({
      title: deletingWholeMap
        ? 'Eliminar todo el mapa de conceptos'
        : 'Eliminar conceptos seleccionados',
      message: deletingWholeMap
        ? `¿Seguro que quieres eliminar todos los conceptos (${ids.length}) y sus conexiones de este mapa?`
        : `¿Seguro que quieres eliminar ${ids.length} conceptos seleccionados y sus conexiones del mapa?`,
      details: [
        'Tus anotaciones y resaltados en el PDF o video se conservarán intactos.',
        'Podrás deshacer esta acción con Ctrl + Z.',
      ],
      confirmLabel: deletingWholeMap ? 'Eliminar todo el mapa' : `Eliminar (${ids.length})`,
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;

    const idSet = new Set(ids);
    const nodesToDelete = this.nodes().filter((n) => idSet.has(n.id));
    if (nodesToDelete.length === 0) return;

    // Capture EVERY edge connected to ANY selected node BEFORE deleting any node!
    const affectedEdgesSnapshot = this.edges()
      .filter((e) => idSet.has(e.fromNodeId) || idSet.has(e.toNodeId))
      .map((e) => this.cloneObj(e));

    const actuallyDeletedNodes: ConceptNode[] = [];
    for (const node of nodesToDelete) {
      try {
        await firstValueFrom(this.graphApi.deleteNode(node.id));
        actuallyDeletedNodes.push(this.cloneObj(node));
        this.studyLink.notifyNodeDeleted(node.id);
      } catch {
        // Continue deleting remaining selected nodes
      }
    }

    if (actuallyDeletedNodes.length > 0) {
      const deletedIdSet = new Set(actuallyDeletedNodes.map((n) => n.id));
      const deletedEdges = affectedEdgesSnapshot.filter(
        (e) => deletedIdSet.has(e.fromNodeId) || deletedIdSet.has(e.toNodeId),
      );
      this.nodes.set(this.nodes().filter((n) => !deletedIdSet.has(n.id)));
      this.edges.set(
        this.edges().filter((e) => !deletedIdSet.has(e.fromNodeId) && !deletedIdSet.has(e.toNodeId)),
      );
      this.pushGraphUndo({
        kind: 'delete_nodes_batch',
        nodes: actuallyDeletedNodes,
        edges: deletedEdges,
        label:
          actuallyDeletedNodes.length === 1
            ? 'eliminar concepto'
            : `eliminar ${actuallyDeletedNodes.length} conceptos`,
      });
    }

    this.studyLink.setGraphSnapshot(this.nodes(), this.edges());
    this.clearNodeSelection();
  }

  onEdgePointerDown(event: PointerEvent, edge: ConceptEdge): void {
    if (event.button !== 0) return;
    if (this.canvasTool() === 'pan' || this.spacePanning()) return;
    event.stopPropagation();
    this.closeContextMenu();
    this.selectedEdgeId.set(edge.id);
    this.selectedNodeId.set(null);
    this.selectedNodeIds.set(new Set());
  }

  selectEdge(edge: ConceptEdge, event: MouseEvent): void {
    event.stopPropagation();
    this.closeContextMenu();
    this.selectedEdgeId.set(edge.id);
    this.selectedNodeId.set(null);
    this.selectedNodeIds.set(new Set());
  }

  startClickConnectMode(node: ConceptNode): void {
    this.connectFromNodeId.set(node.id);
    this.selectNode(node, true);
  }

  getResolvedRelationsForNode(node: ConceptNode): ResolvedRelationTarget[] {
    return this.studyLink.getResolvedTargetsForNode(node);
  }

  formatRelationTargetLabel(rt: ResolvedRelationTarget): string {
    const ep = rt.endpoint;
    const kindLbl = formatEndpointKindLabel(ep.kind);
    const loc =
      ep.media === 'video'
        ? formatTimestamp(ep.timestampSec ?? 0)
        : ep.media === 'pdf' && ep.pageNumber
          ? `p. ${ep.pageNumber}`
          : '';
    const extra = rt.relationLabel ? ` · ${rt.relationLabel}` : '';
    const text = ep.label.length > 26 ? `${ep.label.slice(0, 25)}…` : ep.label;
    return `[${kindLbl}${loc ? ' ' + loc : ''}] ${text}${extra}`;
  }

  relateNodeToMedia(node: ConceptNode): void {
    this.studyLink.openCrossLinkDialog({
      sourceKind: 'node',
      sourceEndpointKind: 'node',
      sourceBlockId: node.sourceBlockId,
      sourceNodeId: node.id,
      sourceAnnotationId: node.sourceAnnotationId,
      suggestedLabel: node.label,
      suggestedSummary: node.summary ?? '',
    });
  }

  isVideoNode(node: ConceptNode): boolean {
    return (
      node.styleJson?.sourceKind === 'video' ||
      typeof node.styleJson?.sourceTimestampSec === 'number'
    );
  }

  isVideoDraft(draft: PendingConceptDraft): draft is NodeFromVideoRequest {
    return 'sourceTimestampSec' in draft;
  }

  formatVideoTimestamp(sec: number): string {
    return formatTimestamp(sec);
  }

  emitJumpToVideo(node: ConceptNode): void {
    const sec = node.styleJson?.sourceTimestampSec ?? 0;
    this.studyLink.requestJumpToVideoMoment(
      node.sourceBlockId,
      sec,
      node.sourceAnnotationId,
      node.id,
    );
  }

  emitJumpToPage(node: ConceptNode): void {
    if (node.sourcePageNumber === null) return;
    this.studyLink.requestJumpToPdfAnnotation(
      node.sourceBlockId,
      node.sourcePageNumber,
      node.sourceAnnotationId,
      node.id,
      node.label,
      node.sourceRectsJson ?? null,
    );
    this.jumpToPdfPage.emit({
      blockId: node.sourceBlockId,
      pageNumber: node.sourcePageNumber,
      annotationId: node.sourceAnnotationId,
      nodeId: node.id,
    });
  }

  createConnectionBetween(
    fromNodeId: string,
    toNodeId: string,
    fromPort: EdgePortSide,
    toPort: EdgePortSide,
  ): void {
    if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) return;

    this.saving.set(true);
    this.errorMessage.set(null);

    const styleJson: ConceptEdgeStyle = {
      fromPort,
      toPort,
      lineStyle: 'solid',
      curveType: 'curved',
      startMarker: 'none',
      endMarker: 'arrow',
    };

    this.graphApi
      .createEdge(this.lessonId, {
        fromNodeId,
        toNodeId,
        relationLabel: null,
        styleJson,
      })
      .subscribe({
        next: (created) => {
          const nextEdges = [...this.edges(), created];
          this.edges.set(nextEdges);
          this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
          this.selectedEdgeId.set(created.id);
          this.saving.set(false);
          setTimeout(() => this.openInlineEdgeLabelEditor(created), 20);
          this.mascot.onEdgeCreated();
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo crear la conexión.');
          this.saving.set(false);
        },
      });
  }

  async requestDeleteNode(node: ConceptNode): Promise<void> {
    const linkedAnn = this.studyLink.findAnnotationById(node.sourceAnnotationId);
    let alsoDeleteAnnotation = false;

    if (linkedAnn) {
      const res = await this.dialog.checklist({
        title: 'Eliminar concepto vinculado al PDF',
        message: `El concepto “${node.label}” está vinculado a una anotación en el PDF (pág. ${linkedAnn.pageNumber ?? '?'}). Elige si deseas eliminar también esa anotación:`,
        items: [
          {
            id: linkedAnn.id,
            label:
              linkedAnn.annotationType === 'highlight'
                ? 'Resaltado en el PDF'
                : linkedAnn.annotationType === 'underline'
                  ? 'Subrayado en el PDF'
                  : 'Nota / texto libre en el PDF',
            subtitle: stripNoteFormatting(linkedAnn.noteText || linkedAnn.selectedText).slice(0, 70),
            checked: false,
          },
        ],
        onlyPrimaryLabel: 'Solo el concepto',
        confirmLabel: 'Eliminar selección',
        cancelLabel: 'Cancelar',
        danger: true,
      });

      if (!res.confirmed) {
        return;
      }
      alsoDeleteAnnotation = res.selectedIds.includes(linkedAnn.id);
    }

    const attachedEdges = this.edges()
      .filter((e) => e.fromNodeId === node.id || e.toNodeId === node.id)
      .map((e) => this.cloneObj(e));
    const nodeSnapshot = this.cloneObj(node);

    this.graphApi.deleteNode(node.id).subscribe({
      next: () => {
        this.pushGraphUndo({
          kind: 'delete_node',
          node: nodeSnapshot,
          edges: attachedEdges,
          label: 'eliminación de concepto',
        });
        const nextNodes = this.nodes().filter((n) => n.id !== node.id);
        const nextEdges = this.edges().filter(
          (e) => e.fromNodeId !== node.id && e.toNodeId !== node.id,
        );
        this.nodes.set(nextNodes);
        this.edges.set(nextEdges);
        this.studyLink.setGraphSnapshot(nextNodes, nextEdges);
        if (this.selectedNodeId() === node.id) {
          this.selectedNodeId.set(null);
          this.studyLink.clearFocus();
        }
        if (alsoDeleteAnnotation && linkedAnn) {
          this.annotationApi.deleteAnnotation(linkedAnn.id).subscribe({
            next: () => this.studyLink.notifyAnnotationDeleted(linkedAnn.id),
          });
        }
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo eliminar el concepto.');
      },
    });
  }

  deleteEdge(edge: ConceptEdge): void {
    const edgeSnapshot = this.cloneObj(edge);
    this.graphApi.deleteEdge(edge.id).subscribe({
      next: () => {
        this.pushGraphUndo({ kind: 'delete_edge', edge: edgeSnapshot, label: 'eliminación de conexión' });
        const nextEdges = this.edges().filter((e) => e.id !== edge.id);
        this.edges.set(nextEdges);
        this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
        if (this.selectedEdgeId() === edge.id) {
          this.selectedEdgeId.set(null);
        }
        if (this.inlineEdgeEditor()?.edgeId === edge.id) {
          this.inlineEdgeEditor.set(null);
        }
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo eliminar la conexión.');
      },
    });
  }

  // --- Undo History (Ctrl+Z for Concept Map) ---
  private cloneObj<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj)) as T;
  }

  private pushGraphUndo(action: GraphUndoAction): void {
    const next = [...this.undoStack(), action];
    if (next.length > 50) {
      next.shift();
    }
    this.undoStack.set(next);
    this.studyLink.pushUndoOwner('graph');
  }

  private formatGraphUndoDetail(action: GraphUndoAction): string | undefined {
    if (action.kind === 'create_node') {
      const n = this.nodes().find((item) => item.id === action.nodeId);
      return n ? `«${this.truncate(n.label, 34)}»` : undefined;
    }
    if (action.kind === 'batch_move_nodes') {
      return `${action.beforeNodes.length} conceptos`;
    }
    if (action.kind === 'update_node') {
      return `«${this.truncate(action.before.label, 34)}»`;
    }
    if (action.kind === 'delete_node') {
      return `«${this.truncate(action.node.label, 34)}»`;
    }
    if (action.kind === 'delete_nodes_batch') {
      const edgePart =
        action.edges.length > 0 ? ` y ${action.edges.length} conexión(es)` : '';
      return `${action.nodes.length} concepto(s)${edgePart}`;
    }
    if (action.kind === 'update_edge') {
      return action.before.relationLabel
        ? `Conexión «${this.truncate(action.before.relationLabel, 30)}»`
        : 'Conexión entre conceptos';
    }
    if (action.kind === 'delete_edge') {
      return action.edge.relationLabel
        ? `Conexión «${this.truncate(action.edge.relationLabel, 30)}»`
        : 'Conexión entre conceptos';
    }
    return 'Conexión entre conceptos';
  }

  async undoLastGraphAction(): Promise<void> {
    const len = this.undoStack().length;
    if (len === 0) return;
    await this.undoGraphActionAt(len - 1);
  }

  async undoAllGraphActions(): Promise<void> {
    if (this.undoBusy() || this.undoStack().length === 0) return;
    this.undoBusy.set(true);
    this.errorMessage.set(null);

    try {
      while (this.undoStack().length > 0) {
        const stack = this.undoStack();
        const action = stack[stack.length - 1];
        this.undoStack.set(stack.slice(0, -1));
        this.studyLink.popUndoOwner('graph');
        await this.executeSingleGraphUndo(action);
      }
    } catch {
      this.errorMessage.set('No se pudieron deshacer todos los cambios del mapa.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  async undoGraphActionAt(index: number): Promise<void> {
    const stack = this.undoStack();
    if (this.undoBusy() || index < 0 || index >= stack.length) return;

    const action = stack[index];
    this.undoStack.set(stack.filter((_, i) => i !== index));
    this.studyLink.popUndoOwner('graph');
    this.undoBusy.set(true);
    this.errorMessage.set(null);

    try {
      await this.executeSingleGraphUndo(action);
    } catch {
      this.errorMessage.set('No se pudo deshacer el cambio seleccionado del mapa.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  /** Maps previously deleted node IDs to their newly recreated IDs across sequential undo steps. */
  private readonly restoredNodeIdMap = new Map<string, string>();

  private resolveCurrentNodeId(id: string): string {
    let cur = id;
    const visited = new Set<string>();
    while (this.restoredNodeIdMap.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      cur = this.restoredNodeIdMap.get(cur)!;
    }
    return cur;
  }

  private async executeSingleGraphUndo(action: GraphUndoAction): Promise<void> {
    if (action.kind === 'create_node') {
      const targetId = this.resolveCurrentNodeId(action.nodeId);
      try {
        await firstValueFrom(this.graphApi.deleteNode(targetId));
      } catch {
        // Node may already have been deleted earlier
      }
      const nextNodes = this.nodes().filter((n) => n.id !== targetId);
      const nextEdges = this.edges().filter(
        (e) => e.fromNodeId !== targetId && e.toNodeId !== targetId,
      );
      this.nodes.set(nextNodes);
      this.edges.set(nextEdges);
      this.studyLink.setGraphSnapshot(nextNodes, nextEdges);
      return;
    }

    if (action.kind === 'batch_move_nodes') {
      let current = [...this.nodes()];
      for (const b of action.beforeNodes) {
        const targetId = this.resolveCurrentNodeId(b.id);
        if (!current.some((n) => n.id === targetId)) continue;
        const restored = await firstValueFrom(
          this.graphApi.updateNode(targetId, { posX: b.posX, posY: b.posY }),
        );
        current = current.map((n) => (n.id === restored.id ? restored : n));
      }
      this.nodes.set(current);
      this.studyLink.setGraphSnapshot(current, this.edges());
      return;
    }

    if (action.kind === 'update_node') {
      const b = action.before;
      const targetId = this.resolveCurrentNodeId(b.id);
      if (!this.nodes().some((n) => n.id === targetId)) return;
      const restored = await firstValueFrom(
        this.graphApi.updateNode(targetId, {
          label: b.label,
          summary: b.summary,
          posX: b.posX,
          posY: b.posY,
          styleJson: b.styleJson ?? null,
        }),
      );
      const nextNodes = this.nodes().map((n) => (n.id === restored.id ? restored : n));
      this.nodes.set(nextNodes);
      this.studyLink.setGraphSnapshot(nextNodes, this.edges());
      return;
    }

    if (action.kind === 'delete_node' || action.kind === 'delete_nodes_batch') {
      const nodesToRestore =
        action.kind === 'delete_node' ? [action.node] : action.nodes;
      let nextNodes = [...this.nodes()];
      let nextEdges = [...this.edges()];

      for (const old of nodesToRestore) {
        const recreated = await firstValueFrom(
          this.graphApi.createNode(this.lessonId, {
            label: old.label,
            summary: old.summary,
            sourceBlockId: old.sourceBlockId,
            sourceAnnotationId: old.sourceAnnotationId,
            sourcePageNumber: old.sourcePageNumber,
            sourcePdfFingerprint: old.sourcePdfFingerprint ?? null,
            sourceRectsJson: old.sourceRectsJson ?? null,
            styleJson: old.styleJson ?? null,
            posX: old.posX,
            posY: old.posY,
          }),
        );
        this.restoredNodeIdMap.set(old.id, recreated.id);
        nextNodes = [...nextNodes, recreated];
      }

      for (const e of action.edges) {
        const fromId = this.resolveCurrentNodeId(e.fromNodeId);
        const toId = this.resolveCurrentNodeId(e.toNodeId);
        if (
          fromId !== toId &&
          nextNodes.some((n) => n.id === fromId) &&
          nextNodes.some((n) => n.id === toId) &&
          !nextEdges.some(
            (ex) =>
              ex.fromNodeId === fromId &&
              ex.toNodeId === toId &&
              (ex.relationLabel ?? '') === (e.relationLabel ?? ''),
          )
        ) {
          const recreatedEdge = await firstValueFrom(
            this.graphApi.createEdge(this.lessonId, {
              fromNodeId: fromId,
              toNodeId: toId,
              relationLabel: e.relationLabel,
              styleJson: e.styleJson ?? null,
            }),
          );
          nextEdges = [...nextEdges, recreatedEdge];
        }
      }
      this.nodes.set(nextNodes);
      this.edges.set(nextEdges);
      this.studyLink.setGraphSnapshot(nextNodes, nextEdges);
      return;
    }

    if (action.kind === 'create_edge') {
      try {
        await firstValueFrom(this.graphApi.deleteEdge(action.edgeId));
      } catch {
        // Edge may already have been deleted earlier
      }
      const nextEdges = this.edges().filter((e) => e.id !== action.edgeId);
      this.edges.set(nextEdges);
      this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
      return;
    }

    if (action.kind === 'update_edge') {
      const b = action.before;
      if (!this.edges().some((e) => e.id === b.id)) return;
      const restored = await firstValueFrom(
        this.graphApi.updateEdge(b.id, {
          fromNodeId: this.resolveCurrentNodeId(b.fromNodeId),
          toNodeId: this.resolveCurrentNodeId(b.toNodeId),
          relationLabel: b.relationLabel,
          styleJson: b.styleJson ?? null,
        }),
      );
      const nextEdges = this.edges().map((e) => (e.id === restored.id ? restored : e));
      this.edges.set(nextEdges);
      this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
      return;
    }

    if (action.kind === 'delete_edge') {
      const e = action.edge;
      const fromId = this.resolveCurrentNodeId(e.fromNodeId);
      const toId = this.resolveCurrentNodeId(e.toNodeId);
      if (
        !this.nodes().some((n) => n.id === fromId) ||
        !this.nodes().some((n) => n.id === toId)
      ) {
        return;
      }
      const recreated = await firstValueFrom(
        this.graphApi.createEdge(this.lessonId, {
          fromNodeId: fromId,
          toNodeId: toId,
          relationLabel: e.relationLabel,
          styleJson: e.styleJson ?? null,
        }),
      );
      const nextEdges = [...this.edges(), recreated];
      this.edges.set(nextEdges);
      this.studyLink.setGraphSnapshot(this.nodes(), nextEdges);
    }
  }

  // --- Geometry Helpers ---
  getPortOffset(node: ConceptNode, port: EdgePortSide): { x: number; y: number } {
    const { rx, ry } = this.getNodeDims(node);
    if (port === 'top') return { x: 0, y: -ry };
    if (port === 'right') return { x: rx, y: 0 };
    if (port === 'bottom') return { x: 0, y: ry };
    if (port === 'left') return { x: -rx, y: 0 };
    return { x: 0, y: 0 };
  }

  getEndpointDragCoords(
    epDrag: EdgeEndpointDrag,
  ): { x1: number; y1: number; x2: number; y2: number } | null {
    const from = this.nodes().find((n) => n.id === epDrag.edge.fromNodeId);
    const to = this.nodes().find((n) => n.id === epDrag.edge.toNodeId);
    if (!from || !to) return null;
    const style = this.getEdgeStyle(epDrag.edge);
    const base = this.computeEdgeEndpoints(from, to, style);
    if (epDrag.end === 'start') {
      return { x1: epDrag.curX, y1: epDrag.curY, x2: base.x2, y2: base.y2 };
    }
    return { x1: base.x1, y1: base.y1, x2: epDrag.curX, y2: epDrag.curY };
  }

  buildCurvePath(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    curveType: EdgeCurveType,
    bendXOffset: number,
    bendYOffset: number,
  ): string {
    const midX = (x1 + x2) / 2 + bendXOffset;
    const midY = (y1 + y2) / 2 + bendYOffset;

    if (curveType === 'straight') {
      if (bendXOffset !== 0 || bendYOffset !== 0) {
        return `M ${x1} ${y1} L ${midX} ${midY} L ${x2} ${y2}`;
      }
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }

    if (curveType === 'orthogonal') {
      return `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
    }

    // Smooth quadratic curve controlled by midpoint bend handle
    const qx = 2 * midX - 0.5 * (x1 + x2);
    const qy = 2 * midY - 0.5 * (y1 + y2);
    return `M ${x1} ${y1} Q ${qx} ${qy} ${x2} ${y2}`;
  }

  private pointOnEdgePath(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    curveType: EdgeCurveType,
    bendXOffset: number,
    bendYOffset: number,
    t: number,
  ): { x: number; y: number } {
    const midX = (x1 + x2) / 2 + bendXOffset;
    const midY = (y1 + y2) / 2 + bendYOffset;

    if (curveType === 'straight') {
      if (bendXOffset !== 0 || bendYOffset !== 0) {
        return this.interpolatePolyline(
          [
            { x: x1, y: y1 },
            { x: midX, y: midY },
            { x: x2, y: y2 },
          ],
          t,
        );
      }
      return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t };
    }

    if (curveType === 'orthogonal') {
      return this.interpolatePolyline(
        [
          { x: x1, y: y1 },
          { x: midX, y: y1 },
          { x: midX, y: y2 },
          { x: x2, y: y2 },
        ],
        t,
      );
    }

    // Quadratic Bézier B(t) = (1-t)^2 P0 + 2(1-t)t Q + t^2 P2
    const qx = 2 * midX - 0.5 * (x1 + x2);
    const qy = 2 * midY - 0.5 * (y1 + y2);
    const u = 1 - t;
    return {
      x: u * u * x1 + 2 * u * t * qx + t * t * x2,
      y: u * u * y1 + 2 * u * t * qy + t * t * y2,
    };
  }

  private interpolatePolyline(
    pts: Array<{ x: number; y: number }>,
    t: number,
  ): { x: number; y: number } {
    const segLens: number[] = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      segLens.push(len);
      total += len;
    }
    if (total <= 0.001) return pts[0];
    let target = Math.max(0, Math.min(1, t)) * total;
    for (let i = 0; i < segLens.length; i += 1) {
      if (target <= segLens[i] || i === segLens.length - 1) {
        const localT = segLens[i] > 0.001 ? target / segLens[i] : 0;
        return {
          x: pts[i].x + (pts[i + 1].x - pts[i].x) * localT,
          y: pts[i].y + (pts[i + 1].y - pts[i].y) * localT,
        };
      }
      target -= segLens[i];
    }
    return pts[pts.length - 1];
  }

  private projectPointOntoEdgeT(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    curveType: EdgeCurveType,
    bendXOffset: number,
    bendYOffset: number,
  ): number {
    let bestT = 0.5;
    let bestDist = Infinity;
    for (let step = 15; step <= 85; step += 1) {
      const t = step / 100;
      const pt = this.pointOnEdgePath(x1, y1, x2, y2, curveType, bendXOffset, bendYOffset, t);
      const d = Math.hypot(px - pt.x, py - pt.y);
      if (d < bestDist) {
        bestDist = d;
        bestT = t;
      }
    }
    return Number(bestT.toFixed(2));
  }

  private computeEdgeEndpoints(
    from: ConceptNode,
    to: ConceptNode,
    style: ConceptEdgeStyle,
  ): { x1: number; y1: number; x2: number; y2: number } {
    const fx = this.getNodeX(from);
    const fy = this.getNodeY(from);
    const tx = this.getNodeX(to);
    const ty = this.getNodeY(to);
    const dx = tx - fx;
    const dy = ty - fy;

    const autoFromPort: EdgePortSide =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : dy >= 0 ? 'bottom' : 'top';
    const autoToPort: EdgePortSide =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'left' : 'right') : dy >= 0 ? 'top' : 'bottom';

    const fromPort = style.fromPort && style.fromPort !== 'auto' ? style.fromPort : autoFromPort;
    const toPort = style.toPort && style.toPort !== 'auto' ? style.toPort : autoToPort;

    const p1 = this.getPortOffset(from, fromPort);
    const p2 = this.getPortOffset(to, toPort);

    return {
      x1: fx + p1.x,
      y1: fy + p1.y,
      x2: tx + p2.x,
      y2: ty + p2.y,
    };
  }

  worldToViewportPos(
    worldX: number,
    worldY: number,
    boxW: number,
    boxH: number,
  ): { x: number; y: number } {
    const wrapper = this.wrapperRef?.nativeElement;
    const rect = wrapper?.getBoundingClientRect();
    const viewW = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const viewH = typeof window !== 'undefined' ? window.innerHeight : 800;

    const originX = rect ? rect.left + worldX * this.zoom() + this.panX() : viewW / 2;
    const originY = rect ? rect.top + worldY * this.zoom() + this.panY() : viewH / 2;

    const clampedW = Math.min(boxW, viewW - 24);
    const clampedH = Math.min(boxH, viewH - 24);

    return {
      x: Math.max(12, Math.min(viewW - clampedW - 12, Math.round(originX - clampedW / 2))),
      y: Math.max(12, Math.min(viewH - clampedH - 12, Math.round(originY - clampedH / 2))),
    };
  }

  worldToCanvasPercentOrPx(
    worldX: number,
    worldY: number,
    boxW: number,
    boxH: number,
  ): { x: number; y: number } {
    const wrapper = this.wrapperRef?.nativeElement;
    const maxW = wrapper ? wrapper.clientWidth : 800;
    const maxH = wrapper ? wrapper.clientHeight : 520;
    const screenX = worldX * this.zoom() + this.panX() - boxW / 2;
    const screenY = worldY * this.zoom() + this.panY() - boxH / 2;
    return {
      x: Math.max(10, Math.min(maxW - boxW - 10, Math.round(screenX))),
      y: Math.max(10, Math.min(maxH - boxH - 10, Math.round(screenY))),
    };
  }

  private clientToWorld(clientX: number, clientY: number): { x: number; y: number } | null {
    const svg = this.svgRef?.nativeElement;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.panX()) / this.zoom(),
      y: (clientY - rect.top - this.panY()) / this.zoom(),
    };
  }

  private findNodeAndNearestPort(
    wx: number,
    wy: number,
    excludeId: string,
  ): { node: ConceptNode; port: EdgePortSide } | null {
    for (const n of this.nodes()) {
      if (n.id === excludeId) continue;
      const nx = this.getNodeX(n);
      const ny = this.getNodeY(n);
      const d = this.getNodeDims(n);
      if (wx >= nx - d.rx - 14 && wx <= nx + d.rx + 14 && wy >= ny - d.ry - 14 && wy <= ny + d.ry + 14) {
        const ports: EdgePortSide[] = ['top', 'right', 'bottom', 'left'];
        let bestPort: EdgePortSide = 'auto';
        let bestDist = Infinity;
        for (const p of ports) {
          const off = this.getPortOffset(n, p);
          const dist = Math.hypot(wx - (nx + off.x), wy - (ny + off.y));
          if (dist < bestDist) {
            bestDist = dist;
            bestPort = p;
          }
        }
        return { node: n, port: bestPort };
      }
    }
    return null;
  }

  private clampMenuPosition(x: number, y: number, w: number, h: number): { x: number; y: number } {
    return {
      x: Math.max(8, Math.min(x, window.innerWidth - w - 12)),
      y: Math.max(8, Math.min(y, window.innerHeight - h - 12)),
    };
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
  }

  getNodeX(node: ConceptNode): number {
    if (typeof node.posX === 'number' && Number.isFinite(node.posX)) return node.posX;
    const idx = this.nodes().findIndex((n) => n.id === node.id);
    return 160 + (Math.max(0, idx) % 4) * 220;
  }

  getNodeY(node: ConceptNode): number {
    if (typeof node.posY === 'number' && Number.isFinite(node.posY)) return node.posY;
    const idx = this.nodes().findIndex((n) => n.id === node.id);
    return 110 + Math.floor(Math.max(0, idx) / 4) * 140;
  }

  truncate(text: string, maxLen: number): string {
    return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
  }
}
