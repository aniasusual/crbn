import { useState, useMemo, useEffect, useCallback } from 'react';
import { API_BASE_URL } from '../../config';
import {
  downloadAuthenticatedUrl,
  fetchAuthenticatedBlobUrl,
} from '../../lib/app-auth';
import './MediaArtifactPreview.css';

const VIDEO_EXTS = ['.mp4', '.webm', '.mov'];
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'];
const AUDIO_EXTS = ['.mp3', '.wav', '.ogg'];
const PDF_EXTS = ['.pdf'];

function getLowerExt(filePath) {
  const clean = String(filePath || '').split('?')[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot) : '';
}

export function getMediaKind(filePath) {
  const ext = getLowerExt(filePath);
  if (VIDEO_EXTS.includes(ext)) return 'video';
  if (IMAGE_EXTS.includes(ext)) return 'image';
  if (PDF_EXTS.includes(ext)) return 'pdf';
  if (AUDIO_EXTS.includes(ext)) return 'audio';
  return null;
}

export function isBinaryMediaPath(filePath) {
  return getMediaKind(filePath) !== null;
}

export function getMediaBadgeLabel(filePath) {
  const ext = getLowerExt(filePath);
  if (!isBinaryMediaPath(filePath)) return null;
  return ext.replace(/^\./, '').toUpperCase();
}

export function buildArtifactMediaUrl(projectName, department, artifactPath) {
  if (!projectName || !artifactPath) return '';
  const dept = department || 'growth';
  return `${API_BASE_URL}/api/projects/${encodeURIComponent(
    projectName
  )}/company/dashboard-artifact?dept=${encodeURIComponent(
    dept
  )}&path=${encodeURIComponent(artifactPath)}&raw=1`;
}

export function extractMediaPathsFromRecord(record) {
  if (!record || typeof record !== 'object') return [];
  const found = [];
  const seen = new Set();
  const pushIfMedia = (val) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed || !isBinaryMediaPath(trimmed) || seen.has(trimmed)) return;
    seen.add(trimmed);
    found.push(trimmed);
  };

  for (const key of ['media_files', 'media_paths', 'slides', 'assets', 'screenshots']) {
    const arr = record[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === 'string') {
          pushIfMedia(item);
        } else if (item && typeof item === 'object' && typeof item.path === 'string') {
          pushIfMedia(item.path);
        }
      }
    }
  }
  for (const key of ['video_path', 'image_path', 'pdf_path', 'artifact_path', 'path']) {
    pushIfMedia(record[key]);
  }
  return found;
}

export default function MediaArtifactPreview({
  projectName,
  department = 'growth',
  paths = [],
  title = 'Media deliverable',
  compact = false,
}) {
  const mediaItems = useMemo(() => {
    return (Array.isArray(paths) ? paths : [])
      .map((p) => {
        const kind = getMediaKind(p);
        if (!kind) return null;
        return {
          path: p,
          kind,
          label: String(p).split('/').pop() || title,
          url: buildArtifactMediaUrl(projectName, department, p),
        };
      })
      .filter(Boolean);
  }, [paths, projectName, department, title]);

  const [activeIndex, setActiveIndex] = useState(0);
  const [mediaBlobState, setMediaBlobState] = useState({
    url: '',
    objectUrl: '',
    loading: false,
    error: null,
  });
  const [downloading, setDownloading] = useState(false);

  const safeIdx = mediaItems.length > 0 ? Math.min(activeIndex, mediaItems.length - 1) : 0;
  const current = mediaItems[safeIdx] || null;
  const currentUrl = current?.url || '';

  useEffect(() => {
    if (!currentUrl) {
      setMediaBlobState({ url: '', objectUrl: '', loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    let activeObjectUrl = '';
    setMediaBlobState({ url: currentUrl, objectUrl: '', loading: true, error: null });

    fetchAuthenticatedBlobUrl(currentUrl, controller.signal)
      .then(({ objectUrl }) => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        activeObjectUrl = objectUrl;
        setMediaBlobState({
          url: currentUrl,
          objectUrl,
          loading: false,
          error: null,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setMediaBlobState({
          url: currentUrl,
          objectUrl: '',
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to load media file',
        });
      });

    return () => {
      controller.abort();
      if (activeObjectUrl) {
        try {
          URL.revokeObjectURL(activeObjectUrl);
        } catch {}
      }
    };
  }, [currentUrl]);

  const handleDownload = useCallback(async () => {
    if (!current || downloading) return;
    setDownloading(true);
    try {
      const sep = current.url.includes('?') ? '&' : '?';
      await downloadAuthenticatedUrl(`${current.url}${sep}download=1`, current.label);
    } catch {} finally {
      setDownloading(false);
    }
  }, [current, downloading]);

  if (!current) return null;
  const resolvedSrc =
    mediaBlobState.url === current.url ? mediaBlobState.objectUrl : '';

  return (
    <div className={`ag-media-viewer ${compact ? 'ag-media-viewer--compact' : ''}`}>
      <div className="ag-media-viewer__stage">
        {mediaBlobState.loading && !resolvedSrc ? (
          <div style={{ padding: '28px 16px', fontSize: 12, color: 'var(--ink-2)' }}>
            Loading {current.label}…
          </div>
        ) : mediaBlobState.error ? (
          <div style={{ padding: '28px 16px', fontSize: 12, color: 'var(--status-red-fg)' }}>
            Could not load {current.label}: {mediaBlobState.error}
          </div>
        ) : resolvedSrc ? (
          <>
            {current.kind === 'video' && (
              <video
                key={resolvedSrc}
                className="ag-media-viewer__video"
                src={resolvedSrc}
                controls
                playsInline
                preload="metadata"
              />
            )}
            {current.kind === 'image' && (
              <img
                key={resolvedSrc}
                className="ag-media-viewer__image"
                src={resolvedSrc}
                alt={current.label}
              />
            )}
            {current.kind === 'pdf' && (
              <iframe
                key={resolvedSrc}
                className="ag-media-viewer__pdf"
                src={resolvedSrc}
                title={current.label}
              />
            )}
            {current.kind === 'audio' && (
              <audio
                key={resolvedSrc}
                className="ag-media-viewer__audio"
                src={resolvedSrc}
                controls
              />
            )}
          </>
        ) : null}
      </div>

      <div className="ag-media-viewer__bar">
        <span className="ag-media-viewer__filename" title={current.path}>
          {current.label}
        </span>
        <div className="ag-media-viewer__controls">
          {mediaItems.length > 1 && (
            <>
              <button
                type="button"
                className="ag-media-viewer__btn"
                disabled={safeIdx <= 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
              >
                Prev
              </button>
              <span className="ag-media-viewer__counter">
                {safeIdx + 1} / {mediaItems.length}
              </span>
              <button
                type="button"
                className="ag-media-viewer__btn"
                disabled={safeIdx >= mediaItems.length - 1}
                onClick={() => setActiveIndex((i) => Math.min(mediaItems.length - 1, i + 1))}
              >
                Next
              </button>
            </>
          )}
          <button
            type="button"
            className="ag-media-viewer__link"
            style={{ cursor: 'pointer', fontFamily: 'inherit' }}
            disabled={downloading}
            onClick={handleDownload}
          >
            {downloading ? 'Saving…' : 'Download'}
          </button>
        </div>
      </div>
    </div>
  );
}
