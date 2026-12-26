import { Injectable } from '@angular/core';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
} from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import {
  AnnotationType,
  PdfAnnotationRect,
  TextAnnotation,
} from '../models/annotation.model';

export interface ExternalPdfAnnotation {
  externalId: string;
  externalUid: string;
  pageNumber: number;
  annotationType: AnnotationType;
  colorHex: string;
  rectsJson: PdfAnnotationRect[];
  noteText: string | null;
  author: string | null;
  subtype: string;
  isFromNodaria: boolean;
}

interface RawPdfJsAnnotation {
  id?: string;
  subtype?: string;
  rect?: number[];
  quadPoints?: number[] | Float32Array;
  color?: Uint8ClampedArray | number[] | null;
  contents?: string;
  contentsObj?: { str?: string };
  title?: string;
  titleObj?: { str?: string };
}

const SUPPORTED_EXTERNAL_SUBTYPES = new Set([
  'Highlight',
  'Underline',
  'Squiggly',
  'Text',
  'FreeText',
  'Square',
]);

export interface ExportPdfResult {
  blob: Blob;
  usedFallback: boolean;
}

@Injectable({ providedIn: 'root' })
export class PdfAnnotationInteropService {
  getDocumentFingerprint(pdfDoc: PDFDocumentProxy): string | undefined {
    const fps = (pdfDoc as unknown as { fingerprints?: Array<string | null> }).fingerprints;
    const first = fps?.find((fp): fp is string => typeof fp === 'string' && fp.length > 0);
    return first;
  }

  /**
   * Reads standard ISO 32000 annotations embedded inside a PDF page (from Adobe Acrobat,
   * Edge, Chrome, Preview, Foxit, Okular, or previously exported by Nodaria) and converts
   * them to Nodaria's normalized 0..1 format.
   */
  async extractPageExternalAnnotations(
    page: PDFPageProxy,
    pageNumber: number,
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

      const rects = this.extractNormalizedRects(raw, viewport);
      if (rects.length === 0) {
        continue;
      }

      const noteText = this.extractContents(raw);
      const annotationType = this.mapSubtypeToNodariaType(subtype, noteText);
      const colorHex = this.rgbArrayToHex(raw.color, annotationType);

      const first = rects[0];
      const geomKey = `${pageNumber}-${subtype}-${Math.round(first.x * 100)}-${Math.round(first.y * 100)}-${Math.round(first.width * 100)}`;
      const externalUid = raw.id ? `pdfext:${pageNumber}:${raw.id}` : `pdfext:${geomKey}`;

      extracted.push({
        externalId: `${pageNumber}:${raw.id ?? idx}`,
        externalUid,
        pageNumber,
        annotationType,
        colorHex,
        rectsJson: rects,
        noteText,
        author,
        subtype,
        isFromNodaria,
      });
    }

