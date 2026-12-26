import { Injectable } from '@angular/core';
import { PDFDocument } from 'pdf-lib';

interface QpdfRuntimeFS {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
}

interface QpdfRuntimeInstance {
  callMain(args: string[]): number;
  FS: QpdfRuntimeFS;
}

type QpdfModuleFactory = (options: {
  locateFile: (path: string) => string;
  noInitialRun: boolean;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
}) => Promise<QpdfRuntimeInstance>;

declare global {
  interface Window {
    Module?: QpdfModuleFactory;
  }
}

@Injectable({ providedIn: 'root' })
export class PdfRepairService {
  private factoryPromise: Promise<QpdfModuleFactory> | null = null;

  /**
   * Rebuilds a damaged PDF's cross-reference table and repairs legacy/corrupt structures
   * 100% locally in the browser via lazy-loaded QPDF WebAssembly, preserving selectable
   * OCR text, page quality, bookmarks, and valid annotations.
   *
   * Multi-stage resilient recovery cascade:
   * 0) Strip any leading junk/BOM/whitespace before `%PDF-` so QPDF file_offset_adjustment === 0.
   * 1) Standard QPDF rewrite with classic xref table (`--object-streams=disable`).
   * 2) QPDF with `--ignore-xref-streams`.
   * 3) Walk backwards through up to 8 previous `%%EOF` revisions (rolling back any broken
   *    incremental updates; Nodaria re-embeds all current annotations right afterward).
   * 4) Full chunked object-index rebuild (scans top-level `N G obj` + decompresses `/Type /ObjStm`
   *    streams via native `DecompressionStream`, emits a clean classic `xref` + `trailer`, and
   *    normalizes through QPDF).
   * 5) `pdf-lib` tolerant structural rewrite (`throwOnInvalidObject: false`, `useObjectStreams: false`)
   *    followed by QPDF normalization if possible.
   */
  async repairPdfBlob(sourceBlob: Blob): Promise<Blob> {
    const createQpdf = await this.loadQpdfFactory();
    const rawBytes = new Uint8Array(await sourceBlob.arrayBuffer());

    const headerOffset = this.findPdfHeaderOffset(rawBytes);
    const headerTrimmed = headerOffset > 0 ? rawBytes.subarray(headerOffset) : rawBytes;
    const prevEofSlices = this.collectPreviousEofSlices(headerTrimmed, 8);

    console.info('[Nodaria PDF Repair] Diagnóstico inicial:', {
      rawBytes: rawBytes.length,
      headerOffset,
      firstBytesPreview: this.previewAscii(rawBytes.subarray(0, Math.min(32, rawBytes.length))),
      trimmedHeaderPreview: this.previewAscii(
        headerTrimmed.subarray(0, Math.min(16, headerTrimmed.length)),
      ),
      previousEofCandidates: prevEofSlices.length,
    });

    const qpdfAttempts: Array<{
      label: string;
      getBytes: () => Promise<Uint8Array | null> | Uint8Array | null;
      args: string[];
    }> = [
      {
        label: 'standard',
        getBytes: () => headerTrimmed,
        args: ['--warning-exit-0', '--object-streams=disable'],
      },
      {
        label: 'ignore-xref-streams',
        getBytes: () => headerTrimmed,
        args: ['--warning-exit-0', '--ignore-xref-streams', '--object-streams=disable'],
      },
    ];

    // If raw file had leading bytes, also try rawBytes once in case offsets were shifted
    if (headerOffset > 0) {
      qpdfAttempts.push({
        label: 'raw-untrimmed-standard',
        getBytes: () => rawBytes,
        args: ['--warning-exit-0', '--object-streams=disable'],
      });
    }

    // Walk back through earlier %%EOF revisions (handles multiple broken incremental saves)
    prevEofSlices.forEach((slice, idx) => {
      qpdfAttempts.push({
        label: `prev-eof-${idx + 1}-standard`,
        getBytes: () => slice,
        args: ['--warning-exit-0', '--object-streams=disable'],
      });
      qpdfAttempts.push({
        label: `prev-eof-${idx + 1}-ignore-xref-streams`,
        getBytes: () => slice,
        args: ['--warning-exit-0', '--ignore-xref-streams', '--object-streams=disable'],
      });
    });

    // Rebuild classic xref (including unpacking compressed /Type /ObjStm streams)
    let rebuiltLatestCache: Uint8Array | null | undefined;
    const getRebuiltLatest = async (): Promise<Uint8Array | null> => {
      if (rebuiltLatestCache === undefined) {
        rebuiltLatestCache = await this.rebuildClassicXref(headerTrimmed);
      }
      return rebuiltLatestCache;
    };

    qpdfAttempts.push({
      label: 'rebuilt-xref-plus-qpdf',
      getBytes: getRebuiltLatest,
      args: ['--warning-exit-0', '--object-streams=disable'],
    });

    // Also try rebuilding xref on the oldest reachable %%EOF slice (before any bad incremental saves)
    if (prevEofSlices.length > 0) {
      const oldestSlice = prevEofSlices[prevEofSlices.length - 1];
      qpdfAttempts.push({
        label: 'oldest-eof-rebuilt-xref-plus-qpdf',
        getBytes: () => this.rebuildClassicXref(oldestSlice),
        args: ['--warning-exit-0', '--object-streams=disable'],
      });
    }

    let lastError: unknown = null;

    for (const attempt of qpdfAttempts) {
      let candidateBytes: Uint8Array | null = null;
      try {
        candidateBytes = await attempt.getBytes();
      } catch (prepErr) {
        console.warn(`Preparación de reparación PDF (${attempt.label}) falló:`, prepErr);
        lastError = prepErr;
        continue;
      }

      if (!candidateBytes || candidateBytes.byteLength < 64) {
        continue;
      }

      try {
        const repaired = await this.runQpdfOnce(createQpdf, candidateBytes, attempt.args);
        console.info(`[Nodaria PDF Repair] Reparación exitosa en etapa: ${attempt.label}`);
        return repaired;
      } catch (err) {
        console.warn(`Intento de reparación PDF (${attempt.label}) no alcanzó:`, err);
        lastError = err;
      }
    }

    // Stage 5: Tolerant pdf-lib rewrite fallback on rebuilt/trimmed candidates
    const pdfLibCandidates: Array<{ label: string; bytes: Uint8Array | null }> = [
      { label: 'pdf-lib-rebuilt', bytes: await getRebuiltLatest() },
      { label: 'pdf-lib-trimmed', bytes: headerTrimmed },
    ];
    if (prevEofSlices.length > 0) {
      pdfLibCandidates.push({
        label: 'pdf-lib-oldest-eof',
        bytes: prevEofSlices[prevEofSlices.length - 1],
      });
    }

    for (const candidate of pdfLibCandidates) {
      if (!candidate.bytes) {
        continue;
      }
      try {
        const rewritten = await this.rewriteWithPdfLib(candidate.bytes);
        // Try normalizing the pdf-lib output through QPDF for maximum cross-reader compatibility
        try {
          const normalized = await this.runQpdfOnce(createQpdf, rewritten, [
            '--warning-exit-0',
            '--object-streams=disable',
          ]);
          console.info(`[Nodaria PDF Repair] Reparación exitosa en etapa: ${candidate.label}+qpdf`);
          return normalized;
        } catch {
          console.info(`[Nodaria PDF Repair] Reparación exitosa en etapa: ${candidate.label}`);
          const copy = new Uint8Array(rewritten.byteLength);
          copy.set(rewritten);
          return new Blob([copy], { type: 'application/pdf' });
        }
      } catch (err) {
        console.warn(`Intento de reparación PDF (${candidate.label}) no alcanzó:`, err);
        lastError = err;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('No se pudo reparar la estructura del PDF.');
  }

  private async runQpdfOnce(
    createQpdf: QpdfModuleFactory,
    inputBytes: Uint8Array,
    flags: string[],
  ): Promise<Blob> {
    const logs: string[] = [];
    const qpdf = await createQpdf({
      locateFile: (path: string) =>
        path.endsWith('.wasm') ? 'assets/qpdf/qpdf.wasm' : `assets/qpdf/${path}`,
      noInitialRun: true,
      print: (msg: string) => logs.push(msg),
      printErr: (msg: string) => logs.push(msg),
    });

    const inputPath = '/nodaria_input.pdf';
    const outputPath = '/nodaria_repaired.pdf';

    try {
      qpdf.FS.writeFile(inputPath, inputBytes);

      let exitCode = 0;
      try {
        exitCode = qpdf.callMain([...flags, inputPath, outputPath]);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status !== 0 && status !== 3) {
          throw err;
        }
        exitCode = status;
      }

      if (exitCode !== 0 && exitCode !== 3) {
        throw new Error(
          `No se pudo reparar la estructura del PDF (código ${exitCode}${logs.length ? ': ' + logs.slice(-2).join(' ') : ''})`,
        );
      }

      const repairedBytes = qpdf.FS.readFile(outputPath);
      if (!repairedBytes || repairedBytes.byteLength < 100) {
        throw new Error('El documento reparado resultó vacío.');
      }

      const safeCopy = new Uint8Array(repairedBytes.byteLength);
      safeCopy.set(repairedBytes);
      return new Blob([safeCopy], { type: 'application/pdf' });
    } finally {
      try {
        qpdf.FS.unlink(inputPath);
      } catch {
        // Ignore cleanup errors
      }
      try {
        qpdf.FS.unlink(outputPath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private async rewriteWithPdfLib(bytes: Uint8Array): Promise<Uint8Array> {
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    if (doc.getPageCount() === 0) {
      throw new Error('El documento reescrito no contiene páginas.');
    }
    return doc.save({ useObjectStreams: false });
  }

  /**
   * Finds the exact byte offset of the `%PDF-` header within the first 64 KB.
   * Leading BOMs, whitespace, or capture headers before `%PDF-` shift QPDF's
   * internal `file_offset_adjustment`, causing `startxref` to overshoot `xref`.
   */
  private findPdfHeaderOffset(bytes: Uint8Array): number {
    const searchLimit = Math.min(bytes.length, 65536);
    for (let i = 0; i <= searchLimit - 5; i += 1) {
      if (
        bytes[i] === 0x25 && // %
        bytes[i + 1] === 0x50 && // P
        bytes[i + 2] === 0x44 && // D
        bytes[i + 3] === 0x46 && // F
        bytes[i + 4] === 0x2d // -
      ) {
        return i;
      }
    }
    return 0;
  }

  /**
   * Collects slices ending at earlier `%%EOF` markers (from newest previous down to oldest)
   * within the last 4 MB of the PDF. Useful when one or more incremental saves broke the tail.
   */
  private collectPreviousEofSlices(bytes: Uint8Array, maxRevisions: number): Uint8Array[] {
    const tailLen = Math.min(bytes.length, 4 * 1024 * 1024);
    const startOffset = bytes.length - tailLen;
    const tailText = new TextDecoder('latin1').decode(bytes.subarray(startOffset));

    const eofEndOffsets: number[] = [];
    let searchFrom = tailText.length;

    while (searchFrom > 0 && eofEndOffsets.length < maxRevisions + 1) {
      const idx = tailText.lastIndexOf('%%EOF', searchFrom - 1);
      if (idx < 0) {
        break;
      }
      const cutIndex = startOffset + idx + '%%EOF'.length;
      if (cutIndex >= 1024 && cutIndex <= bytes.length) {
        eofEndOffsets.push(cutIndex);
      }
      searchFrom = idx;
    }

    // Skip index 0 (the latest %%EOF at the end of the file) and return earlier revisions
    const slices: Uint8Array[] = [];
    for (let i = 1; i < eofEndOffsets.length && slices.length < maxRevisions; i += 1) {
      const cutIndex = eofEndOffsets[i];
      if (cutIndex < bytes.length) {
        slices.push(bytes.subarray(0, cutIndex));
      }
    }
    return slices;
  }

  /**
   * Scans a header-aligned PDF (`%PDF-` at offset 0) in low-memory 4 MB chunks to index
   * every top-level `N G obj` byte offset, decompresses any `/Type /ObjStm` compressed object
   * streams so hidden objects (like `/Catalog` or `/Pages`) are promoted to top-level objects,
   * and appends a syntactically valid classic `xref` table + `trailer`.
   */
  private async rebuildClassicXref(bytes: Uint8Array): Promise<Uint8Array | null> {
    const decoder = new TextDecoder('latin1');
    const encoder = new TextEncoder();
    const chunkSize = 4 * 1024 * 1024;
    const overlap = 1024;

    const offsets = new Map<number, { offset: number; gen: number }>();
    const objStmOffsets: number[] = [];
    let catalogRef: string | null = null;
    let trailerRootRef: string | null = null;
    let maxObjNum = 0;

    const objRegex =
      /(?:^|[\r\n])(\d{1,6})\s+(\d{1,3})\s+obj(?:\r?\n|\r|[ \t]+)(?=(?:<<|\[|\(|\/|<|\d|[+\-.]|true\b|false\b|null\b|endobj\b))/g;
    const rootRegex = /\/Root\s+(\d+)\s+(\d+)\s+R/g;

    for (let pos = 0; pos < bytes.length; pos += chunkSize) {
      const sliceStart = Math.max(0, pos - overlap);
      const sliceEnd = Math.min(bytes.length, pos + chunkSize);
      const text = decoder.decode(bytes.subarray(sliceStart, sliceEnd));

      objRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = objRegex.exec(text)) !== null) {
        const leadingChar = match[0][0];
        const localObjStart =
          match.index + (leadingChar === '\r' || leadingChar === '\n' ? 1 : 0);
        const absOffset = sliceStart + localObjStart;

        if (pos > 0 && absOffset < pos) {
          continue;
        }

        const num = Number(match[1]);
        const gen = Number(match[2]);
        if (!Number.isInteger(num) || num <= 0 || num > 1_000_000 || gen > 65535) {
          continue;
        }

        const snippet = text.slice(localObjStart, localObjStart + 600);
        // Skip broken/corrupt XRef stream objects so QPDF uses our clean classic xref instead
        if (/\/Type\s*\/XRef\b/.test(snippet)) {
          const rm = /\/Root\s+(\d+)\s+(\d+)\s+R/.exec(snippet);
          if (rm) {
            trailerRootRef = `${rm[1]} ${rm[2]} R`;
          }
          continue;
        }

        offsets.set(num, { offset: absOffset, gen });
        if (num > maxObjNum) {
          maxObjNum = num;
        }

        if (/\/Type\s*\/Catalog\b/.test(snippet)) {
          catalogRef = `${num} ${gen} R`;
        }

        if (/\/Type\s*\/ObjStm\b/.test(snippet)) {
          objStmOffsets.push(absOffset);
        }
      }

      rootRegex.lastIndex = 0;
      let rootMatch: RegExpExecArray | null;
      while ((rootMatch = rootRegex.exec(text)) !== null) {
        trailerRootRef = `${rootMatch[1]} ${rootMatch[2]} R`;
      }
    }

    // Unpack compressed objects from any /Type /ObjStm streams into appended top-level objects
    const extraChunks: Uint8Array[] = [];
    let appendCursor = bytes.length;
    let unpackedCompressedObjects = 0;

    for (const stmObjOffset of objStmOffsets) {
      const headerSlice = bytes.subarray(
        stmObjOffset,
        Math.min(bytes.length, stmObjOffset + 2048),
      );
      const headerText = decoder.decode(headerSlice);
      const streamRel = headerText.indexOf('stream');
      if (streamRel < 0) {
        continue;
      }

      const dictText = headerText.slice(0, streamRel);
      const nMatch = /\/N\s+(\d+)/.exec(dictText);
      const firstMatch = /\/First\s+(\d+)/.exec(dictText);
      if (!nMatch || !firstMatch) {
        continue;
      }

      const count = Number(nMatch[1]);
      const firstOffset = Number(firstMatch[1]);
      if (!Number.isInteger(count) || count <= 0 || !Number.isInteger(firstOffset) || firstOffset <= 0) {
        continue;
      }

      let sStart = stmObjOffset + streamRel + 6;
      if (bytes[sStart] === 0x0d && bytes[sStart + 1] === 0x0a) {
        sStart += 2;
      } else if (bytes[sStart] === 0x0a || bytes[sStart] === 0x0d) {
        sStart += 1;
      }

      const directLenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictText);
      let sEnd = -1;
      if (directLenMatch) {
        const candidateEnd = sStart + Number(directLenMatch[1]);
        if (candidateEnd > sStart && candidateEnd <= bytes.length) {
          sEnd = candidateEnd;
        }
      }
      if (sEnd < 0) {
        sEnd = this.findAsciiSequence(bytes, 'endstream', sStart, Math.min(bytes.length, sStart + 8 * 1024 * 1024));
        if (sEnd > sStart) {
          if (sEnd - 2 >= sStart && bytes[sEnd - 2] === 0x0d && bytes[sEnd - 1] === 0x0a) {
            sEnd -= 2;
          } else if (bytes[sEnd - 1] === 0x0a || bytes[sEnd - 1] === 0x0d) {
            sEnd -= 1;
          }
        }
      }

      if (sEnd <= sStart || sEnd > bytes.length) {
        continue;
      }

      const rawStream = bytes.subarray(sStart, sEnd);
      let unpackedBytes: Uint8Array | null = null;
      if (/\/FlateDecode\b/.test(dictText)) {
        unpackedBytes = await this.inflateZlib(rawStream);
      } else if (!/\/Filter\b/.test(dictText)) {
        unpackedBytes = rawStream;
      }

      if (!unpackedBytes || unpackedBytes.length <= firstOffset) {
        continue;
      }

      const pairHeader = decoder.decode(unpackedBytes.subarray(0, firstOffset)).trim();
      const nums = pairHeader.split(/\s+/).map(Number);
      const entries: Array<{ objNum: number; relOff: number }> = [];
      for (let k = 0; k < count && k * 2 + 1 < nums.length; k += 1) {
        const objNum = nums[k * 2];
        const relOff = nums[k * 2 + 1];
        if (Number.isInteger(objNum) && objNum > 0 && Number.isInteger(relOff) && relOff >= 0) {
          entries.push({ objNum, relOff });
        }
      }

      for (let k = 0; k < entries.length; k += 1) {
        const bodyStart = firstOffset + entries[k].relOff;
        const bodyEnd =
          k + 1 < entries.length
            ? firstOffset + entries[k + 1].relOff
            : unpackedBytes.length;
        if (bodyStart >= unpackedBytes.length || bodyEnd <= bodyStart) {
          continue;
        }

        const objNum = entries[k].objNum;
        const bodyBytes = unpackedBytes.subarray(bodyStart, bodyEnd);
        const bodyPreview = decoder.decode(bodyBytes.subarray(0, Math.min(300, bodyBytes.length)));

        const prefixBytes = encoder.encode(`\n${objNum} 0 obj\n`);
        const suffixBytes = encoder.encode('\nendobj\n');

        const newObjOffset = appendCursor + 1; // right after leading `\n`
        extraChunks.push(prefixBytes, bodyBytes, suffixBytes);
        appendCursor += prefixBytes.byteLength + bodyBytes.byteLength + suffixBytes.byteLength;

        offsets.set(objNum, { offset: newObjOffset, gen: 0 });
        if (objNum > maxObjNum) {
          maxObjNum = objNum;
        }
        if (/\/Type\s*\/Catalog\b/.test(bodyPreview)) {
          catalogRef = `${objNum} 0 R`;
        }
        unpackedCompressedObjects += 1;
      }
    }

    const rootRef = catalogRef ?? trailerRootRef;
    if (!rootRef || maxObjNum <= 0 || offsets.size === 0) {
      console.warn('[Nodaria PDF Repair] rebuildClassicXref no encontró objetos suficientes:', {
        rootRef,
        maxObjNum,
        indexedObjects: offsets.size,
      });
      return null;
    }

    const lines: string[] = [
      '',
      'xref',
      `0 ${maxObjNum + 1}`,
      '0000000000 65535 f ',
    ];

    for (let i = 1; i <= maxObjNum; i += 1) {
      const entry = offsets.get(i);
      if (entry) {
        lines.push(
          `${String(entry.offset).padStart(10, '0')} ${String(entry.gen).padStart(5, '0')} n `,
        );
      } else {
        lines.push('0000000000 65535 f ');
      }
    }

    // Offset of the `xref` line right after the leading `\n`
    const xrefOffset = appendCursor + 1;
    lines.push(
      'trailer',
      `<< /Size ${maxObjNum + 1} /Root ${rootRef} >>`,
      'startxref',
      String(xrefOffset),
      '%%EOF',
      '',
    );

    const footerBytes = encoder.encode(lines.join('\n'));
    const totalLength = appendCursor + footerBytes.byteLength;
    const combined = new Uint8Array(totalLength);

    let writePos = 0;
    combined.set(bytes, writePos);
    writePos += bytes.byteLength;
    for (const chunk of extraChunks) {
      combined.set(chunk, writePos);
      writePos += chunk.byteLength;
    }
    combined.set(footerBytes, writePos);

    console.info('[Nodaria PDF Repair] Índice clásico reconstruido:', {
      indexedObjects: offsets.size,
      maxObjNum,
      objStmStreams: objStmOffsets.length,
      unpackedCompressedObjects,
      rootRef,
      xrefOffset,
      xrefPrefix: this.previewAscii(combined.subarray(xrefOffset, Math.min(combined.length, xrefOffset + 12))),
    });

    return combined;
  }

  private async inflateZlib(compressed: Uint8Array): Promise<Uint8Array | null> {
    if (typeof DecompressionStream === 'undefined') {
      return null;
    }
    for (const format of ['deflate', 'deflate-raw'] as const) {
      try {
        const ds = new DecompressionStream(format);
        const writer = ds.writable.getWriter();
        const readPromise = new Response(ds.readable).arrayBuffer();
        const writePromise = writer
          .write(compressed as BufferSource)
          .then(() => writer.close())
          .catch(() => undefined);
        const [buf] = await Promise.all([readPromise, writePromise]);
        if (buf.byteLength > 0) {
          return new Uint8Array(buf);
        }
      } catch {
        // Try next deflate format
      }
    }
    return null;
  }

  private findAsciiSequence(
    bytes: Uint8Array,
    needle: string,
    fromIndex: number,
    endIndex: number,
  ): number {
    const nLen = needle.length;
    const limit = Math.min(endIndex, bytes.length) - nLen;
    const firstCode = needle.charCodeAt(0);
    for (let i = Math.max(0, fromIndex); i <= limit; i += 1) {
      if (bytes[i] !== firstCode) {
        continue;
      }
      let matched = true;
      for (let j = 1; j < nLen; j += 1) {
        if (bytes[i + j] !== needle.charCodeAt(j)) {
          matched = false;
          break;
        }
      }
      if (matched) {
        return i;
      }
    }
    return -1;
  }

  private previewAscii(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      if (b >= 32 && b <= 126) {
        out += String.fromCharCode(b);
      } else if (b === 10) {
        out += '\\n';
      } else if (b === 13) {
        out += '\\r';
      } else {
        out += `\\x${b.toString(16).padStart(2, '0')}`;
      }
    }
    return out;
  }

  private loadQpdfFactory(): Promise<QpdfModuleFactory> {
    if (this.factoryPromise) {
      return this.factoryPromise;
    }

    this.factoryPromise = new Promise<QpdfModuleFactory>((resolve, reject) => {
      if (typeof window.Module === 'function') {
        resolve(window.Module);
        return;
      }

      const existing = document.querySelector<HTMLScriptElement>(
        'script[src="assets/qpdf/qpdf.js"]',
      );
      if (existing) {
        existing.addEventListener('load', () => {
          if (typeof window.Module === 'function') {
            resolve(window.Module);
          } else {
            this.factoryPromise = null;
            reject(new Error('No se pudo inicializar el módulo de reparación.'));
          }
        });
        return;
      }

      const script = document.createElement('script');
      script.src = 'assets/qpdf/qpdf.js';
      script.async = true;
      script.onload = () => {
        if (typeof window.Module === 'function') {
          resolve(window.Module);
        } else {
          this.factoryPromise = null;
          reject(new Error('No se pudo inicializar el módulo de reparación.'));
        }
      };
      script.onerror = () => {
        this.factoryPromise = null;
        reject(new Error('No se pudo cargar el módulo de reparación de PDF.'));
      };
      document.head.appendChild(script);
    });

    return this.factoryPromise;
  }
}
