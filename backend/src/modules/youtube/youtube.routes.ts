import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';

export const youtubeRouter = Router();

interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

interface YoutubeChapterItem {
  title: string;
  startSec: number;
}

interface TranscriptCacheEntry {
  available: boolean;
  language: string | null;
  segments: TranscriptSegment[];
  chapters: YoutubeChapterItem[];
  fetchedAt: number;
}

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const CACHE_TTL_MS = 15 * 60 * 1000;
const transcriptCache = new Map<string, TranscriptCacheEntry>();

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractCaptionTracksFromHtml(html: string): Array<{
  baseUrl: string;
  languageCode: string;
  kind?: string;
}> {
  const marker = '"captionTracks":';
  const startIdx = html.indexOf(marker);
  if (startIdx < 0) return [];

  const arrStart = html.indexOf('[', startIdx + marker.length);
  if (arrStart < 0) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;
  let arrEnd = -1;

  for (let i = arrStart; i < html.length; i += 1) {
    const ch = html[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          arrEnd = i;
          break;
        }
      }
    }
  }

  if (arrEnd < 0) return [];
  try {
    const raw = JSON.parse(html.slice(arrStart, arrEnd + 1));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (t): t is { baseUrl: string; languageCode: string; kind?: string } =>
          t && typeof t.baseUrl === 'string' && typeof t.languageCode === 'string',
      )
      .map((t) => ({
        baseUrl: t.baseUrl.replace(/\\u0026/g, '&'),
        languageCode: t.languageCode,
        kind: typeof t.kind === 'string' ? t.kind : undefined,
      }));
  } catch {
    return [];
  }
}

function parseJson3Transcript(rawJson: string): TranscriptSegment[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      events?: Array<{
        tStartMs?: number;
        dDurationMs?: number;
        segs?: Array<{ utf8?: string }>;
      }>;
    };
    if (!Array.isArray(parsed.events)) return [];
    const out: TranscriptSegment[] = [];
    for (const ev of parsed.events) {
      if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;
      const text = decodeHtmlEntities(ev.segs.map((s) => s.utf8 ?? '').join(''));
      if (!text) continue;
      const startSec = Math.max(0, Number((ev.tStartMs / 1000).toFixed(2)));
      const durSec = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs / 1000 : 4;
      out.push({
        startSec,
        endSec: Number((startSec + durSec).toFixed(2)),
        text,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseXmlTranscript(xml: string): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  const regex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const startSec = Number(match[1]);
    const durSec = match[2] ? Number(match[2]) : 4;
    const text = decodeHtmlEntities(match[3].replace(/<[^>]+>/g, ' '));
    if (!Number.isFinite(startSec) || !text) continue;
    out.push({
      startSec: Math.max(0, Number(startSec.toFixed(2))),
      endSec: Number((startSec + (Number.isFinite(durSec) && durSec > 0 ? durSec : 4)).toFixed(2)),
      text,
    });
  }
  return out;
}

function parseTimestampToSeconds(raw: string): number | null {
  const parts = raw
    .trim()
    .split(':')
    .map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return Math.floor(parts[0] * 60 + parts[1]);
  if (parts.length === 3) return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  return null;
}

function unescapeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/"/g, '\\"')}"`) as string;
  } catch {
    return raw
      .replace(/\\n/g, '\n')
      .replace(/\\u0026/g, '&')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}

