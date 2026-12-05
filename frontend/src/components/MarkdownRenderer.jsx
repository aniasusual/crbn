import { memo, useMemo, useCallback } from 'react';
import {
  decodeDriveHref,
  isDangerousSchemeHref,
  isExternalHref,
  isProtocolRelativeHref,
  normalizeChatFilePath,
  openExternalUrl,
  renderChatMarkdownHtml,
} from '../lib/agenta-chat-links';
import './MarkdownRenderer.css';
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  onOpenFile = null,
  knownFiles = [],
}) {
  const html = useMemo(
    () => renderChatMarkdownHtml(content, knownFiles),
    [content, knownFiles]
  );

  const triggerOpenFile = useCallback(
    (filePath) => {
      if (!filePath) return;
      if (typeof onOpenFile === 'function') {
        onOpenFile(filePath);
        return;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('crbn:open-chat-file', { detail: { path: filePath } })
        );
      }
    },
    [onOpenFile]
  );

  const handleClick = useCallback(
    (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;

      const fileEl = target.closest('[data-file-path]');
      if (fileEl) {
        e.preventDefault();
        e.stopPropagation();
        const fp = fileEl.getAttribute('data-file-path');
        if (fp) triggerOpenFile(fp);
        return;
      }

      const anchor = target.closest('a[href]');
      if (!anchor) return;
      const rawHref =
        anchor.getAttribute('data-external-href') ||
        anchor.getAttribute('href') ||
        '';
      if (!rawHref || rawHref === '#') {
        e.preventDefault();
        return;
      }
      if (isProtocolRelativeHref(rawHref) || isDangerousSchemeHref(rawHref)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (isExternalHref(rawHref) || /^www\./i.test(rawHref)) {
        if (!rawHref.startsWith('#')) {
          e.preventDefault();
          e.stopPropagation();
          openExternalUrl(rawHref);
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const fp = normalizeChatFilePath(decodeDriveHref(rawHref));
      if (fp) triggerOpenFile(fp);
    },
    [triggerOpenFile]
  );

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const fileEl = target.closest('[data-file-path]');
      if (fileEl) {
        e.preventDefault();
        e.stopPropagation();
        const fp = fileEl.getAttribute('data-file-path');
        if (fp) triggerOpenFile(fp);
      }
    },
    [triggerOpenFile]
  );

  return (
    <div
      className="markdown-body"
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

export default MarkdownRenderer;
