import { Injectable } from '@angular/core';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import {
  AnnotationType,
  PdfAnnotationRect,
  PdfDrawingData,
  PdfDrawingShapeType,
  PdfDrawingVectorOp,
  TextAnnotation,
} from '../models/annotation.model';
import { stripNoteFormatting } from '../utils/note-format.util';

export interface ExternalPdfAnnotation {
  externalId: string;
  externalUid: string;
  geomUid: string;
  pageNumber: number;
  annotationType: AnnotationType;
  colorHex: string;
  rectsJson: PdfAnnotationRect[];
  selectedText: string | null;
  noteText: string | null;
  author: string | null;
  subtype: string;
  isFromNodaria: boolean;
  isFreeText: boolean;
  drawingData?: PdfDrawingData | null;
}

interface RawPdfJsAnnotation {
  id?: string;
  subtype?: string;
  rect?: number[];
  quadPoints?: number[] | Float32Array;
  color?: Uint8ClampedArray | number[] | null;
  interiorColor?: Uint8ClampedArray | number[] | null;
  opacity?: number;
  borderStyle?: { width?: number; style?: number; dashArray?: number[] };
  inkLists?: Array<Float32Array | number[]>;
  lineCoordinates?: number[] | Float32Array;
  lineEndings?: [string, string] | string[];
  vertices?: Float32Array | number[] | null;
  contents?: string;
  contentsObj?: { str?: string };
  title?: string;
  titleObj?: { str?: string };
}

const DRAWING_SUBTYPE_MAP: Record<string, PdfDrawingShapeType> = {
  Ink: 'ink',
  Circle: 'circle',
  Square: 'square',
  Line: 'line',
  PolyLine: 'polyline',
  Polygon: 'polygon',
  Stamp: 'stamp',
  StrikeOut: 'line',
};

const SUPPORTED_EXTERNAL_SUBTYPES = new Set([
  'Highlight',
  'Underline',
  'Squiggly',
  'StrikeOut',
  'Text',
  'FreeText',
  'Ink',
  'Circle',
  'Square',
  'Line',
  'PolyLine',
  'Polygon',
  'Stamp',
]);

export interface PdfBookmarkItem {
  id: string;
  title: string;
  pageNumber: number;
  destY?: number | null;
  children: PdfBookmarkItem[];
  expanded?: boolean;
  isCustom?: boolean;
}

export interface PdfSearchTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfSearchMatch {
  id: string;
  pageNumber: number;
  rects: PdfAnnotationRect[];
}

export interface ExportPdfResult {
  blob: Blob;
  usedFallback: boolean;
}

@Injectable({ providedIn: 'root' })
export class PdfAnnotationInteropService {
  private cachedPdfLibBlob: Blob | null = null;
  private cachedPdfLibPromise: Promise<PDFDocument | null> | null = null;

  private getOrLoadPdfLibDoc(sourceBlob: Blob | null | undefined): Promise<PDFDocument | null> {
    if (!sourceBlob) return Promise.resolve(null);
    if (this.cachedPdfLibBlob === sourceBlob && this.cachedPdfLibPromise) {
      return this.cachedPdfLibPromise;
    }
    this.cachedPdfLibBlob = sourceBlob;
    this.cachedPdfLibPromise = sourceBlob
      .arrayBuffer()
      .then((buf) =>
        PDFDocument.load(buf, {
          ignoreEncryption: true,
          throwOnInvalidObject: false,
          updateMetadata: false,
        }),
      )
      .catch(() => null);
    return this.cachedPdfLibPromise;
  }

  getDocumentFingerprint(pdfDoc: PDFDocumentProxy): string | undefined {
    const fps = (pdfDoc as unknown as { fingerprints?: Array<string | null> }).fingerprints;
    const first = fps?.find((fp): fp is string => typeof fp === 'string' && fp.length > 0);
    return first;
  }

  /**
   * Reads standard ISO 32000 annotations embedded inside a PDF page (from external PDF readers
   * or previously exported by Nodaria) and converts them to Nodaria's normalized 0..1 format.
   * When `sourceBlob` is supplied and the page contains drawings/shapes, also inspects raw
   * /AP appearance streams & indirect /InkList arrays via pdf-lib for pixel-faithful vector curves.
   */
  async extractPageExternalAnnotations(
    page: PDFPageProxy,
    pageNumber: number,
    sourceBlob?: Blob | null,
  ): Promise<ExternalPdfAnnotation[]> {
    const rawAnnotations = (await page.getAnnotations({
      intent: 'display',
    })) as RawPdfJsAnnotation[];

    if (!Array.isArray(rawAnnotations) || rawAnnotations.length === 0) {
      return [];
    }

    const viewport = page.getViewport({ scale: 1 });
    if (viewport.width <= 0 || viewport.height <= 0) {
      return [];
    }

    // Lazily inspect pdf-lib /AP appearance streams + indirect /InkList ONLY when page has drawings/shapes
    const hasAnyDrawing = rawAnnotations.some((r) => Boolean(DRAWING_SUBTYPE_MAP[r.subtype ?? '']));
    const pdfLibDrawings =
      hasAnyDrawing && sourceBlob
        ? await this.extractPdfLibPageDrawings(sourceBlob, pageNumber, viewport)
        : [];
    const usedPdfLibIndices = new Set<number>();

    // Extract normalized text boxes once per page so external highlights get their exact selectedText
    const pageTextItems = await this.extractPageNormalizedTextItems(page, viewport);

    const extracted: ExternalPdfAnnotation[] = [];

    for (let idx = 0; idx < rawAnnotations.length; idx += 1) {
      const raw = rawAnnotations[idx];
      const subtype = raw.subtype ?? '';
      if (!SUPPORTED_EXTERNAL_SUBTYPES.has(subtype)) {
        continue;
      }

      const author = this.extractAuthor(raw);
      const isFromNodaria = author === 'Nodaria';

      // Skip Nodaria's companion /Text sticky-note icon when paired with our /Highlight
      if (isFromNodaria && subtype === 'Text') {
        continue;
      }

      const drawingShapeType = DRAWING_SUBTYPE_MAP[subtype] ?? null;
      const rects = this.extractNormalizedRects(raw, viewport);

      const rawContents = this.extractContents(raw);
      let drawingData = drawingShapeType
        ? this.extractDrawingData(raw, drawingShapeType, viewport)
        : null;

      let resolvedColorOverride: string | null = null;
      let refinedRects = rects;

      if (drawingShapeType && pdfLibDrawings.length > 0) {
        const matchIdx = this.findMatchingPdfLibDrawingIndex(
          pdfLibDrawings,
          usedPdfLibIndices,
          drawingShapeType,
          rects[0] ?? { x: 0, y: 0, width: 0, height: 0 },
          raw.id,
        );
        if (matchIdx >= 0) {
          usedPdfLibIndices.add(matchIdx);
          const pl = pdfLibDrawings[matchIdx];
          if (pl.vectorOps.length > 0) {
            drawingData = {
              ...(drawingData ?? {
                shapeType: drawingShapeType,
                strokeWidthNorm: pl.strokeWidthNorm,
              }),
              vectorOps: pl.vectorOps,
              ...(pl.strokes.length > 0 ? { strokes: pl.strokes } : {}),
            };
          } else if (pl.strokes.length > 0 && (!drawingData?.strokes || drawingData.strokes.length === 0)) {
            drawingData = {
              ...(drawingData ?? {
                shapeType: drawingShapeType,
                strokeWidthNorm: pl.strokeWidthNorm,
              }),
              strokes: pl.strokes,
            };
          }
          if (pl.primaryColorHex) {
            resolvedColorOverride = pl.primaryColorHex;
          }
          if (pl.rect) {
            refinedRects = [pl.rect];
          }
        }
      }

      // Refine bounding box from extracted strokes when we don't have /AP vectorOps or when raw.rect was missing
      const finalRects =
        (refinedRects.length === 0 || !drawingData?.vectorOps?.length) &&
        drawingData?.strokes &&
        drawingData.strokes.length > 0
          ? this.ensureDrawingBoundingRect(refinedRects, drawingData.strokes)
          : refinedRects;

      if (finalRects.length === 0) {
        continue;
      }

      // Skip full-page background Stamp annotations (> 98% width & > 98% height)
      if (
        drawingShapeType === 'stamp' &&
        finalRects[0].width > 0.98 &&
        finalRects[0].height > 0.98
      ) {
        continue;
      }

      const isMarkup =
        subtype === 'Highlight' || subtype === 'Underline' || subtype === 'Squiggly';
      const isClosedShape =
        subtype === 'Circle' || subtype === 'Square' || subtype === 'Polygon';
      const extractedText =
        isMarkup || isClosedShape
          ? this.extractTextInsideRects(finalRects, pageTextItems)
          : null;

      // IMPORTANT: Never turn a Highlight/Underline into a sticky Note card just because
      // another PDF viewer copied the highlighted text into /Contents!
      let selectedText: string | null = extractedText;
      let noteText: string | null = rawContents;

      if (isMarkup) {
        if (rawContents && !selectedText) {
          selectedText = rawContents;
          noteText = null;
        } else if (
          rawContents &&
          selectedText &&
          this.isSameNormalizedText(rawContents, selectedText)
        ) {
          noteText = null;
        }
      }

      const annotationType = this.mapSubtypeToNodariaType(subtype);
      const colorHex = drawingData
        ? resolvedColorOverride ?? this.rgbArrayToDrawingHex(raw.color)
        : this.rgbArrayToHex(raw.color, annotationType);

      const first = finalRects[0];
      const geomKey = `${pageNumber}-${subtype}-${Math.round(first.x * 100)}-${Math.round(first.y * 100)}-${Math.round(first.width * 100)}`;
      const geomUid = `pdfgeom:${geomKey}`;
      const externalUid = raw.id ? `pdfext:${pageNumber}:${raw.id}` : geomUid;

      extracted.push({
        externalId: `${pageNumber}:${raw.id ?? idx}`,
        externalUid,
        geomUid,
        pageNumber,
        annotationType,
        colorHex,
        rectsJson: finalRects,
        selectedText,
        noteText,
        author,
        subtype,
        isFromNodaria,
        // Treat FreeText and any standalone external text callout as free text when imported from external readers
        isFreeText: subtype === 'FreeText' || (subtype === 'Text' && !isFromNodaria),
        drawingData,
      });
    }

    // Also emit any pdf-lib drawings on this page that pdf.js did not include in getAnnotations()
    if (pdfLibDrawings.length > 0) {
      for (let i = 0; i < pdfLibDrawings.length; i += 1) {
        if (usedPdfLibIndices.has(i)) continue;
        const pl = pdfLibDrawings[i];
        if (!pl.rect || (pl.vectorOps.length === 0 && pl.strokes.length === 0)) continue;
        if (pl.shapeType === 'stamp' && pl.rect.width > 0.98 && pl.rect.height > 0.98) continue;

        const first = pl.rect;
        const geomKey = `${pageNumber}-${pl.shapeType}-${Math.round(first.x * 100)}-${Math.round(first.y * 100)}-${Math.round(first.width * 100)}`;
        const geomUid = `pdfgeom:${geomKey}`;
        const externalUid = pl.refId ? `pdfext:${pageNumber}:${pl.refId}` : geomUid;

        extracted.push({
          externalId: `${pageNumber}:${pl.refId ?? `pl-${i}`}`,
          externalUid,
          geomUid,
          pageNumber,
          annotationType: 'highlight',
          colorHex: pl.primaryColorHex ?? '#16A34A',
          rectsJson: [pl.rect],
          selectedText: null,
          noteText: null,
          author: null,
          subtype: pl.shapeType,
          isFromNodaria: false,
          isFreeText: false,
          drawingData: {
            shapeType: pl.shapeType,
            strokeWidthNorm: pl.strokeWidthNorm,
            ...(pl.vectorOps.length > 0 ? { vectorOps: pl.vectorOps } : {}),
            ...(pl.strokes.length > 0 ? { strokes: pl.strokes } : {}),
          },
        });
      }
    }

    return extracted;
  }

