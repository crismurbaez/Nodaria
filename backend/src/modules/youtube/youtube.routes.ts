import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';

export const youtubeRouter = Router();

interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

interface TranscriptCacheEntry {
  available: boolean;
  language: string | null;
  segments: TranscriptSegment[];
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
          fetchedAt: Date.now(),
        };
        transcriptCache.set(videoId, empty);
        res.status(200).json({ videoId, ...empty });
        return;
      }

      const html = await pageRes.text();
      const tracks = extractCaptionTracksFromHtml(html);

      if (tracks.length === 0) {
        const empty: TranscriptCacheEntry = {
          available: false,
          language: null,
          segments: [],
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
        fetchedAt: Date.now(),
      };
      transcriptCache.set(videoId, entry);
      res.status(200).json({
        videoId,
        available: entry.available,
        language: entry.language,
        segments: entry.segments,
      });
    } catch {
      const empty: TranscriptCacheEntry = {
        available: false,
        language: null,
        segments: [],
        fetchedAt: Date.now(),
      };
      transcriptCache.set(videoId, empty);
      res.status(200).json({
        videoId,
        available: false,
        language: null,
        segments: [],
      });
    }
  }),
);
