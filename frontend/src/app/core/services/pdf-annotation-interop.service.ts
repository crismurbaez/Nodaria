import { Injectable } from '@angular/core';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import {
  AnnotationType,
  PdfAnnotationRect,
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

      const rects = this.extractNormalizedRects(raw, viewport);
      if (rects.length === 0) {
        continue;
      }

      const rawContents = this.extractContents(raw);
      const isMarkup =
        subtype === 'Highlight' || subtype === 'Underline' || subtype === 'Squiggly';
      const extractedText = isMarkup
        ? this.extractTextInsideRects(rects, pageTextItems)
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
      const colorHex = this.rgbArrayToHex(raw.color, annotationType);

      const first = rects[0];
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
        rectsJson: rects,
        selectedText,
        noteText,
        author,
        subtype,
        isFromNodaria,
        // Treat FreeText and any standalone external text callout as free text when imported from external readers
        isFreeText: subtype === 'FreeText' || (subtype === 'Text' && !isFromNodaria),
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
        const isFreeNote = Boolean(ann.noteFormatJson?.isFreeNote || isFreeText);
        const subtypeName =
          ann.annotationType === 'underline' ? 'Underline' : 'Highlight';
        const nmValue = `nodaria-${ann.id}`;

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