function extractChaptersFromHtml(html: string): YoutubeChapterItem[] {
  const found: YoutubeChapterItem[] = [];
  const seenSec = new Set<number>();

  const pushChapter = (title: string, startSec: number) => {
    const cleanTitle = decodeHtmlEntities(title).replace(/^[\s\-–—•·:|]+/, '').trim();
    const sec = Math.max(0, Math.floor(startSec));
    if (!cleanTitle || seenSec.has(sec)) return;
    seenSec.add(sec);
    found.push({ title: cleanTitle.slice(0, 140), startSec: sec });
  };

  // Strategy 1: YouTube structured chapters (macroMarkersListItemRenderer / chapterRenderer)
  const rendererRegex =
    /"(?:macroMarkersListItemRenderer|chapterRenderer)":\{"title":\{"simpleText":"((?:\\.|[^"\\])+)"\}[\s\S]{0,600}?"timeRangeStartMillis":(?:"(\d+)"|(\d+))/g;
  let m: RegExpExecArray | null;
  while ((m = rendererRegex.exec(html)) !== null) {
    const title = unescapeJsonString(m[1]);
    const ms = Number(m[2] ?? m[3]);
    if (Number.isFinite(ms) && ms >= 0) {
      pushChapter(title, Math.floor(ms / 1000));
    }
  }

  // Strategy 2: Fallback to shortDescription timestamp lines (e.g. "00:00 Intro", "1:04:15 Summary")
  if (found.length === 0) {
    const descMatch = /"shortDescription":"((?:\\.|[^"\\])*)"/.exec(html);
    if (descMatch?.[1]) {
      const desc = unescapeJsonString(descMatch[1]);
      const lines = desc.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Match timestamp at start or end of line: "01:23 Title" or "Title - 01:23"
        const startMatch = /^[\[\(]?(\d{1,2}:\d{2}(?::\d{2})?)[\]\)]?\s*[-–—:|•]?\s*(.+)$/.exec(
          trimmed,
        );
        if (startMatch) {
          const sec = parseTimestampToSeconds(startMatch[1]);
          if (sec !== null && startMatch[2].trim().length >= 2) {
            pushChapter(startMatch[2], sec);
            continue;
          }
        }
        const endMatch = /^(.+?)\s*[-–—:|•]?\s*[\[\(]?(\d{1,2}:\d{2}(?::\d{2})?)[\]\)]?$/.exec(
          trimmed,
        );
        if (endMatch) {
          const sec = parseTimestampToSeconds(endMatch[2]);
          if (sec !== null && endMatch[1].trim().length >= 2) {
            pushChapter(endMatch[1], sec);
          }
        }
      }
      // YouTube requires at least 2 timestamps to be treated as chapters
      if (found.length < 2) {
        found.length = 0;
      }
    }
  }

  return found.sort((a, b) => a.startSec - b.startSec);
}

youtubeRouter.get(
  '/transcript',
  asyncHandler(async (req: Request, res: Response) => {
    const videoId = String(req.query.videoId ?? '').trim();
    if (!YOUTUBE_ID_REGEX.test(videoId)) {
      throw new HttpError(400, 'videoId debe ser un identificador válido de YouTube.');
    }

    const cached = transcriptCache.get(videoId);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      res.status(200).json({
        videoId,
        available: cached.available,
        language: cached.language,
        segments: cached.segments,
        chapters: cached.chapters,
      });
      return;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=es`, {
        headers: {
          'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!pageRes.ok) {
        const empty: TranscriptCacheEntry = {
          available: false,
          language: null,
          segments: [],
          chapters: [],
          fetchedAt: Date.now(),
        };
        transcriptCache.set(videoId, empty);
        res.status(200).json({ videoId, ...empty });
        return;
      }

      const html = await pageRes.text();
      const chapters = extractChaptersFromHtml(html);
      const tracks = extractCaptionTracksFromHtml(html);

      if (tracks.length === 0) {
        const empty: TranscriptCacheEntry = {
          available: false,
          language: null,
          segments: [],
          chapters,
          fetchedAt: Date.now(),
        };
        transcriptCache.set(videoId, empty);
        res.status(200).json({ videoId, ...empty });
        return;
      }

      // Prefer manual Spanish -> auto Spanish -> manual English -> auto English -> first track
      const pickTrack =
        tracks.find((t) => t.languageCode.startsWith('es') && t.kind !== 'asr') ??
        tracks.find((t) => t.languageCode.startsWith('es')) ??
        tracks.find((t) => t.languageCode.startsWith('en') && t.kind !== 'asr') ??
        tracks.find((t) => t.languageCode.startsWith('en')) ??
        tracks[0];

      const jsonUrl = pickTrack.baseUrl.includes('fmt=')
        ? pickTrack.baseUrl
        : `${pickTrack.baseUrl}&fmt=json3`;

      const trackController = new AbortController();
      const trackTimeout = setTimeout(() => trackController.abort(), 6000);
      const trackRes = await fetch(jsonUrl, { signal: trackController.signal });
      clearTimeout(trackTimeout);

      let segments: TranscriptSegment[] = [];
      if (trackRes.ok) {
        const body = await trackRes.text();
        segments = body.trim().startsWith('{')
          ? parseJson3Transcript(body)
          : parseXmlTranscript(body);
      }

      const entry: TranscriptCacheEntry = {
        available: segments.length > 0,
        language: segments.length > 0 ? pickTrack.languageCode : null,
        segments,
        chapters,
        fetchedAt: Date.now(),
      };
      transcriptCache.set(videoId, entry);
      res.status(200).json({
        videoId,
        available: entry.available,
        language: entry.language,
        segments: entry.segments,
        chapters: entry.chapters,
      });
    } catch {
      const empty: TranscriptCacheEntry = {
        available: false,
        language: null,
        segments: [],
        chapters: [],
        fetchedAt: Date.now(),
      };
      transcriptCache.set(videoId, empty);
      res.status(200).json({
        videoId,
        available: false,
        language: null,
        segments: [],
        chapters: [],
      });
    }
  }),
);