  async extractAllDocumentExternalAnnotations(
    pdfDoc: PDFDocumentProxy,
    sourceBlob?: Blob | null,
  ): Promise<ExternalPdfAnnotation[]> {
    const all: ExternalPdfAnnotation[] = [];
    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const pageAnns = await this.extractPageExternalAnnotations(page, pageNum, sourceBlob);
      all.push(...pageAnns);
    }
    return all;
  }

  /**
   * Filters out embedded annotations that already match an existing Nodaria annotation
   * OR that were explicitly deleted by the user (`deletedExternalUids`).
   */
  filterUnimportedExternal(
    externalList: ExternalPdfAnnotation[],
    nodariaList: TextAnnotation[],
    deletedExternalUids: string[] = [],
  ): ExternalPdfAnnotation[] {
    const deletedSet = new Set(deletedExternalUids);
    return externalList.filter((ext) => {
      if (deletedSet.has(ext.externalUid) || deletedSet.has(ext.geomUid)) {
        return false;
      }
      if (this.matchesDeletedGeomSignature(ext, deletedExternalUids)) {
        return false;
      }
      return !nodariaList.some((existing) => this.isSimilarAnnotation(ext, existing));
    });
  }

  buildGeomSignatureForAnnotation(ann: TextAnnotation): string | null {
    return this.buildGeomSignaturesForAnnotation(ann)[0] ?? null;
  }

  /**
   * Builds geometric deletion signatures for BOTH the first line rect AND the union bounding box
   * of all rects so multi-line highlights/underlines match reliably in pdf-lib (/Rect + /QuadPoints)
   * and pdfjs-dist alike.
   */
  buildGeomSignaturesForAnnotation(ann: TextAnnotation): string[] {
    if (ann.pageNumber === null || !ann.rectsJson || ann.rectsJson.length === 0) {
      return [];
    }
    const sigs: string[] = [];
    const pushRect = (r: PdfAnnotationRect): void => {
      const sig = `pdfrect:${ann.pageNumber}:${Math.round(r.x * 100)}:${Math.round(r.y * 100)}:${Math.round(r.width * 100)}:${Math.round(r.height * 100)}`;
      if (!sigs.includes(sig)) {
        sigs.push(sig);
      }
    };
    pushRect(ann.rectsJson[0]);
    if (ann.rectsJson.length > 1) {
      pushRect(this.computeNormalizedUnionRect(ann.rectsJson));
    }
    return sigs;
  }

  private computeNormalizedUnionRect(rects: PdfAnnotationRect[]): PdfAnnotationRect {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of rects) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.width);
      maxY = Math.max(maxY, r.y + r.height);
    }
    return {
      x: this.clamp01(minX),
      y: this.clamp01(minY),
      width: this.clamp01(Math.max(0, maxX - minX)),
      height: this.clamp01(Math.max(0, maxY - minY)),
    };
  }

  /**
   * Extracts the hierarchical PDF Outlines / Bookmarks tree (ISO 32000-1 §12.3.3)
   * resolving each bookmark's target 1-based page number and optional vertical destination (0..1).
   */
  async extractDocumentBookmarks(pdfDoc: PDFDocumentProxy): Promise<PdfBookmarkItem[]> {
    try {
      const outline = await pdfDoc.getOutline();
      if (!Array.isArray(outline) || outline.length === 0) {
        return [];
      }

      const pageHeightCache = new Map<number, number>();
      const getPageHeight = async (pageNum: number): Promise<number> => {
        const cached = pageHeightCache.get(pageNum);
        if (cached !== undefined) return cached;
        try {
          const page = await pdfDoc.getPage(pageNum);
          const vp = page.getViewport({ scale: 1 });
          pageHeightCache.set(pageNum, vp.height || 792);
          return vp.height || 792;
        } catch {
          return 792;
        }
      };

      const resolveDest = async (
        dest: unknown,
      ): Promise<{ pageNumber: number; destY: number | null }> => {
        let destArray: unknown[] | null = null;
        if (typeof dest === 'string') {
          try {
            const resolved = await pdfDoc.getDestination(dest);
            if (Array.isArray(resolved)) {
              destArray = resolved;
            }
          } catch {
            destArray = null;
          }
        } else if (Array.isArray(dest)) {
          destArray = dest;
        }

        if (!destArray || destArray.length === 0) {
          return { pageNumber: 1, destY: null };
        }

        const pageRef = destArray[0];
        let pageNumber = 1;
        if (typeof pageRef === 'number') {
          pageNumber = Math.max(1, Math.min(pdfDoc.numPages, pageRef + 1));
        } else if (pageRef && typeof pageRef === 'object') {
          try {
            const idx = await pdfDoc.getPageIndex(pageRef as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
            pageNumber = Math.max(1, Math.min(pdfDoc.numPages, idx + 1));
          } catch {
            pageNumber = 1;
          }
        }

        let destY: number | null = null;
        const modeObj = destArray[1] as { name?: string } | undefined;
        const modeName = modeObj?.name ?? '';
        let pdfTop: number | null = null;
        if (modeName === 'XYZ' && typeof destArray[3] === 'number') {
          pdfTop = destArray[3];
        } else if ((modeName === 'FitH' || modeName === 'FitBH') && typeof destArray[2] === 'number') {
          pdfTop = destArray[2];
        } else if (modeName === 'FitR' && typeof destArray[5] === 'number') {
          pdfTop = destArray[5];
        }

        if (pdfTop !== null && Number.isFinite(pdfTop)) {
          const pageH = await getPageHeight(pageNumber);
          if (pageH > 0) {
            destY = Number(this.clamp01(1 - pdfTop / pageH).toFixed(4));
          }
        }

        return { pageNumber, destY };
      };

      const walk = async (
        nodes: Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
        prefix: string,
        depth: number,
      ): Promise<PdfBookmarkItem[]> => {
        const result: PdfBookmarkItem[] = [];
        for (let i = 0; i < nodes.length; i += 1) {
          const raw = nodes[i];
          const title = (raw.title ?? '').trim() || `Sección ${i + 1}`;
          const { pageNumber, destY } = await resolveDest(raw.dest);
          const id = `${prefix}-${i}`;
          const rawChildren = Array.isArray(raw.items)
            ? (raw.items as Array<{ title?: string; dest?: unknown; items?: unknown[] }>)
            : [];
          const children = rawChildren.length > 0 ? await walk(rawChildren, id, depth + 1) : [];
          result.push({
            id,
            title,
            pageNumber,
            destY,
            children,
            expanded: depth === 0 && nodes.length <= 16,
          });
        }
        return result;
      };

      return await walk(
        outline as Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
        'bm',
        0,
      );
    } catch {
      return [];
    }
  }

  /**
   * Embeds Nodaria annotations (and optional ISO 32000 /Outlines bookmarks) into a PDF,
   * while also stripping any external annotations deleted by the user.
   */
  async exportPdfWithAnnotations(
    sourceBlob: Blob,
    annotations: TextAnnotation[],
    touchedPages: number[] = [],
    deletedExternalUids: string[] = [],
    bookmarksToWrite: PdfBookmarkItem[] | null = null,
  ): Promise<ExportPdfResult> {
    try {
      const blob = await this.exportWithPdfLib(
        sourceBlob,
        annotations,
        deletedExternalUids,
        bookmarksToWrite,
      );
      return { blob, usedFallback: false };
    } catch (pdfLibErr) {
      console.warn(
        'pdf-lib no pudo reescribir el documento; usando guardado incremental compatible:',
        pdfLibErr,
      );
      const blob = await this.exportWithPdfJsIncremental(
        sourceBlob,
        annotations,
        touchedPages,
        deletedExternalUids,
      );
      return { blob, usedFallback: true };
    }
  }

  private async exportWithPdfLib(
    sourceBlob: Blob,
    annotations: TextAnnotation[],
    deletedExternalUids: string[] = [],
    bookmarksToWrite: PdfBookmarkItem[] | null = null,
  ): Promise<Blob> {
    const buffer = await sourceBlob.arrayBuffer();
    const pdfDoc = await PDFDocument.load(buffer, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    const pages = pdfDoc.getPages();
    const deletedSet = new Set(deletedExternalUids);

    const byPage = new Map<number, TextAnnotation[]>();
    for (const ann of annotations) {
      if (ann.pageNumber === null || !ann.rectsJson || ann.rectsJson.length === 0) {
        continue;
      }
      const list = byPage.get(ann.pageNumber) ?? [];
      list.push(ann);
      byPage.set(ann.pageNumber, list);
    }

    for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
      const pageNumber = pageIndex + 1;
      const page = pages[pageIndex];
      const pageAnnotations = byPage.get(pageNumber) ?? [];

      const existingAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);

      const cropBox = page.getCropBox();
      const mediaBox = page.getMediaBox();
      const box =
        cropBox && cropBox.width > 0 && cropBox.height > 0 ? cropBox : mediaBox;
      const rotation = ((page.getRotation().angle % 360) + 360) % 360;

      // Strip previous `nodaria-*` annotations AND any external annotations deleted by user
      let hadRemovedAnnots = false;
      const keptRefs: unknown[] = [];
      const removedRefSet = new Set<unknown>();

      if (existingAnnots) {
        for (let i = 0; i < existingAnnots.size(); i += 1) {
          const ref = existingAnnots.get(i);
          const dict = pdfDoc.context.lookupMaybe(ref, PDFDict);
          if (dict && this.isNodariaOwnedPdfDict(dict)) {
            hadRemovedAnnots = true;
            removedRefSet.add(ref);
            continue;
          }
          if (
            dict &&
            deletedExternalUids.length > 0 &&
            this.isDeletedExternalPdfDict(dict, pageNumber, box, rotation, deletedSet, deletedExternalUids)
          ) {
            hadRemovedAnnots = true;
            removedRefSet.add(ref);
            continue;
          }
          keptRefs.push(ref);
        }
      }

      // Also drop orphaned /Popup annotations whose /Parent annotation was deleted
      const finalKeptRefs =
        removedRefSet.size > 0
          ? keptRefs.filter((ref) => {
              const dict = pdfDoc.context.lookupMaybe(ref as PDFRef, PDFDict);
              if (!dict) return true;
              const subtype = dict.get(PDFName.of('Subtype'));
              if (subtype instanceof PDFName && subtype.decodeText() === 'Popup') {
                const parentRef = dict.get(PDFName.of('Parent'));
                if (parentRef && removedRefSet.has(parentRef)) {
                  hadRemovedAnnots = true;
                  return false;
                }
              }
              return true;
            })
          : keptRefs;

      if (!hadRemovedAnnots && pageAnnotations.length === 0) {
        continue;
      }

      const newAnnotsArray = pdfDoc.context.obj([]);
      for (const kept of finalKeptRefs) {
        newAnnotsArray.push(kept as Parameters<PDFArray['push']>[0]);
      }

      for (const ann of pageAnnotations) {
        if (ann.externalUid && ann.externalUid.startsWith('pdfext:')) {
          continue;
        }

        const rects = ann.rectsJson ?? [];
        if (rects.length === 0) {
          continue;
        }

        const pdfRects = rects.map((r) =>
          this.normalizedRectToPdfRect(r, box, rotation),
        );

        const bounds = this.computeUnionRect(pdfRects);
        const quadPoints = this.buildQuadPoints(pdfRects);
        const [r, g, b] = this.hexToRgbUnit(ann.colorHex);
        const plainNote = stripNoteFormatting(ann.noteText);
        const contentText = (plainNote || ann.selectedText || '').trim();
        const isFreeText = ann.noteFormatJson?.kind === 'free_text';
        const isDrawing =
          ann.noteFormatJson?.kind === 'drawing' && Boolean(ann.noteFormatJson?.drawing);
        const isFreeNote = Boolean(ann.noteFormatJson?.isFreeNote || isFreeText);
        const subtypeName =
          ann.annotationType === 'underline' ? 'Underline' : 'Highlight';
        const nmValue = `nodaria-${ann.id}`;

        // Standard ISO 32000 Drawing / Geometric Shape export (/Ink, /Circle, /Square, /Line, /PolyLine, /Polygon)
        if (isDrawing && ann.noteFormatJson?.drawing) {
          const drawingDict = this.buildPdfLibDrawingDict(
            pdfDoc,
            ann,
            ann.noteFormatJson.drawing,
            bounds,
            box,
            rotation,
            [r, g, b],
            nmValue,
            plainNote,
          );
          if (drawingDict) {
            newAnnotsArray.push(pdfDoc.context.register(drawingDict));
          }
          continue;
        }

        if (isFreeText && plainNote) {
          const freeRect = this.normalizedRectToPdfRect(
            {
              x: ann.noteFormatJson?.notePos?.x ?? rects[0].x,
              y: ann.noteFormatJson?.notePos?.y ?? rects[0].y,
              width: ann.noteFormatJson?.boxWidth ?? Math.max(0.18, rects[0].width),
              height: ann.noteFormatJson?.boxHeight ?? Math.max(0.05, rects[0].height),
            },
            box,
            rotation,
          );
          const fontSize = ann.noteFormatJson?.fontSizePx
            ? Math.max(8, Math.min(36, Math.round(ann.noteFormatJson.fontSizePx * 0.78)))
            : ann.noteFormatJson?.fontSize === 'lg'
              ? 13
              : ann.noteFormatJson?.fontSize === 'sm'
                ? 9
                : 11;

          // ISO 32000-1 §12.5.6.6:
          // - Border [0 0 0] + BS << /W 0 /S /S >> removes the rectangle outline in ALL external PDF readers!
          // - C [] (empty array) = transparent background; C [r g b] = background color ONLY (no border).
          const bgHex = ann.noteFormatJson?.bgColorHex;
          const colorArray = bgHex
            ? this.hexToRgbUnit(bgHex).map((v) => PDFNumber.of(v))
            : [];

          const freeTextDict = pdfDoc.context.obj({
            Type: PDFName.of('Annot'),
            Subtype: PDFName.of('FreeText'),
            NM: PDFString.of(nmValue),
            Rect: [
              PDFNumber.of(freeRect[0]),
              PDFNumber.of(freeRect[1]),
              PDFNumber.of(freeRect[2]),
              PDFNumber.of(freeRect[3]),
            ],
            Border: [PDFNumber.of(0), PDFNumber.of(0), PDFNumber.of(0)],
            BS: pdfDoc.context.obj({
              Type: PDFName.of('Border'),
              W: PDFNumber.of(0),
              S: PDFName.of('S'),
            }),
            C: colorArray,
            DA: PDFString.of(`/Helv ${fontSize} Tf 0.12 0.16 0.22 rg`),
            F: PDFNumber.of(4),
            T: PDFString.of('Nodaria'),
            Contents: PDFHexString.fromText(plainNote),
          });
          newAnnotsArray.push(pdfDoc.context.register(freeTextDict));
          continue;
        }

        if (!isFreeNote) {
          const markupDict = pdfDoc.context.obj({
            Type: PDFName.of('Annot'),
            Subtype: PDFName.of(subtypeName),
            NM: PDFString.of(nmValue),
            Rect: [
              PDFNumber.of(bounds[0]),
              PDFNumber.of(bounds[1]),
              PDFNumber.of(bounds[2]),
              PDFNumber.of(bounds[3]),
            ],
            QuadPoints: quadPoints.map((v) => PDFNumber.of(v)),
            C: [PDFNumber.of(r), PDFNumber.of(g), PDFNumber.of(b)],
            CA: PDFNumber.of(ann.annotationType === 'underline' ? 1 : 0.45),
            F: PDFNumber.of(4),
            T: PDFString.of('Nodaria'),
            Subj: PDFString.of(
              ann.annotationType === 'note'
                ? 'Nota Nodaria'
                : ann.annotationType === 'underline'
                  ? 'Subrayado Nodaria'
                  : 'Resaltado Nodaria',
            ),
            ...(contentText ? { Contents: PDFHexString.fromText(contentText) } : {}),
          });

          newAnnotsArray.push(pdfDoc.context.register(markupDict));
        }

        if (ann.annotationType === 'note' && plainNote) {
          const anchorRect = ann.noteFormatJson?.notePos
            ? this.normalizedRectToPdfRect(
                {
                  x: ann.noteFormatJson.notePos.x,
                  y: ann.noteFormatJson.notePos.y,
                  width: 0.04,
                  height: 0.04,
                },
                box,
                rotation,
              )
            : pdfRects[0];
          const iconSize = 18;
          const noteX1 =
            isFreeNote || ann.noteFormatJson?.notePos
              ? anchorRect[0]
              : Math.min(box.x + box.width - iconSize, anchorRect[2]);
          const noteY2 = Math.min(box.y + box.height, anchorRect[3]);
          const noteY1 = Math.max(box.y, noteY2 - iconSize);
          const noteX2 = noteX1 + iconSize;

          const stickyDict = pdfDoc.context.obj({
            Type: PDFName.of('Annot'),
            Subtype: PDFName.of('Text'),
            NM: PDFString.of(isFreeNote ? nmValue : `nodaria-note-${ann.id}`),
            Name: PDFName.of('Comment'),
            Rect: [
              PDFNumber.of(noteX1),
              PDFNumber.of(noteY1),
              PDFNumber.of(noteX2),
              PDFNumber.of(noteY2),
            ],
            C: [PDFNumber.of(r), PDFNumber.of(g), PDFNumber.of(b)],
            F: PDFNumber.of(4),
            T: PDFString.of('Nodaria'),
            Contents: PDFHexString.fromText(plainNote),
          });
          newAnnotsArray.push(pdfDoc.context.register(stickyDict));
        }
      }

      page.node.set(PDFName.of('Annots'), newAnnotsArray);
    }

    // Write ISO 32000-1 §12.3.3 /Outlines tree when bookmarks were modified/created in Nodaria
    if (bookmarksToWrite !== null) {
      this.writeOutlinesToPdfLibDoc(pdfDoc, pages, bookmarksToWrite);
    }

    const savedBytes = await pdfDoc.save({ useObjectStreams: false });
    return new Blob([savedBytes], { type: 'application/pdf' });
  }

  private writeOutlinesToPdfLibDoc(
    pdfDoc: PDFDocument,
    pages: ReturnType<PDFDocument['getPages']>,
    bookmarks: PdfBookmarkItem[],
  ): void {
    if (bookmarks.length === 0 || pages.length === 0) {
      pdfDoc.catalog.delete(PDFName.of('Outlines'));
      return;
    }

    const rootDict = pdfDoc.context.obj({
      Type: PDFName.of('Outlines'),
    });
    const rootRef = pdfDoc.context.register(rootDict);

    const buildLevel = (
      items: PdfBookmarkItem[],
      parentRef: PDFRef,
    ): { firstRef: PDFRef; lastRef: PDFRef; totalVisible: number } => {
      const refs: PDFRef[] = [];
      const dicts: PDFDict[] = [];
      let totalVisible = 0;

      for (const item of items) {
        const pageIdx = Math.max(0, Math.min(pages.length - 1, Math.floor(item.pageNumber) - 1));
        const page = pages[pageIdx];
        const crop = page.getCropBox();
        const media = page.getMediaBox();
        const box = crop && crop.width > 0 && crop.height > 0 ? crop : media;
        const normY = typeof item.destY === 'number' && Number.isFinite(item.destY)
          ? this.clamp01(item.destY)
          : 0.04;
        const pdfTopY = Number((box.y + box.height * (1 - normY)).toFixed(2));

        const itemDict = pdfDoc.context.obj({
          Title: PDFHexString.fromText(item.title),
          Parent: parentRef,
          Dest: [page.ref, PDFName.of('XYZ'), PDFNull, PDFNumber.of(pdfTopY), PDFNull],
        });
        const itemRef = pdfDoc.context.register(itemDict);
        refs.push(itemRef);
        dicts.push(itemDict);
        totalVisible += 1;

        if (item.children && item.children.length > 0) {
          const childInfo = buildLevel(item.children, itemRef);
          itemDict.set(PDFName.of('First'), childInfo.firstRef);
          itemDict.set(PDFName.of('Last'), childInfo.lastRef);
          itemDict.set(PDFName.of('Count'), PDFNumber.of(childInfo.totalVisible));
          totalVisible += childInfo.totalVisible;
        }
      }

      for (let i = 0; i < dicts.length; i += 1) {
        if (i > 0) {
          dicts[i].set(PDFName.of('Prev'), refs[i - 1]);
        }
        if (i < dicts.length - 1) {
          dicts[i].set(PDFName.of('Next'), refs[i + 1]);
        }
      }

      return {
        firstRef: refs[0],
        lastRef: refs[refs.length - 1],
        totalVisible,
      };
    };

    const top = buildLevel(bookmarks, rootRef);
    rootDict.set(PDFName.of('First'), top.firstRef);
    rootDict.set(PDFName.of('Last'), top.lastRef);
    rootDict.set(PDFName.of('Count'), PDFNumber.of(top.totalVisible));
    pdfDoc.catalog.set(PDFName.of('Outlines'), rootRef);
  }

  /**
   * Fallback writer using pdfjs-dist's native ISO 32000 Incremental Update engine (`saveDocument()`).
   */
  private async exportWithPdfJsIncremental(
    sourceBlob: Blob,
    annotations: TextAnnotation[],
    touchedPages: number[] = [],
    deletedExternalUids: string[] = [],
  ): Promise<Blob> {
    const tempUrl = URL.createObjectURL(sourceBlob);
    let tempDoc: PDFDocumentProxy | null = null;
    const deletedSet = new Set(deletedExternalUids);

    try {
      tempDoc = await pdfjsLib.getDocument({ url: tempUrl }).promise;
      const storage = tempDoc.annotationStorage;
      const prefix = 'pdfjs_internal_editor_';

      const byPage = new Map<number, TextAnnotation[]>();
      for (const p of touchedPages) {
        if (p >= 1 && p <= tempDoc.numPages && !byPage.has(p)) {
          byPage.set(p, []);
        }
      }
      for (const uid of deletedExternalUids) {
        const pageMatch = /^(?:pdfext|pdfrect):(\d+):/.exec(uid);
        if (pageMatch) {
          const p = Number(pageMatch[1]);
          if (p >= 1 && p <= tempDoc.numPages && !byPage.has(p)) {
            byPage.set(p, []);
          }
        }
      }
      for (const ann of annotations) {
        if (ann.pageNumber === null || !ann.rectsJson || ann.rectsJson.length === 0) {
          continue;
        }
        const list = byPage.get(ann.pageNumber) ?? [];
        list.push(ann);
        byPage.set(ann.pageNumber, list);
      }

      let editorCounter = 0;

      for (const [pageNumber, pageAnnotations] of byPage.entries()) {
        if (pageNumber < 1 || pageNumber > tempDoc.numPages) {
          continue;
        }

        const page = await tempDoc.getPage(pageNumber);
        const pageIndex = pageNumber - 1;
        const viewport = page.getViewport({ scale: 1 });

        const existingRaw = (await page.getAnnotations({
          intent: 'display',
        })) as RawPdfJsAnnotation[];
        for (const raw of existingRaw) {
          const author = this.extractAuthor(raw);
          const extUid = raw.id ? `pdfext:${pageNumber}:${raw.id}` : '';
          const shouldDeleteExternal =
            Boolean(raw.id) &&
            (deletedSet.has(extUid) ||
              this.matchesDeletedRawPdfJs(raw, pageNumber, viewport, deletedExternalUids));
          if ((author === 'Nodaria' || shouldDeleteExternal) && raw.id) {
            storage.setValue(`${prefix}del_${editorCounter++}`, {
              id: raw.id,
              deleted: true,
              pageIndex,
            });
          }
        }

        for (const ann of pageAnnotations) {
          if (ann.externalUid && ann.externalUid.startsWith('pdfext:')) {
            continue;
          }

          const rects = ann.rectsJson ?? [];
          if (rects.length === 0) {
            continue;
          }

          const pdfRects: Array<[number, number, number, number]> = rects.map((r) => {
            const topY =
              ann.annotationType === 'underline'
                ? Math.min(1, r.y + r.height * 0.82)
                : r.y;
            const bottomY = Math.min(1, r.y + r.height);

            const [px1, py1] = viewport.convertToPdfPoint(
              r.x * viewport.width,
              topY * viewport.height,
            );
            const [px2, py2] = viewport.convertToPdfPoint(
              Math.min(1, r.x + r.width) * viewport.width,
              bottomY * viewport.height,
            );
            return [
              Math.min(px1, px2),
              Math.min(py1, py2),
              Math.max(px1, px2),
              Math.max(py1, py2),
            ];
          });

          const bounds = this.computeUnionRect(pdfRects);
          const quadPoints = this.buildQuadPoints(pdfRects);
          const outlines = pdfRects.map(([x1, y1, x2, y2]) => [
            x1,
            y1,
            x2,
            y1,
            x2,
            y2,
            x1,
            y2,
          ]);
          const isFreeText = ann.noteFormatJson?.kind === 'free_text';
          const bgHex = ann.noteFormatJson?.bgColorHex;

          // For borderless transparent FreeText, do NOT paint a highlight background unless user chose bgColorHex
          if (!isFreeText || bgHex) {
            const rgb255 = this.hexToRgb255(isFreeText && bgHex ? bgHex : ann.colorHex);
            storage.setValue(`${prefix}hl_${editorCounter++}`, {
              annotationType: 9, // AnnotationEditorType.HIGHLIGHT
              pageIndex,
              color: rgb255,
              opacity: isFreeText ? 0.85 : ann.annotationType === 'underline' ? 0.9 : 0.42,
              rect: bounds,
              quadPoints,
              outlines,
              rotation: page.rotate || 0,
              user: 'Nodaria',
            });
          }

          const plainNote = stripNoteFormatting(ann.noteText);
          if (ann.annotationType === 'note' && plainNote) {
            const first = pdfRects[0];
            const noteWidth = Math.min(360, Math.max(120, first[2] - first[0]));
            const noteHeight = Math.max(28, first[3] - first[1]);
            const nx1 = first[0];
            const ny1 = isFreeText ? first[1] : first[3] + 4;
            const nx2 = nx1 + noteWidth;
            const ny2 = ny1 + noteHeight;
            const fontSize = ann.noteFormatJson?.fontSizePx
              ? Math.max(8, Math.min(36, Math.round(ann.noteFormatJson.fontSizePx * 0.78)))
              : 10;

            storage.setValue(`${prefix}ft_${editorCounter++}`, {
              annotationType: 3, // AnnotationEditorType.FREETEXT
              pageIndex,
              color: [31, 41, 55],
              fontSize,
              value: plainNote,
              rect: [nx1, ny1, nx2, ny2],
              rotation: page.rotate || 0,
              user: 'Nodaria',
            });
          }
        }
      }

      const savedBytes = await tempDoc.saveDocument();
      return new Blob([savedBytes], { type: 'application/pdf' });
    } finally {
      if (tempDoc) {
        await tempDoc.destroy();
      }
      URL.revokeObjectURL(tempUrl);
    }
  }

  private isNodariaOwnedPdfDict(dict: PDFDict): boolean {
    const nmObj = dict.get(PDFName.of('NM'));
    if (nmObj instanceof PDFString || nmObj instanceof PDFHexString) {
      const nmText = nmObj.decodeText();
      if (nmText.startsWith('nodaria-')) {
        return true;
      }
    }
    const authorObj = dict.get(PDFName.of('T'));
    if (authorObj instanceof PDFString || authorObj instanceof PDFHexString) {
      if (authorObj.decodeText() === 'Nodaria') {
        return true;
      }
    }
    return false;
  }

  private pdfBoxToNormalized(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    box: { x: number; y: number; width: number; height: number },
    rotation: number,
  ): PdfAnnotationRect {
    let nx: number;
    let ny: number;
    let nw: number;
    let nh: number;

    if (rotation === 90) {
      nx = (minY - box.y) / box.height;
      nw = (maxY - minY) / box.height;
      ny = (minX - box.x) / box.width;
      nh = (maxX - minX) / box.width;
    } else if (rotation === 180) {
      nx = 1 - (maxX - box.x) / box.width;
      nw = (maxX - minX) / box.width;
      ny = (minY - box.y) / box.height;
      nh = (maxY - minY) / box.height;
    } else if (rotation === 270) {
      nx = 1 - (maxY - box.y) / box.height;
      nw = (maxY - minY) / box.height;
      ny = 1 - (maxX - box.x) / box.width;
      nh = (maxX - minX) / box.width;
    } else {
      nx = (minX - box.x) / box.width;
      nw = (maxX - minX) / box.width;
      ny = 1 - (maxY - box.y) / box.height;
      nh = (maxY - minY) / box.height;
    }

    return { x: nx, y: ny, width: nw, height: nh };
  }

  private matchesAnyDeletedRectSig(
    candidates: PdfAnnotationRect[],
    pageNumber: number,
    deletedList: string[],
    posTol = 0.045,
    sizeTol = 0.055,
  ): boolean {
    if (candidates.length === 0) return false;
    for (const sig of deletedList) {
      const m = /^pdfrect:(\d+):(\d+):(\d+):(\d+):(\d+)$/.exec(sig);
      if (!m || Number(m[1]) !== pageNumber) {
        continue;
      }
      const sx = Number(m[2]) / 100;
      const sy = Number(m[3]) / 100;
      const sw = Number(m[4]) / 100;
      const sh = Number(m[5]) / 100;
      for (const c of candidates) {
        if (
          Math.abs(c.x - sx) <= posTol &&
          Math.abs(c.y - sy) <= posTol &&
          Math.abs(c.width - sw) <= sizeTol &&
          Math.abs(c.height - sh) <= sizeTol
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private isDeletedExternalPdfDict(
    dict: PDFDict,
    pageNumber: number,
    box: { x: number; y: number; width: number; height: number },
    rotation: number,
    deletedSet: Set<string>,
    deletedList: string[],
  ): boolean {
    const nmObj = dict.get(PDFName.of('NM'));
    if (nmObj instanceof PDFString || nmObj instanceof PDFHexString) {
      const nmText = nmObj.decodeText();
      if (deletedSet.has(nmText) || deletedSet.has(`pdfext:${pageNumber}:${nmText}`)) {
        return true;
      }
    }

    if (box.width <= 0 || box.height <= 0) {
      return false;
    }

    const candidates: PdfAnnotationRect[] = [];

    // 1. Check /Rect (union bounding box of all lines)
    const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
    if (rectArr && rectArr.size() >= 4) {
      const nums: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        const item = rectArr.get(i);
        if (item instanceof PDFNumber) {
          nums.push(item.asNumber());
        }
      }
      if (nums.length === 4) {
        candidates.push(
          this.pdfBoxToNormalized(
            Math.min(nums[0], nums[2]),
            Math.min(nums[1], nums[3]),
            Math.max(nums[0], nums[2]),
            Math.max(nums[1], nums[3]),
            box,
            rotation,
          ),
        );
      }
    }

    // 2. Also check first quad from /QuadPoints (critical for multi-line Highlights / Underlines!)
    const qpArr = dict.lookupMaybe(PDFName.of('QuadPoints'), PDFArray);
    if (qpArr && qpArr.size() >= 8) {
      const qp: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        const item = qpArr.get(i);
        if (item instanceof PDFNumber) {
          qp.push(item.asNumber());
        }
      }
      if (qp.length === 8) {
        const xs = [qp[0], qp[2], qp[4], qp[6]];
        const ys = [qp[1], qp[3], qp[5], qp[7]];
        candidates.push(
          this.pdfBoxToNormalized(
            Math.min(...xs),
            Math.min(...ys),
            Math.max(...xs),
            Math.max(...ys),
            box,
            rotation,
          ),
        );
      }
    }

    return this.matchesAnyDeletedRectSig(candidates, pageNumber, deletedList, 0.045, 0.055);
  }

  private matchesDeletedGeomSignature(
    ext: ExternalPdfAnnotation,
    deletedList: string[],
  ): boolean {
    if (ext.rectsJson.length === 0) return false;
    const candidates: PdfAnnotationRect[] = [ext.rectsJson[0]];
    if (ext.rectsJson.length > 1) {
      candidates.push(this.computeNormalizedUnionRect(ext.rectsJson));
    }
    return this.matchesAnyDeletedRectSig(candidates, ext.pageNumber, deletedList, 0.04, 0.05);
  }

  private matchesDeletedRawPdfJs(
    raw: RawPdfJsAnnotation,
    pageNumber: number,
    viewport: {
      width: number;
      height: number;
      convertToViewportRectangle: (rect: number[]) => number[];
    },
    deletedList: string[],
  ): boolean {
    const rects = this.extractNormalizedRects(raw, viewport);
    if (rects.length === 0) return false;
    const candidates: PdfAnnotationRect[] = [rects[0]];
    if (rects.length > 1) {
      candidates.push(this.computeNormalizedUnionRect(rects));
    }
    return this.matchesAnyDeletedRectSig(candidates, pageNumber, deletedList, 0.04, 0.05);
  }

  private extractNormalizedRects(
    raw: RawPdfJsAnnotation,
    viewport: {
      width: number;
      height: number;
      convertToViewportRectangle: (rect: number[]) => number[];
    },
  ): PdfAnnotationRect[] {
    const rects: PdfAnnotationRect[] = [];

    if (raw.quadPoints && raw.quadPoints.length >= 8) {
      const qp = Array.from(raw.quadPoints);
      for (let i = 0; i + 7 < qp.length; i += 8) {
        const xs = [qp[i], qp[i + 2], qp[i + 4], qp[i + 6]];
        const ys = [qp[i + 1], qp[i + 3], qp[i + 5], qp[i + 7]];
        const pdfRect = [
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ];
        const norm = this.pdfRectToNormalized(pdfRect, viewport);
        if (norm) {
          rects.push(norm);
        }
      }
    }

    if (rects.length === 0 && Array.isArray(raw.rect) && raw.rect.length === 4) {
      const norm = this.pdfRectToNormalized(raw.rect, viewport);
      if (norm) {
        rects.push(norm);
      }
    }

    return rects;
  }

  private pdfRectToNormalized(
    pdfRect: number[],
    viewport: {
      width: number;
      height: number;
      convertToViewportRectangle: (rect: number[]) => number[];
    },
  ): PdfAnnotationRect | null {
    const vpRect = viewport.convertToViewportRectangle(pdfRect);
    const minX = this.clamp01(Math.min(vpRect[0], vpRect[2]) / viewport.width);
    const maxX = this.clamp01(Math.max(vpRect[0], vpRect[2]) / viewport.width);
    const minY = this.clamp01(Math.min(vpRect[1], vpRect[3]) / viewport.height);
    const maxY = this.clamp01(Math.max(vpRect[1], vpRect[3]) / viewport.height);

    const rawWidth = maxX - minX;
    const rawHeight = maxY - minY;

    // Only reject truly degenerate zero-area points; preserve thin horizontal/vertical lines!
    if (rawWidth <= 0.001 && rawHeight <= 0.001) {
      return null;
    }

    const width = Number(Math.min(1 - minX, Math.max(0.008, rawWidth)).toFixed(4));
    const height = Number(Math.min(1 - minY, Math.max(0.008, rawHeight)).toFixed(4));

    return {
      x: Number(minX.toFixed(4)),
      y: Number(minY.toFixed(4)),
      width,
      height,
    };
  }

  private normalizedRectToPdfRect(
    rect: PdfAnnotationRect,
    box: { x: number; y: number; width: number; height: number },
    rotation: number,
  ): [number, number, number, number] {
    const x1n = rect.x;
    const x2n = Math.min(1, rect.x + rect.width);
    const y1n = rect.y;
    const y2n = Math.min(1, rect.y + rect.height);

    let px1: number;
    let py1: number;
    let px2: number;
    let py2: number;

    if (rotation === 90) {
      px1 = box.x + y1n * box.width;
      px2 = box.x + y2n * box.width;
      py1 = box.y + x1n * box.height;
      py2 = box.y + x2n * box.height;
    } else if (rotation === 180) {
      px1 = box.x + (1 - x2n) * box.width;
      px2 = box.x + (1 - x1n) * box.width;
      py1 = box.y + y1n * box.height;
      py2 = box.y + y2n * box.height;
    } else if (rotation === 270) {
      px1 = box.x + (1 - y2n) * box.width;
      px2 = box.x + (1 - y1n) * box.width;
      py1 = box.y + (1 - x2n) * box.height;
      py2 = box.y + (1 - x1n) * box.height;
    } else {
      px1 = box.x + x1n * box.width;
      px2 = box.x + x2n * box.width;
      py1 = box.y + (1 - y2n) * box.height;
      py2 = box.y + (1 - y1n) * box.height;
    }

    return [
      Math.min(px1, px2),
      Math.min(py1, py2),
      Math.max(px1, px2),
      Math.max(py1, py2),
    ];
  }

  private computeUnionRect(
    rects: Array<[number, number, number, number]>,
  ): [number, number, number, number] {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const [x1, y1, x2, y2] of rects) {
      minX = Math.min(minX, x1);
      minY = Math.min(minY, y1);
      maxX = Math.max(maxX, x2);
      maxY = Math.max(maxY, y2);
    }

    return [minX, minY, maxX, maxY];
  }

  private buildQuadPoints(rects: Array<[number, number, number, number]>): number[] {
    const points: number[] = [];
    for (const [x1, y1, x2, y2] of rects) {
      points.push(x1, y2, x2, y2, x1, y1, x2, y1);
    }
    return points;
  }

  async extractPageTextItemsForSearch(page: PDFPageProxy): Promise<PdfSearchTextItem[]> {
    const viewport = page.getViewport({ scale: 1 });
    if (viewport.width <= 0 || viewport.height <= 0) {
      return [];
    }
    const items = await this.extractPageNormalizedTextItems(page, viewport);
    items.sort((a, b) => (Math.abs(a.y - b.y) > 0.012 ? a.y - b.y : a.x - b.x));
    return items;
  }

  /**
   * Finds all occurrences of `query` across a page's normalized text items (including multi-word
   * phrases spanning multiple PDF TextItems) and returns exact 0..1 highlight rectangles for each match.
   */
  findMatchesInPageTextItems(
    items: PdfSearchTextItem[],
    pageNumber: number,
    rawQuery: string,
    caseSensitive: boolean,
  ): PdfSearchMatch[] {
    const query = rawQuery.replace(/\s+/g, ' ').trim();
    if (!query || items.length === 0) {
      return [];
    }

    const parts: string[] = [];
    const charMap: Array<{ itemIdx: number; charIdx: number } | null> = [];

    for (let idx = 0; idx < items.length; idx += 1) {
      const str = items[idx].str;
      if (parts.length > 0) {
        parts.push(' ');
        charMap.push(null);
      }
      parts.push(str);
      for (let c = 0; c < str.length; c += 1) {
        charMap.push({ itemIdx: idx, charIdx: c });
      }
    }

    const fullText = parts.join('');
    const haystack = caseSensitive ? fullText : fullText.toLowerCase();
    const needle = caseSensitive ? query : query.toLowerCase();

    const matches: PdfSearchMatch[] = [];
    const offsetCache = new Map<number, number[]>();
    const getOffsets = (itemIdx: number): number[] => {
      let cached = offsetCache.get(itemIdx);
      if (!cached) {
        cached = this.computeCharOffsetsNormalized(items[itemIdx].str);
        offsetCache.set(itemIdx, cached);
      }
      return cached;
    };

    let fromIndex = 0;
    let matchCounter = 0;
    while (fromIndex <= haystack.length - needle.length) {
      const hitIdx = haystack.indexOf(needle, fromIndex);
      if (hitIdx === -1) break;
      const hitEnd = hitIdx + needle.length;
      fromIndex = hitIdx + Math.max(1, needle.length);

      // Group covered character ranges per TextItem
      const rangesByItem = new Map<number, { start: number; end: number }>();
      for (let pos = hitIdx; pos < hitEnd; pos += 1) {
        const mapped = charMap[pos];
        if (!mapped) continue;
        const cur = rangesByItem.get(mapped.itemIdx);
        if (!cur) {
          rangesByItem.set(mapped.itemIdx, { start: mapped.charIdx, end: mapped.charIdx + 1 });
        } else {
          cur.start = Math.min(cur.start, mapped.charIdx);
          cur.end = Math.max(cur.end, mapped.charIdx + 1);
        }
      }

      const rects: PdfAnnotationRect[] = [];
      for (const [itemIdx, range] of rangesByItem.entries()) {
        const item = items[itemIdx];
        const offsets = getOffsets(itemIdx);
        const rx = item.x + offsets[range.start] * item.width;
        const rxEnd = item.x + offsets[Math.min(item.str.length, range.end)] * item.width;
        const rw = Math.max(0.004, rxEnd - rx);
        rects.push({
          x: Number(this.clamp01(rx).toFixed(4)),
          y: Number(this.clamp01(item.y).toFixed(4)),
          width: Number(this.clamp01(rw).toFixed(4)),
          height: Number(this.clamp01(Math.max(0.01, item.height)).toFixed(4)),
        });
      }

      if (rects.length > 0) {
        matches.push({
          id: `sm-${pageNumber}-${matchCounter++}`,
          pageNumber,
          rects,
        });
      }
    }

    return matches;
  }

  async extractTextForRectsOnPage(
    page: PDFPageProxy,
    rects: PdfAnnotationRect[],
  ): Promise<string | null> {
    const viewport = page.getViewport({ scale: 1 });
    if (viewport.width <= 0 || viewport.height <= 0 || rects.length === 0) {
      return null;
    }
    const items = await this.extractPageNormalizedTextItems(page, viewport);
    return this.extractTextInsideRects(rects, items);
  }

  private async extractPageNormalizedTextItems(
    page: PDFPageProxy,
    viewport: {
      width: number;
      height: number;
      convertToViewportRectangle: (rect: number[]) => number[];
    },
  ): Promise<Array<{ str: string; x: number; y: number; width: number; height: number }>> {
    try {
      const content = await page.getTextContent();
      const result: Array<{ str: string; x: number; y: number; width: number; height: number }> = [];
      for (const rawItem of content.items) {
        const item = rawItem as {
          str?: string;
          transform?: number[];
          width?: number;
          height?: number;
        };
        if (!item.str || !item.str.trim() || !Array.isArray(item.transform) || item.transform.length < 6) {
          continue;
        }
        const tx = item.transform[4];
        const ty = item.transform[5];
        const w = item.width && item.width > 0 ? item.width : Math.abs(item.transform[0]) * item.str.length * 0.5;
        const h = item.height && item.height > 0 ? item.height : Math.hypot(item.transform[2], item.transform[3]) || 10;
        const norm = this.pdfRectToNormalized([tx, ty, tx + w, ty + h], viewport);
        if (norm) {
          result.push({ str: item.str, ...norm });
        }
      }
      return result;
    } catch {
      return [];
    }
  }

  private measureCtx: CanvasRenderingContext2D | null = null;

  private getMeasureContext(): CanvasRenderingContext2D | null {
    if (this.measureCtx) return this.measureCtx;
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.font = '14px Georgia, "Times New Roman", serif';
      this.measureCtx = ctx;
    }
    return this.measureCtx;
  }

  /**
   * Computes cumulative normalized x-positions (0..1) for every character in `str`
   * using real proportional font metrics scaled to the PDF TextItem width.
   */
  private computeCharOffsetsNormalized(str: string): number[] {
    const offsets: number[] = new Array(str.length + 1);
    offsets[0] = 0;
    const ctx = this.getMeasureContext();
    let total = 0;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i];
      const w = ctx ? Math.max(0.5, ctx.measureText(ch).width) : ch === ' ' ? 4 : 8;
      total += w;
      offsets[i + 1] = total;
    }
    const denom = total > 0 ? total : 1;
    for (let i = 0; i <= str.length; i += 1) {
      offsets[i] /= denom;
    }
    return offsets;
  }

  private extractTextInsideRects(
    rects: PdfAnnotationRect[],
    items: Array<{ str: string; x: number; y: number; width: number; height: number }>,
  ): string | null {
    if (rects.length === 0 || items.length === 0) {
      return null;
    }
    const matched: Array<{ str: string; x: number; y: number }> = [];
    for (const item of items) {
      const pieces: Array<{ str: string; x: number }> = [];

      for (const r of rects) {
        const yOverlap = Math.min(r.y + r.height, item.y + item.height) - Math.max(r.y, item.y);
        const minH = Math.max(1e-6, Math.min(r.height, item.height));
        if (yOverlap / minH < 0.42) {
          continue;
        }

        const xStart = Math.max(r.x, item.x);
        const xEnd = Math.min(r.x + r.width, item.x + item.width);
        const xOverlap = xEnd - xStart;
        if (xOverlap <= 0) {
          continue;
        }

        const itemW = Math.max(1e-6, item.width);
        const coverage = xOverlap / itemW;

        // Fully covered TextItem -> take whole string cleanly
        if (coverage >= 0.92 && xStart <= item.x + 0.003 && xEnd >= item.x + item.width - 0.003) {
          pieces.push({ str: item.str, x: item.x });
          continue;
        }

        // Partially covered TextItem -> pick ONLY characters whose center lies inside the highlight rect
        const offsets = this.computeCharOffsetsNormalized(item.str);
        // Tiny inward epsilon so adjacent non-highlighted letters (like trailing "s.") don't bleed in
        const inset = Math.min(0.0025, r.width * 0.04);
        const leftBound = r.x + inset;
        const rightBound = r.x + r.width - inset;

        let firstChar = -1;
        let lastChar = -1;
        for (let ci = 0; ci < item.str.length; ci += 1) {
          const cLeft = item.x + offsets[ci] * itemW;
          const cRight = item.x + offsets[ci + 1] * itemW;
          const cMid = (cLeft + cRight) / 2;
          if (cMid >= leftBound && cMid <= rightBound) {
            if (firstChar === -1) firstChar = ci;
            lastChar = ci;
          }
        }

        if (firstChar === -1 || lastChar === -1) {
          continue;
        }

        // Complete a word ONLY when most of that edge word (>=55%) is already inside the highlight
        let cStart = firstChar;
        let cEnd = lastChar + 1;

        if (cStart > 0 && /\w/.test(item.str[cStart]) && /\w/.test(item.str[cStart - 1])) {
          let wordStart = cStart;
          while (wordStart > 0 && /\w/.test(item.str[wordStart - 1])) wordStart -= 1;
          let wordEnd = cStart;
          while (wordEnd < item.str.length && /\w/.test(item.str[wordEnd])) wordEnd += 1;
          const insideLen = Math.min(cEnd, wordEnd) - cStart;
          const wordLen = Math.max(1, wordEnd - wordStart);
          if (insideLen / wordLen >= 0.55) {
            cStart = wordStart;
          } else {
            // Skip stray 1-2 trailing chars from previous word (e.g. "s.")
            cStart = wordEnd;
            while (cStart < cEnd && /[\s.,;:!?)]/.test(item.str[cStart])) cStart += 1;
          }
        }

        if (cEnd < item.str.length && /\w/.test(item.str[cEnd - 1]) && /\w/.test(item.str[cEnd])) {
          let wordStart = cEnd - 1;
          while (wordStart > 0 && /\w/.test(item.str[wordStart - 1])) wordStart -= 1;
          let wordEnd = cEnd;
          while (wordEnd < item.str.length && /\w/.test(item.str[wordEnd])) wordEnd += 1;
          const insideLen = cEnd - Math.max(cStart, wordStart);
          const wordLen = Math.max(1, wordEnd - wordStart);
          if (insideLen / wordLen >= 0.55) {
            cEnd = wordEnd;
          } else {
            cEnd = wordStart;
            while (cEnd > cStart && /[\s(]/.test(item.str[cEnd - 1])) cEnd -= 1;
          }
        }

        const sliced = item.str.slice(cStart, cEnd).trim();
        if (sliced.length > 0) {
          pieces.push({ str: sliced, x: xStart });
        }
      }

      if (pieces.length > 0) {
        pieces.sort((a, b) => a.x - b.x);
        const deduped = pieces.map((p) => p.str).join(' ').replace(/\s+/g, ' ').trim();
        if (deduped) {
          matched.push({ str: deduped, x: pieces[0].x, y: item.y });
        }
      }
    }

    if (matched.length === 0) {
      return null;
    }

    matched.sort((a, b) => (Math.abs(a.y - b.y) > 0.012 ? a.y - b.y : a.x - b.x));
    const joined = matched
      .map((m) => m.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return joined.length > 0 ? joined : null;
  }

  private isSameNormalizedText(a: string, b: string): boolean {
    const clean = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
    const ca = clean(a);
    const cb = clean(b);
    return ca === cb || cb.includes(ca) || ca.includes(cb);
  }

  private mapSubtypeToNodariaType(subtype: string): AnnotationType {
    if (subtype === 'Underline' || subtype === 'Squiggly') {
      return 'underline';
    }
    if (subtype === 'Text' || subtype === 'FreeText') {
      return 'note';
    }
    return 'highlight';
  }

  private extractContents(raw: RawPdfJsAnnotation): string | null {
    const text = (raw.contentsObj?.str ?? raw.contents ?? '').trim();
    return text.length > 0 ? text : null;
  }

  private extractAuthor(raw: RawPdfJsAnnotation): string | null {
    const author = (raw.titleObj?.str ?? raw.title ?? '').trim();
    return author.length > 0 ? author : null;
  }

  private rgbArrayToHex(
    color: Uint8ClampedArray | number[] | null | undefined,
    type: AnnotationType,
  ): string {
    if (!color || color.length < 3) {
      return type === 'underline' ? '#BFDBFE' : '#FEF08A';
    }
    const maxVal = Math.max(color[0], color[1], color[2]);
    const scale = maxVal <= 1 ? 255 : 1;
    const toHex = (n: number) =>
      Math.max(0, Math.min(255, Math.round(n * scale)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(color[0])}${toHex(color[1])}${toHex(color[2])}`.toUpperCase();
  }

  private hexToRgbUnit(hex: string): [number, number, number] {
    const clean = hex.replace('#', '').trim();
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16) / 255;
      const g = parseInt(clean[1] + clean[1], 16) / 255;
      const b = parseInt(clean[2] + clean[2], 16) / 255;
      return [r, g, b];
    }
    if (clean.length >= 6) {
      const r = parseInt(clean.slice(0, 2), 16) / 255;
      const g = parseInt(clean.slice(2, 4), 16) / 255;
      const b = parseInt(clean.slice(4, 6), 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b];
      }
    }
    return [0.996, 0.941, 0.541];
  }

  private hexToRgb255(hex: string): [number, number, number] {
    const [r, g, b] = this.hexToRgbUnit(hex);
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  private rgbArrayToDrawingHex(color?: Uint8ClampedArray | number[] | null): string {
    if (!color || color.length < 3) {
      return '#16A34A';
    }
    const maxVal = Math.max(color[0], color[1], color[2]);
    const scale = maxVal <= 1 ? 255 : 1;
    const toHex = (n: number) =>
      Math.max(0, Math.min(255, Math.round(n * scale)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(color[0])}${toHex(color[1])}${toHex(color[2])}`.toUpperCase();
  }

  private extractDrawingData(
    raw: RawPdfJsAnnotation,
    shapeType: PdfDrawingShapeType,
    viewport: {
      width: number;
      height: number;
      convertToViewportPoint: (x: number, y: number) => number[];
    },
  ): PdfDrawingData {
    const borderWidth =
      typeof raw.borderStyle?.width === 'number' && raw.borderStyle.width > 0
        ? raw.borderStyle.width
        : 2;
    const strokeWidthNorm = Number(
      Math.max(0.0018, Math.min(0.025, borderWidth / Math.max(1, viewport.width))).toFixed(5),
    );
    const opacity =
      typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)
        ? Number(this.clamp01(raw.opacity).toFixed(2))
        : 1;
    const dashed =
      raw.borderStyle?.style === 2 ||
      (Array.isArray(raw.borderStyle?.dashArray) && raw.borderStyle!.dashArray!.length > 0);
    const fillColorHex =
      raw.interiorColor && raw.interiorColor.length >= 3
        ? this.rgbArrayToDrawingHex(raw.interiorColor)
        : null;

    const toNormPt = (px: number, py: number): [number, number] => {
      const [vx, vy] = viewport.convertToViewportPoint(px, py);
      return [
        Number(this.clamp01(vx / viewport.width).toFixed(4)),
        Number(this.clamp01(vy / viewport.height).toFixed(4)),
      ];
    };

    const downsampleStroke = (pts: Array<[number, number]>): Array<[number, number]> => {
      if (pts.length <= 40) return pts;
      const out: Array<[number, number]> = [pts[0]];
      const minDist = pts.length > 200 ? 0.003 : 0.0016;
      for (let i = 1; i < pts.length - 1; i += 1) {
        const prev = out[out.length - 1];
        const cur = pts[i];
        if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) >= minDist) {
          out.push(cur);
        }
      }
      out.push(pts[pts.length - 1]);
      return out;
    };

    const strokes: Array<Array<[number, number]>> = [];

    if (shapeType === 'ink' && Array.isArray(raw.inkLists)) {
      for (const list of raw.inkLists) {
        if (!list || list.length < 2) continue;
        const pts: Array<[number, number]> = [];
        for (let i = 0; i + 1 < list.length; i += 2) {
          pts.push(toNormPt(list[i], list[i + 1]));
        }
        if (pts.length >= 2) {
          strokes.push(downsampleStroke(pts));
        }
      }
    } else if (shapeType === 'line' && raw.lineCoordinates && raw.lineCoordinates.length >= 4) {
      const lc = raw.lineCoordinates;
      strokes.push([toNormPt(lc[0], lc[1]), toNormPt(lc[2], lc[3])]);
    } else if (
      (shapeType === 'polyline' || shapeType === 'polygon') &&
      raw.vertices &&
      raw.vertices.length >= 4
    ) {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i + 1 < raw.vertices.length; i += 2) {
        pts.push(toNormPt(raw.vertices[i], raw.vertices[i + 1]));
      }
      if (pts.length >= 2) {
        strokes.push(pts);
      }
    }

    const lineEndings: [string, string] | undefined =
      Array.isArray(raw.lineEndings) && raw.lineEndings.length >= 2
        ? [String(raw.lineEndings[0] || 'None'), String(raw.lineEndings[1] || 'None')]
        : undefined;

    return {
      shapeType,
      strokeWidthNorm,
      opacity,
      ...(dashed ? { dashed: true } : {}),
      ...(fillColorHex ? { fillColorHex } : {}),
      ...(strokes.length > 0 ? { strokes } : {}),
      ...(lineEndings ? { lineEndings } : {}),
    };
  }

  private ensureDrawingBoundingRect(
    fallbackRects: PdfAnnotationRect[],
    strokes: Array<Array<[number, number]>>,
  ): PdfAnnotationRect[] {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of strokes) {
      for (const [x, y] of s) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    if (!Number.isFinite(minX)) return fallbackRects;
    const pad = 0.006;
    const x = this.clamp01(minX - pad);
    const y = this.clamp01(minY - pad);
    const w = this.clamp01(Math.max(0.014, maxX - minX + pad * 2));
    const h = this.clamp01(Math.max(0.014, maxY - minY + pad * 2));
    return [
      {
        x: Number(x.toFixed(4)),
        y: Number(y.toFixed(4)),
        width: Number(Math.min(1 - x, w).toFixed(4)),
        height: Number(Math.min(1 - y, h).toFixed(4)),
      },
    ];
  }

  private normalizedPointToPdfPoint(
    nx: number,
    ny: number,
    box: { x: number; y: number; width: number; height: number },
    rotation: number,
  ): [number, number] {
    if (rotation === 90) {
      return [box.x + ny * box.width, box.y + nx * box.height];
    }
    if (rotation === 180) {
      return [box.x + (1 - nx) * box.width, box.y + ny * box.height];
    }
    if (rotation === 270) {
      return [box.x + (1 - ny) * box.width, box.y + (1 - nx) * box.height];
    }
    return [box.x + nx * box.width, box.y + (1 - ny) * box.height];
  }

  private extractStrokesFromVectorOps(
    drawing: PdfDrawingData,
    currentBox?: PdfAnnotationRect,
  ): Array<Array<[number, number]>> {
    const ops = drawing.vectorOps ?? [];
    if (ops.length === 0) return [];
    const orig = drawing.origBox;
    const scaleX = orig && currentBox && orig.width > 1e-5 ? currentBox.width / orig.width : 1;
    const scaleY = orig && currentBox && orig.height > 1e-5 ? currentBox.height / orig.height : 1;
    const offX = drawing.offsetX ?? 0;
    const offY = drawing.offsetY ?? 0;

    const mapPt = (sx: number, sy: number): [number, number] => {
      let nx = sx / 1000;
      let ny = sy / 1000;
      if (orig && currentBox) {
        nx = currentBox.x + (nx - orig.x) * scaleX;
        ny = currentBox.y + (ny - orig.y) * scaleY;
      } else {
        nx += offX;
        ny += offY;
      }
      return [this.clamp01(nx), this.clamp01(ny)];
    };

    const strokes: Array<Array<[number, number]>> = [];
    for (const op of ops) {
      const nums = op.d.match(/-?\d+(?:\.\d+)?/g);
      if (!nums || nums.length < 4) continue;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push(mapPt(Number(nums[i]), Number(nums[i + 1])));
      }
      if (pts.length >= 2) {
        strokes.push(pts);
      }
    }
    return strokes;
  }

  private buildPdfLibDrawingDict(
    pdfDoc: PDFDocument,
    _ann: TextAnnotation,
    drawing: PdfDrawingData,
    bounds: [number, number, number, number],
    box: { x: number; y: number; width: number; height: number },
    rotation: number,
    rgb: [number, number, number],
    nmValue: string,
    plainNote: string,
  ): PDFDict | null {
    const strokeW = Math.max(1, Number((drawing.strokeWidthNorm * box.width).toFixed(2)));
    const opacity = typeof drawing.opacity === 'number' ? drawing.opacity : 1;
    const dict = pdfDoc.context.obj({
      Type: PDFName.of('Annot'),
      NM: PDFString.of(nmValue),
      Rect: [
        PDFNumber.of(bounds[0]),
        PDFNumber.of(bounds[1]),
        PDFNumber.of(bounds[2]),
        PDFNumber.of(bounds[3]),
      ],
      C: [PDFNumber.of(rgb[0]), PDFNumber.of(rgb[1]), PDFNumber.of(rgb[2])],
      CA: PDFNumber.of(opacity),
      BS: pdfDoc.context.obj({
        Type: PDFName.of('Border'),
        W: PDFNumber.of(strokeW),
        S: PDFName.of(drawing.dashed ? 'D' : 'S'),
      }),
      F: PDFNumber.of(4),
      T: PDFString.of('Nodaria'),
      ...(plainNote ? { Contents: PDFHexString.fromText(plainNote) } : {}),
    });

    if (drawing.fillColorHex) {
      const [fr, fg, fb] = this.hexToRgbUnit(drawing.fillColorHex);
      dict.set(
        PDFName.of('IC'),
        pdfDoc.context.obj([PDFNumber.of(fr), PDFNumber.of(fg), PDFNumber.of(fb)]),
      );
    }

    if (drawing.shapeType === 'circle') {
      dict.set(PDFName.of('Subtype'), PDFName.of('Circle'));
      return dict;
    }

    if (drawing.shapeType === 'square') {
      dict.set(PDFName.of('Subtype'), PDFName.of('Square'));
      return dict;
    }

    if (drawing.shapeType === 'ink' || drawing.shapeType === 'stamp') {
      dict.set(PDFName.of('Subtype'), PDFName.of('Ink'));
      const sourceStrokes =
        drawing.strokes && drawing.strokes.length > 0
          ? drawing.strokes
          : this.extractStrokesFromVectorOps(drawing, _ann.rectsJson?.[0]);
      const inkListArrays = sourceStrokes
        .filter((s) => s.length >= 2)
        .map((stroke) => {
          const coords: PDFNumber[] = [];
          for (const [nx, ny] of stroke) {
            const [px, py] = this.normalizedPointToPdfPoint(nx, ny, box, rotation);
            coords.push(PDFNumber.of(Number(px.toFixed(2))), PDFNumber.of(Number(py.toFixed(2))));
          }
          return pdfDoc.context.obj(coords);
        });
      if (inkListArrays.length === 0) return null;
      dict.set(PDFName.of('InkList'), pdfDoc.context.obj(inkListArrays));
      return dict;
    }

    if (drawing.shapeType === 'line' && drawing.strokes?.[0] && drawing.strokes[0].length >= 2) {
      dict.set(PDFName.of('Subtype'), PDFName.of('Line'));
      const [x1, y1] = this.normalizedPointToPdfPoint(
        drawing.strokes[0][0][0],
        drawing.strokes[0][0][1],
        box,
        rotation,
      );
      const last = drawing.strokes[0][drawing.strokes[0].length - 1];
      const [x2, y2] = this.normalizedPointToPdfPoint(last[0], last[1], box, rotation);
      dict.set(
        PDFName.of('L'),
        pdfDoc.context.obj([
          PDFNumber.of(Number(x1.toFixed(2))),
          PDFNumber.of(Number(y1.toFixed(2))),
          PDFNumber.of(Number(x2.toFixed(2))),
          PDFNumber.of(Number(y2.toFixed(2))),
        ]),
      );
      if (drawing.lineEndings) {
        dict.set(
          PDFName.of('LE'),
          pdfDoc.context.obj([
            PDFName.of(drawing.lineEndings[0] || 'None'),
            PDFName.of(drawing.lineEndings[1] || 'None'),
          ]),
        );
      }
      return dict;
    }

    if (
      (drawing.shapeType === 'polyline' || drawing.shapeType === 'polygon') &&
      drawing.strokes?.[0] &&
      drawing.strokes[0].length >= 2
    ) {
      dict.set(
        PDFName.of('Subtype'),
        PDFName.of(drawing.shapeType === 'polygon' ? 'Polygon' : 'PolyLine'),
      );
      const verts: PDFNumber[] = [];
      for (const [nx, ny] of drawing.strokes[0]) {
        const [px, py] = this.normalizedPointToPdfPoint(nx, ny, box, rotation);
        verts.push(PDFNumber.of(Number(px.toFixed(2))), PDFNumber.of(Number(py.toFixed(2))));
      }
      dict.set(PDFName.of('Vertices'), pdfDoc.context.obj(verts));
      if (drawing.shapeType === 'polyline' && drawing.lineEndings) {
        dict.set(
          PDFName.of('LE'),
          pdfDoc.context.obj([
            PDFName.of(drawing.lineEndings[0] || 'None'),
            PDFName.of(drawing.lineEndings[1] || 'None'),
          ]),
        );
      }
      return dict;
    }

    return null;
  }

  private isSimilarAnnotation(
    ext: ExternalPdfAnnotation,
    existing: TextAnnotation,
  ): boolean {
    if (existing.externalUid && existing.externalUid === ext.externalUid) {
      return true;
    }
    if (existing.pageNumber !== ext.pageNumber) {
      return false;
    }
    const extIsDrawing = Boolean(ext.drawingData);
    const existingIsDrawing = existing.noteFormatJson?.kind === 'drawing';
    if (extIsDrawing !== existingIsDrawing) {
      return false;
    }
    const existingRects = existing.rectsJson ?? [];
    if (existingRects.length === 0 || ext.rectsJson.length === 0) {
      return false;
    }

    const a = ext.rectsJson[0];
    const b = existingRects[0];
    const eps = 0.025;
    return (
      Math.abs(a.x - b.x) <= eps &&
      Math.abs(a.y - b.y) <= eps &&
      Math.abs(a.width - b.width) <= eps &&
      Math.abs(a.height - b.height) <= eps
    );
  }

  private findMatchingPdfLibDrawingIndex(
    list: Array<{
      refId: string | null;
      shapeType: PdfDrawingShapeType;
      rect: PdfAnnotationRect | null;
      vectorOps: PdfDrawingVectorOp[];
      strokes: Array<Array<[number, number]>>;
      primaryColorHex: string | null;
      strokeWidthNorm: number;
    }>,
    used: Set<number>,
    shapeType: PdfDrawingShapeType,
    targetRect: PdfAnnotationRect,
    rawId?: string,
  ): number {
    if (rawId) {
      const exactIdx = list.findIndex(
        (item, idx) => !used.has(idx) && item.refId === rawId,
      );
      if (exactIdx >= 0) return exactIdx;
    }

    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      if (used.has(i)) continue;
      const item = list[i];
      if (item.shapeType !== shapeType || !item.rect) continue;
      const score =
        Math.abs(item.rect.x - targetRect.x) +
        Math.abs(item.rect.y - targetRect.y) +
        Math.abs(item.rect.width - targetRect.width) +
        Math.abs(item.rect.height - targetRect.height);
      if (score < bestScore && score < 0.16) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private async extractPdfLibPageDrawings(
    sourceBlob: Blob,
    pageNumber: number,
    viewport: {
      width: number;
      height: number;
      convertToViewportPoint: (x: number, y: number) => number[];
      convertToViewportRectangle: (rect: number[]) => number[];
    },
  ): Promise<
    Array<{
      refId: string | null;
      shapeType: PdfDrawingShapeType;
      rect: PdfAnnotationRect | null;
      vectorOps: PdfDrawingVectorOp[];
      strokes: Array<Array<[number, number]>>;
      primaryColorHex: string | null;
      strokeWidthNorm: number;
    }>
  > {
    const pdfDoc = await this.getOrLoadPdfLibDoc(sourceBlob);
    if (!pdfDoc) return [];

    const pages = pdfDoc.getPages();
    const page = pages[pageNumber - 1];
    if (!page) return [];

    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return [];

    const out: Array<{
      refId: string | null;
      shapeType: PdfDrawingShapeType;
      rect: PdfAnnotationRect | null;
      vectorOps: PdfDrawingVectorOp[];
      strokes: Array<Array<[number, number]>>;
      primaryColorHex: string | null;
      strokeWidthNorm: number;
    }> = [];

    for (let i = 0; i < annots.size(); i += 1) {
      const refObj = annots.get(i);
      const refId =
        refObj instanceof PDFRef
          ? refObj.generationNumber === 0
            ? `${refObj.objectNumber}R`
            : `${refObj.objectNumber}R${refObj.generationNumber}`
          : null;
      const dict = pdfDoc.context.lookupMaybe(refObj, PDFDict);
      if (!dict) continue;

      const subtypeObj = dict.lookup(PDFName.of('Subtype'));
      const subtype = subtypeObj instanceof PDFName ? subtypeObj.decodeText() : '';
      const shapeType = DRAWING_SUBTYPE_MAP[subtype];
      if (!shapeType) continue;

      const rectNums = this.readPdfNumberArray(pdfDoc, dict.get(PDFName.of('Rect')));
      if (!rectNums || rectNums.length < 4) continue;
      const normRect = this.pdfRectToNormalized(rectNums.slice(0, 4), viewport);

      // Default color & border width from annotation dict
      const cNums = this.readPdfNumberArray(pdfDoc, dict.get(PDFName.of('C')));
      let primaryColorHex: string | null =
        cNums && cNums.length >= 3
          ? this.rgbArrayToDrawingHex(cNums)
          : cNums && cNums.length === 1
            ? this.rgbArrayToDrawingHex([cNums[0], cNums[0], cNums[0]])
            : null;

      let borderWidth = 2;
      const bsDict = dict.lookupMaybe(PDFName.of('BS'), PDFDict);
      const bsW = bsDict?.get(PDFName.of('W'));
      if (bsW instanceof PDFNumber && bsW.asNumber() > 0) {
        borderWidth = bsW.asNumber();
      }
      const strokeWidthNorm = Number(
        Math.max(0.0018, Math.min(0.025, borderWidth / Math.max(1, viewport.width))).toFixed(5),
      );

      // 1. Resolve indirect /InkList arrays (fixes pdf.js skipping indirect arrays!)
      const resolvedStrokes: Array<Array<[number, number]>> = [];
      if (shapeType === 'ink') {
        const inkListArr = dict.lookupMaybe(PDFName.of('InkList'), PDFArray);
        if (inkListArr) {
          for (let s = 0; s < inkListArr.size(); s += 1) {
            const subNums = this.readPdfNumberArray(pdfDoc, inkListArr.get(s));
            if (!subNums || subNums.length < 4) continue;
            const pts: Array<[number, number]> = [];
            for (let p = 0; p + 1 < subNums.length; p += 2) {
              const [vx, vy] = viewport.convertToViewportPoint(subNums[p], subNums[p + 1]);
              pts.push([
                Number(this.clamp01(vx / viewport.width).toFixed(4)),
                Number(this.clamp01(vy / viewport.height).toFixed(4)),
              ]);
            }
            if (pts.length >= 2) {
              resolvedStrokes.push(pts);
            }
          }
        }
      }

      // 2. Parse /AP /N Appearance Stream for pixel-faithful vector curves, arrows & calligraphic ink!
      const vectorOps: PdfDrawingVectorOp[] = [];
      const apDict = dict.lookupMaybe(PDFName.of('AP'), PDFDict);
      if (apDict) {
        const normalObj = apDict.lookup(PDFName.of('N'));
        let apStream: PDFStream | null = null;
        if (normalObj instanceof PDFStream) {
          apStream = normalObj;
        } else if (normalObj instanceof PDFDict) {
          // Appearance sub-dictionary keyed by /AS state (e.g. /On)
          const asName = dict.get(PDFName.of('AS'));
          const candidate =
            asName instanceof PDFName
              ? normalObj.lookup(asName)
              : normalObj.entries().map(([, v]) => pdfDoc.context.lookup(v)).find((v) => v instanceof PDFStream);
          if (candidate instanceof PDFStream) {
            apStream = candidate;
          }
        }

        if (apStream) {
          const parsedOps = this.parseAppearanceStreamVectorOps(
            pdfDoc,
            apStream,
            rectNums.slice(0, 4),
            viewport,
            primaryColorHex ?? '#16A34A',
            borderWidth,
          );
          vectorOps.push(...parsedOps);
        }
      }

      // Pick dominant color from parsed vectorOps when /C was omitted or black
      if (vectorOps.length > 0) {
        const firstColor = vectorOps.find((op) => op.stroke || op.fill);
        if (firstColor) {
          primaryColorHex = firstColor.stroke || firstColor.fill || primaryColorHex;
        }
      }

      out.push({
        refId,
        shapeType,
        rect: normRect,
        vectorOps,
        strokes: resolvedStrokes,
        primaryColorHex,
        strokeWidthNorm,
      });
    }

    return out;
  }

  private readPdfNumberArray(pdfDoc: PDFDocument, obj: unknown): number[] | null {
    const resolved = obj instanceof PDFRef ? pdfDoc.context.lookup(obj) : obj;
    if (!(resolved instanceof PDFArray)) return null;
    const nums: number[] = [];
    for (let i = 0; i < resolved.size(); i += 1) {
      const item = pdfDoc.context.lookup(resolved.get(i));
      if (item instanceof PDFNumber) {
        nums.push(item.asNumber());
      }
    }
    return nums;
  }

  private decodePdfStreamText(stream: PDFStream): string | null {
    try {
      let bytes: Uint8Array;
      if (stream instanceof PDFRawStream) {
        bytes = decodePDFRawStream(stream).decode();
      } else {
        bytes = stream.getContents();
      }
      return new TextDecoder('latin1').decode(bytes);
    } catch {
      return null;
    }
  }

  private multiplyMatrix(mNew: number[], mCur: number[]): number[] {
    const [a1, b1, c1, d1, e1, f1] = mNew;
    const [a2, b2, c2, d2, e2, f2] = mCur;
    return [
      a1 * a2 + b1 * c2,
      a1 * b2 + b1 * d2,
      c1 * a2 + d1 * c2,
      c1 * b2 + d1 * d2,
      e1 * a2 + f1 * c2 + e2,
      e1 * b2 + f1 * d2 + f2,
    ];
  }

  private applyMatrix(m: number[], x: number, y: number): [number, number] {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  private parseAppearanceStreamVectorOps(
    pdfDoc: PDFDocument,
    apStream: PDFStream,
    annotRect: number[],
    viewport: {
      width: number;
      height: number;
      convertToViewportPoint: (x: number, y: number) => number[];
    },
    defaultColorHex: string,
    defaultLineWidth: number,
  ): PdfDrawingVectorOp[] {
    const bbox = this.readPdfNumberArray(pdfDoc, apStream.dict.get(PDFName.of('BBox')));
    const formMatrix = this.readPdfNumberArray(pdfDoc, apStream.dict.get(PDFName.of('Matrix'))) ?? [
      1, 0, 0, 1, 0, 0,
    ];

    const rMinX = Math.min(annotRect[0], annotRect[2]);
    const rMaxX = Math.max(annotRect[0], annotRect[2]);
    const rMinY = Math.min(annotRect[1], annotRect[3]);
    const rMaxY = Math.max(annotRect[1], annotRect[3]);

    // ISO 32000-1 §12.5.5: Transform /BBox by /Matrix, then linearly map into /Rect
    let initCtm = [1, 0, 0, 1, 0, 0];
    if (bbox && bbox.length >= 4) {
      const bMinX = Math.min(bbox[0], bbox[2]);
      const bMaxX = Math.max(bbox[0], bbox[2]);
      const bMinY = Math.min(bbox[1], bbox[3]);
      const bMaxY = Math.max(bbox[1], bbox[3]);
      const corners = [
        this.applyMatrix(formMatrix, bMinX, bMinY),
        this.applyMatrix(formMatrix, bMaxX, bMinY),
        this.applyMatrix(formMatrix, bMaxX, bMaxY),
        this.applyMatrix(formMatrix, bMinX, bMaxY),
      ];
      const tbMinX = Math.min(...corners.map((c) => c[0]));
      const tbMaxX = Math.max(...corners.map((c) => c[0]));
      const tbMinY = Math.min(...corners.map((c) => c[1]));
      const tbMaxY = Math.max(...corners.map((c) => c[1]));
      const tbW = tbMaxX - tbMinX;
      const tbH = tbMaxY - tbMinY;
      const sx = Math.abs(tbW) > 1e-6 ? (rMaxX - rMinX) / tbW : 1;
      const sy = Math.abs(tbH) > 1e-6 ? (rMaxY - rMinY) / tbH : 1;
      const tx = rMinX - tbMinX * sx;
      const ty = rMinY - tbMinY * sy;
      const fitMatrix = [sx, 0, 0, sy, tx, ty];
      initCtm = this.multiplyMatrix(formMatrix, fitMatrix);
    }

    const ops: PdfDrawingVectorOp[] = [];
    this.executePdfVectorStream(
      pdfDoc,
      apStream,
      initCtm,
      viewport,
      defaultColorHex,
      defaultLineWidth,
      ops,
      0,
    );

    // Sanity-check: drop vectorOps if every op has no visible paint or maps completely off-page
    // (so callers automatically fall back to PDF.js's exact canvas-diff renderer!)
    const validOps = ops.filter((op) => {
      if (!op.d || op.d.length < 6) return false;
      if (!op.stroke && !op.fill) return false;
      const coords = op.d.match(/-?\d+(?:\.\d+)?/g);
      if (!coords || coords.length < 4) return false;
      let anyInside = false;
      for (let i = 0; i + 1 < coords.length; i += 2) {
        const x = Number(coords[i]);
        const y = Number(coords[i + 1]);
        if (x >= -50 && x <= 1050 && y >= -50 && y <= 1050) {
          anyInside = true;
          break;
        }
      }
      return anyInside;
    });

    return validOps;
  }

  private executePdfVectorStream(
    pdfDoc: PDFDocument,
    stream: PDFStream,
    initialCtm: number[],
    viewport: {
      width: number;
      height: number;
      convertToViewportPoint: (x: number, y: number) => number[];
    },
    defaultColorHex: string,
    defaultLineWidth: number,
    outOps: PdfDrawingVectorOp[],
    depth: number,
  ): void {
    if (depth > 4) return;
    const content = this.decodePdfStreamText(stream);
    if (!content) return;

    const resources = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict);
    const extGStates = resources?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
    const xObjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);

    const tokens = this.tokenizePdfContentStream(content);

    interface GState {
      ctm: number[];
      strokeColor: string;
      fillColor: string;
      lineWidth: number;
      strokeAlpha: number;
      fillAlpha: number;
      dashed: boolean;
    }

    let gs: GState = {
      ctm: [...initialCtm],
      strokeColor: defaultColorHex,
      fillColor: defaultColorHex,
      lineWidth: defaultLineWidth,
      strokeAlpha: 1,
      fillAlpha: 1,
      dashed: false,
    };
    const stateStack: GState[] = [];

    const mapPt = (x: number, y: number): [number, number] => {
      const [px, py] = this.applyMatrix(gs.ctm, x, y);
      const [vx, vy] = viewport.convertToViewportPoint(px, py);
      return [
        Number(((vx / viewport.width) * 1000).toFixed(1)),
        Number(((vy / viewport.height) * 1000).toFixed(1)),
      ];
    };

    const ctmScale = (): number => {
      const sx = Math.hypot(gs.ctm[0], gs.ctm[1]);
      const sy = Math.hypot(gs.ctm[2], gs.ctm[3]);
      return (sx + sy) / 2 || 1;
    };

    let pathParts: string[] = [];
    let curX = 0;
    let curY = 0;
    let operands: Array<number | string> = [];

    const num = (idx: number, expectedCount?: number): number => {
      const offset = expectedCount ? Math.max(0, operands.length - expectedCount) : 0;
      const v = operands[offset + idx];
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    };

    const cmykToHex = (c: number, m: number, y: number, k: number): string => {
      const r = (1 - Math.min(1, c)) * (1 - Math.min(1, k));
      const g = (1 - Math.min(1, m)) * (1 - Math.min(1, k));
      const b = (1 - Math.min(1, y)) * (1 - Math.min(1, k));
      return this.rgbArrayToDrawingHex([r, g, b]);
    };

    const flushPath = (doStroke: boolean, doFill: boolean, evenOdd: boolean, closeFirst: boolean) => {
      if (closeFirst && pathParts.length > 0) {
        pathParts.push('Z');
      }
      if (pathParts.length > 0 && (doStroke || doFill)) {
        const scaledW = Math.max(0.5, gs.lineWidth * ctmScale());
        const swNorm = Number(
          Math.max(0.0012, Math.min(0.04, scaledW / Math.max(1, viewport.width))).toFixed(5),
        );
        const alpha = doFill && !doStroke ? gs.fillAlpha : gs.strokeAlpha;
        outOps.push({
          d: pathParts.join(' '),
          ...(doStroke ? { stroke: gs.strokeColor, strokeWidthNorm: swNorm } : { stroke: null }),
          ...(doFill
            ? { fill: gs.fillColor, ...(evenOdd ? { fillRule: 'evenodd' } : {}) }
            : { fill: null }),
          ...(alpha < 0.99 ? { opacity: Number(this.clamp01(alpha).toFixed(2)) } : {}),
          ...(doStroke && gs.dashed ? { dashed: true } : {}),
        });
      }
      pathParts = [];
    };

    for (const tok of tokens) {
      if (tok.kind === 'number') {
        operands.push(tok.value);
        continue;
      }
      if (tok.kind === 'name' || tok.kind === 'array' || tok.kind === 'string') {
        operands.push(tok.value);
        continue;
      }

      const op = tok.value;
      switch (op) {
        case 'q':
          stateStack.push({ ...gs, ctm: [...gs.ctm] });
          break;
        case 'Q':
          if (stateStack.length > 0) {
            gs = stateStack.pop()!;
          }
          break;
        case 'cm':
          if (operands.length >= 6) {
            const m = [num(0, 6), num(1, 6), num(2, 6), num(3, 6), num(4, 6), num(5, 6)];
            gs.ctm = this.multiplyMatrix(m, gs.ctm);
          }
          break;
        case 'w':
          if (operands.length >= 1) {
            gs.lineWidth = Math.max(0.2, num(0, 1));
          }
          break;
        case 'd':
          if (operands.length >= 1 && typeof operands[0] === 'string') {
            gs.dashed = /\d/.test(operands[0]);
          }
          break;
        case 'RG':
          if (operands.length >= 3) gs.strokeColor = this.rgbArrayToDrawingHex([num(0, 3), num(1, 3), num(2, 3)]);
          break;
        case 'rg':
          if (operands.length >= 3) gs.fillColor = this.rgbArrayToDrawingHex([num(0, 3), num(1, 3), num(2, 3)]);
          break;
        case 'G':
          if (operands.length >= 1) {
            const v = num(0, 1);
            gs.strokeColor = this.rgbArrayToDrawingHex([v, v, v]);
          }
          break;
        case 'g':
          if (operands.length >= 1) {
            const v = num(0, 1);
            gs.fillColor = this.rgbArrayToDrawingHex([v, v, v]);
          }
          break;
        case 'K':
          if (operands.length >= 4) gs.strokeColor = cmykToHex(num(0, 4), num(1, 4), num(2, 4), num(3, 4));
          break;
        case 'k':
          if (operands.length >= 4) gs.fillColor = cmykToHex(num(0, 4), num(1, 4), num(2, 4), num(3, 4));
          break;
        case 'SC':
        case 'SCN': {
          const numericOps = operands.filter((o): o is number => typeof o === 'number');
          if (numericOps.length >= 4) {
            gs.strokeColor = cmykToHex(numericOps[0], numericOps[1], numericOps[2], numericOps[3]);
          } else if (numericOps.length >= 3) {
            gs.strokeColor = this.rgbArrayToDrawingHex([numericOps[0], numericOps[1], numericOps[2]]);
          } else if (numericOps.length >= 1) {
            const v = numericOps[0];
            gs.strokeColor = this.rgbArrayToDrawingHex([v, v, v]);
          }
          break;
        }
        case 'sc':
        case 'scn': {
          const numericOps = operands.filter((o): o is number => typeof o === 'number');
          if (numericOps.length >= 4) {
            gs.fillColor = cmykToHex(numericOps[0], numericOps[1], numericOps[2], numericOps[3]);
          } else if (numericOps.length >= 3) {
            gs.fillColor = this.rgbArrayToDrawingHex([numericOps[0], numericOps[1], numericOps[2]]);
          } else if (numericOps.length >= 1) {
            const v = numericOps[0];
            gs.fillColor = this.rgbArrayToDrawingHex([v, v, v]);
          }
          break;
        }
        case 'gs':
          if (extGStates && typeof operands[operands.length - 1] === 'string') {
            const gsName = String(operands[operands.length - 1]).replace(/^\//, '');
            const gsd = extGStates.lookupMaybe(PDFName.of(gsName), PDFDict);
            if (gsd) {
              const caS = gsd.get(PDFName.of('CA'));
              const caF = gsd.get(PDFName.of('ca'));
              const lw = gsd.get(PDFName.of('LW'));
              if (caS instanceof PDFNumber) gs.strokeAlpha = caS.asNumber();
              if (caF instanceof PDFNumber) gs.fillAlpha = caF.asNumber();
              if (lw instanceof PDFNumber && lw.asNumber() > 0) gs.lineWidth = lw.asNumber();
            }
          }
          break;
        case 'm':
          if (operands.length >= 2) {
            curX = num(0, 2);
            curY = num(1, 2);
            const [sx, sy] = mapPt(curX, curY);
            pathParts.push(`M${sx} ${sy}`);
          }
          break;
        case 'l':
          if (operands.length >= 2) {
            curX = num(0, 2);
            curY = num(1, 2);
            const [sx, sy] = mapPt(curX, curY);
            pathParts.push(`L${sx} ${sy}`);
          }
          break;
        case 'c':
          if (operands.length >= 6) {
            const [x1, y1] = mapPt(num(0, 6), num(1, 6));
            const [x2, y2] = mapPt(num(2, 6), num(3, 6));
            curX = num(4, 6);
            curY = num(5, 6);
            const [x3, y3] = mapPt(curX, curY);
            pathParts.push(`C${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`);
          }
          break;
        case 'v':
          if (operands.length >= 4) {
            const [x1, y1] = mapPt(curX, curY);
            const [x2, y2] = mapPt(num(0, 4), num(1, 4));
            curX = num(2, 4);
            curY = num(3, 4);
            const [x3, y3] = mapPt(curX, curY);
            pathParts.push(`C${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`);
          }
          break;
        case 'y':
          if (operands.length >= 4) {
            const [x1, y1] = mapPt(num(0, 4), num(1, 4));
            curX = num(2, 4);
            curY = num(3, 4);
            const [x2, y2] = mapPt(curX, curY);
            pathParts.push(`C${x1} ${y1} ${x2} ${y2} ${x2} ${y2}`);
          }
          break;
        case 're':
          if (operands.length >= 4) {
            const rx = num(0, 4);
            const ry = num(1, 4);
            const rw = num(2, 4);
            const rh = num(3, 4);
            const [p1x, p1y] = mapPt(rx, ry);
            const [p2x, p2y] = mapPt(rx + rw, ry);
            const [p3x, p3y] = mapPt(rx + rw, ry + rh);
            const [p4x, p4y] = mapPt(rx, ry + rh);
            pathParts.push(`M${p1x} ${p1y} L${p2x} ${p2y} L${p3x} ${p3y} L${p4x} ${p4y} Z`);
            curX = rx;
            curY = ry;
          }
          break;
        case 'h':
          pathParts.push('Z');
          break;
        case 'S':
          flushPath(true, false, false, false);
          break;
        case 's':
          flushPath(true, false, false, true);
          break;
        case 'f':
        case 'F':
          flushPath(false, true, false, false);
          break;
        case 'f*':
          flushPath(false, true, true, false);
          break;
        case 'B':
          flushPath(true, true, false, false);
          break;
        case 'b':
          flushPath(true, true, false, true);
          break;
        case 'B*':
          flushPath(true, true, true, false);
          break;
        case 'b*':
          flushPath(true, true, true, true);
          break;
        case 'n':
          pathParts = [];
          break;
        case 'Do':
          if (xObjects && typeof operands[0] === 'string') {
            const xoName = operands[0].replace(/^\//, '');
            const xo = xObjects.lookup(PDFName.of(xoName));
            if (xo instanceof PDFStream) {
              const subMatrix =
                this.readPdfNumberArray(pdfDoc, xo.dict.get(PDFName.of('Matrix'))) ?? [
                  1, 0, 0, 1, 0, 0,
                ];
              const nestedCtm = this.multiplyMatrix(subMatrix, gs.ctm);
              this.executePdfVectorStream(
                pdfDoc,
                xo,
                nestedCtm,
                viewport,
                gs.strokeColor,
                gs.lineWidth,
                outOps,
                depth + 1,
              );
            }
          }
          break;
      }

      operands = [];
    }
  }

  private tokenizePdfContentStream(
    src: string,
  ): Array<
    | { kind: 'number'; value: number }
    | { kind: 'name' | 'array' | 'string' | 'op'; value: string }
  > {
    const out: Array<
      | { kind: 'number'; value: number }
      | { kind: 'name' | 'array' | 'string' | 'op'; value: string }
    > = [];
    const len = src.length;
    let i = 0;

    while (i < len) {
      const ch = src[i];

      // Skip whitespace
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
        i += 1;
        continue;
      }

      // Skip % comments
      if (ch === '%') {
        while (i < len && src[i] !== '\n' && src[i] !== '\r') i += 1;
        continue;
      }

      // Array [ ... ]
      if (ch === '[') {
        let depth = 1;
        const start = i++;
        while (i < len && depth > 0) {
          if (src[i] === '[') depth += 1;
          else if (src[i] === ']') depth -= 1;
          i += 1;
        }
        out.push({ kind: 'array', value: src.slice(start, i) });
        continue;
      }

      // Literal string ( ... )
      if (ch === '(') {
        let depth = 1;
        const start = i++;
        while (i < len && depth > 0) {
          if (src[i] === '\\') {
            i += 2;
            continue;
          }
          if (src[i] === '(') depth += 1;
          else if (src[i] === ')') depth -= 1;
          i += 1;
        }
        out.push({ kind: 'string', value: src.slice(start, i) });
        continue;
      }

      // Hex string or dict << >>
      if (ch === '<') {
        const start = i;
        if (src[i + 1] === '<') {
          let depth = 1;
          i += 2;
          while (i < len && depth > 0) {
            if (src[i] === '<' && src[i + 1] === '<') {
              depth += 1;
              i += 2;
            } else if (src[i] === '>' && src[i + 1] === '>') {
              depth -= 1;
              i += 2;
            } else {
              i += 1;
            }
          }
        } else {
          i += 1;
          while (i < len && src[i] !== '>') i += 1;
          if (i < len) i += 1;
        }
        out.push({ kind: 'string', value: src.slice(start, i) });
        continue;
      }

      // Name /Foo
      if (ch === '/') {
        const start = i++;
        while (i < len && !/[\s()<>[\]{}/%]/.test(src[i])) i += 1;
        out.push({ kind: 'name', value: src.slice(start, i) });
        continue;
      }

      // Number or operator
      const start = i;
      while (i < len && !/[\s()<>[\]{}/%]/.test(src[i])) i += 1;
      const word = src.slice(start, i);
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(word)) {
        out.push({ kind: 'number', value: Number(word) });
      } else if (word) {
        out.push({ kind: 'op', value: word });
      }
    }

    return out;
  }

  /**
   * Universal pixel-faithful fallback for drawings/shapes whose /AP appearance stream could
   * not be vectorized (e.g., damaged PDFs where pdf-lib fails, raster stamps, or exotic shaders).
   * Diffs PDF.js's AnnotationMode.ENABLE render against the clean AnnotationMode.DISABLE canvas
   * inside each target rect, extracting ONLY the drawing pixels on a 100% transparent PNG!
   */
  async extractDrawingRasterFallbacksFromPage(
    page: PDFPageProxy,
    cleanCanvas: HTMLCanvasElement,
    items: Array<{ id: string; rect: PdfAnnotationRect }>,
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (items.length === 0 || typeof document === 'undefined') return result;

    const baseW = cleanCanvas.width;
    const baseH = cleanCanvas.height;
    if (baseW <= 0 || baseH <= 0) return result;

    const scale = Math.min(1.5, Math.max(0.75, 1100 / Math.max(1, page.getViewport({ scale: 1 }).width)));
    const vp = page.getViewport({ scale });
    const w = Math.max(1, Math.floor(vp.width));
    const h = Math.max(1, Math.floor(vp.height));

    const offClean = document.createElement('canvas');
    offClean.width = w;
    offClean.height = h;
    const cleanCtx = offClean.getContext('2d', { willReadFrequently: true });

    const offWith = document.createElement('canvas');
    offWith.width = w;
    offWith.height = h;
    const withCtx = offWith.getContext('2d', { willReadFrequently: true });
    if (!cleanCtx || !withCtx) return result;

    try {
      await page.render({
        canvasContext: cleanCtx,
        viewport: vp,
        annotationMode: pdfjsLib.AnnotationMode.DISABLE,
      }).promise;
      await page.render({
        canvasContext: withCtx,
        viewport: vp,
        annotationMode: pdfjsLib.AnnotationMode.ENABLE,
      }).promise;
    } catch {
      return result;
    }

    const cleanData = cleanCtx.getImageData(0, 0, w, h).data;
    const withData = withCtx.getImageData(0, 0, w, h).data;

    for (const item of items) {
      const r = item.rect;
      const x0 = Math.max(0, Math.floor(r.x * w) - 2);
      const y0 = Math.max(0, Math.floor(r.y * h) - 2);
      const x1 = Math.min(w, Math.ceil((r.x + r.width) * w) + 2);
      const y1 = Math.min(h, Math.ceil((r.y + r.height) * h) + 2);
      const cw = x1 - x0;
      const ch = y1 - y0;
      if (cw <= 2 || ch <= 2) continue;

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = cw;
      cropCanvas.height = ch;
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) continue;
      const outImg = cropCtx.createImageData(cw, ch);
      const outData = outImg.data;
      let diffPixels = 0;

      for (let py = 0; py < ch; py += 1) {
        const srcRow = (y0 + py) * w;
        const dstRow = py * cw;
        for (let px = 0; px < cw; px += 1) {
          const sIdx = (srcRow + x0 + px) * 4;
          const dIdx = (dstRow + px) * 4;
          const dr = Math.abs(withData[sIdx] - cleanData[sIdx]);
          const dg = Math.abs(withData[sIdx + 1] - cleanData[sIdx + 1]);
          const db = Math.abs(withData[sIdx + 2] - cleanData[sIdx + 2]);
          const diff = dr + dg + db;
          if (diff > 22) {
            outData[dIdx] = withData[sIdx];
            outData[dIdx + 1] = withData[sIdx + 1];
            outData[dIdx + 2] = withData[sIdx + 2];
            outData[dIdx + 3] = Math.min(255, Math.max(160, Math.round(diff * 2.2)));
            diffPixels += 1;
          } else {
            outData[dIdx + 3] = 0;
          }
        }
      }

      if (diffPixels > 4) {
        cropCtx.putImageData(outImg, 0, 0);
        result.set(item.id, cropCanvas.toDataURL('image/png'));
      }
    }

    return result;
  }

  private clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
  }
}