    return extracted;
  }

  async extractAllDocumentExternalAnnotations(
    pdfDoc: PDFDocumentProxy,
  ): Promise<ExternalPdfAnnotation[]> {
    const all: ExternalPdfAnnotation[] = [];
    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const pageAnns = await this.extractPageExternalAnnotations(page, pageNum);
      all.push(...pageAnns);
    }
    return all;
  }

  /**
   * Filters out embedded annotations that already match an existing Nodaria annotation
   * (either by externalUid /NM or by overlapping normalized coordinates on the same page).
   */
  filterUnimportedExternal(
    externalList: ExternalPdfAnnotation[],
    nodariaList: TextAnnotation[],
  ): ExternalPdfAnnotation[] {
    return externalList.filter(
      (ext) => !nodariaList.some((existing) => this.isSimilarAnnotation(ext, existing)),
    );
  }

  /**
   * Embeds Nodaria annotations into a PDF using standard ISO 32000 dictionaries.
   *
   * Two-tier resilient engine:
   * 1) Primary: `pdf-lib` (full /Highlight, /Underline, /Text + /NM support).
   * 2) Automatic fallback: `pdfjs-dist` native incremental update (`saveDocument()`),
   *    which handles older/scanned PDFs whose earlier objects fail strict parsers.
   */
  async exportPdfWithAnnotations(
    sourceBlob: Blob,
    annotations: TextAnnotation[],
    touchedPages: number[] = [],
  ): Promise<ExportPdfResult> {
    try {
      const blob = await this.exportWithPdfLib(sourceBlob, annotations);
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
      );
      return { blob, usedFallback: true };
    }
  }

  private async exportWithPdfLib(
    sourceBlob: Blob,
    annotations: TextAnnotation[],
  ): Promise<Blob> {
    const buffer = await sourceBlob.arrayBuffer();
    const pdfDoc = await PDFDocument.load(buffer, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    const pages = pdfDoc.getPages();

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

      // Strip previous `nodaria-*` annotations on every page so deletions/edits sync cleanly
      let hadPreviousNodariaAnnots = false;
      const keptRefs: unknown[] = [];

      if (existingAnnots) {
        for (let i = 0; i < existingAnnots.size(); i += 1) {
          const ref = existingAnnots.get(i);
          const dict = pdfDoc.context.lookupMaybe(ref, PDFDict);
          if (dict && this.isNodariaOwnedPdfDict(dict)) {
            hadPreviousNodariaAnnots = true;
            continue;
          }
          keptRefs.push(ref);
        }
      }

      if (!hadPreviousNodariaAnnots && pageAnnotations.length === 0) {
        continue;
      }

      const newAnnotsArray = pdfDoc.context.obj([]);
      for (const kept of keptRefs) {
        newAnnotsArray.push(kept as Parameters<PDFArray['push']>[0]);
      }

      const cropBox = page.getCropBox();
      const mediaBox = page.getMediaBox();
      const box =
        cropBox && cropBox.width > 0 && cropBox.height > 0 ? cropBox : mediaBox;
      const rotation = ((page.getRotation().angle % 360) + 360) % 360;

      for (const ann of pageAnnotations) {
        // If this annotation was originally imported from an external viewer AND still lives
        // in the PDF untouched as an external annotation, avoid duplicating it on top unless
        // it has a Nodaria-authored note/edit; for pure external imports without edits, skip.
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
        const contentText = (ann.noteText ?? ann.selectedText ?? '').trim();
        const subtypeName =
          ann.annotationType === 'underline' ? 'Underline' : 'Highlight';
        const nmValue = `nodaria-${ann.id}`;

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
          F: PDFNumber.of(4), // Print flag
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

        if (ann.annotationType === 'note' && ann.noteText) {
          const firstRect = pdfRects[0];
          const iconSize = 18;
          const noteX1 = Math.min(box.x + box.width - iconSize, firstRect[2]);
          const noteY2 = Math.min(box.y + box.height, firstRect[3]);
          const noteY1 = Math.max(box.y, noteY2 - iconSize);
          const noteX2 = noteX1 + iconSize;

          const stickyDict = pdfDoc.context.obj({
            Type: PDFName.of('Annot'),
            Subtype: PDFName.of('Text'),
            NM: PDFString.of(`nodaria-note-${ann.id}`),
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
            Contents: PDFHexString.fromText(ann.noteText),
          });
          newAnnotsArray.push(pdfDoc.context.register(stickyDict));
        }
      }

      page.node.set(PDFName.of('Annots'), newAnnotsArray);
    }

    const savedBytes = await pdfDoc.save({ useObjectStreams: false });
    return new Blob([savedBytes], { type: 'application/pdf' });
  }

  /**
   * Fallback writer using pdfjs-dist's native ISO 32000 Incremental Update engine (`saveDocument()`).
   * Appends only the modified page/annotation objects without re-parsing malformed legacy objects.
   */
  private async exportWithPdfJsIncremental(
    sourceBlob: Blob,
    annotations: TextAnnotation[],
    touchedPages: number[] = [],
  ): Promise<Blob> {
    const tempUrl = URL.createObjectURL(sourceBlob);
    let tempDoc: PDFDocumentProxy | null = null;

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

        // Remove previously saved Nodaria annotations on this page so saves stay idempotent
        const existingRaw = (await page.getAnnotations({
          intent: 'display',
        })) as RawPdfJsAnnotation[];
        for (const raw of existingRaw) {
          const author = this.extractAuthor(raw);
          if (author === 'Nodaria' && raw.id) {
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
          const rgb255 = this.hexToRgb255(ann.colorHex);

          storage.setValue(`${prefix}hl_${editorCounter++}`, {
            annotationType: 9, // AnnotationEditorType.HIGHLIGHT
            pageIndex,
            color: rgb255,
            opacity: ann.annotationType === 'underline' ? 0.9 : 0.42,
            rect: bounds,
            quadPoints,
            outlines,
            rotation: page.rotate || 0,
            user: 'Nodaria',
          });

          if (ann.annotationType === 'note' && ann.noteText) {
            const first = pdfRects[0];
            const noteWidth = Math.min(220, Math.max(120, first[2] - first[0]));
            const noteHeight = 36;
            const nx1 = first[0];
            const ny1 = first[3] + 4;
            const nx2 = nx1 + noteWidth;
            const ny2 = ny1 + noteHeight;

            storage.setValue(`${prefix}ft_${editorCounter++}`, {
              annotationType: 3, // AnnotationEditorType.FREETEXT
              pageIndex,
              color: [31, 41, 55],
              fontSize: 10,
              value: ann.noteText,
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

    const width = Number((maxX - minX).toFixed(4));
    const height = Number((maxY - minY).toFixed(4));

    if (width <= 0.002 || height <= 0.002) {
      return null;
    }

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

  private mapSubtypeToNodariaType(
    subtype: string,
    noteText: string | null,
  ): AnnotationType {
    if (subtype === 'Underline' || subtype === 'Squiggly') {
      return 'underline';
    }
    if (subtype === 'Text' || subtype === 'FreeText' || noteText) {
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

  private clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
  }
}
