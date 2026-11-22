import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import './ChatHeaderActionsMenu.css';

const MoreHorizontalIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="1.25" fill="currentColor" />
    <circle cx="19" cy="12" r="1.25" fill="currentColor" />
    <circle cx="5" cy="12" r="1.25" fill="currentColor" />
  </svg>
);

const BranchIcon = ({ size = 13 }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    stroke="currentColor"
    strokeWidth="2"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <line x1="6" y1="3" x2="6" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </svg>
);

const TreeIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="11"
    height="11"
    stroke="currentColor"
    strokeWidth="2"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="5" r="3" />
    <circle cx="6" cy="19" r="3" />
    <circle cx="18" cy="19" r="3" />
    <line x1="12" y1="8" x2="12" y2="12" />
    <path d="M6 16v-1a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v1" />
  </svg>
);

const CheckIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="12"
    height="12"
    stroke="currentColor"
    strokeWidth="2.4"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const TrashIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="11"
    height="11"
    stroke="currentColor"
    strokeWidth="2"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const GitHubIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
    />
  </svg>
);

const ClearIcon = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
    <path d="M22 21H7" />
    <path d="m5 11 9 9" />
  </svg>
);

const ChevronRightIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

export default function ChatHeaderActionsMenu({
  activeBranch = 'main',
  branches = [],
  onSelectBranch,
  onDeleteBranch,
  onOpenTreeView,
  onOpenPush,
  onExecuteClear,
  isAgentRunning = false,
}) {
  const [open, setOpen] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });
  const rootRef = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const branchList =
    branches && branches.length > 0
      ? branches
      : [{ id: `b_${activeBranch || 'main'}`, name: activeBranch || 'main' }];

  const closeMenu = () => {
    setOpen(false);
    setConfirmingClear(false);
  };

  useEffect(() => {
    if (!open) return;
    const onOutside = (e) => {
      const clickedRoot = rootRef.current && rootRef.current.contains(e.target);
      const clickedMenu = menuRef.current && menuRef.current.contains(e.target);
      if (!clickedRoot && !clickedMenu) {
        closeMenu();
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeMenu();
      }
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const handleToggle = (e) => {
    e.stopPropagation();
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const menuWidth = 268;
      const clampedLeft = Math.max(
        10,
        Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 10)
      );
      setMenuPos({
        top: rect.bottom + 8,
        left: clampedLeft,
      });
      setConfirmingClear(false);
    }
    setOpen((prev) => !prev);
  };

  const handleSelectBranch = (name) => {
    if (isAgentRunning) return;
    if (name !== activeBranch) {
      onSelectBranch?.(name);
    }
    closeMenu();
  };

  const handleDeleteBranchClick = (e, name) => {
    e.stopPropagation();
    if (isAgentRunning || name === 'main' || name === activeBranch) return;
    if (confirm(`Are you sure you want to delete branch "${name}"?`)) {
      onDeleteBranch?.(name);
    }
  };

  return (
    <div className="crbn-chat-menu" ref={rootRef}>
      <button
        ref={btnRef}
        type="button"
        className={`crbn-chat-menu__trigger ${open ? 'is-open' : ''}`}
        onClick={handleToggle}
        title={`Workspace actions • Branch: ${activeBranch}`}
        aria-label="Workspace actions"
        aria-expanded={open}
      >
        <MoreHorizontalIcon />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            className="crbn-chat-menu__popover"
            style={{
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
            }}
            role="menu"
            aria-label="Workspace actions"
          >
            {/* Section 1: Branches */}
            <div className="crbn-chat-menu__section">
              <div className="crbn-chat-menu__section-header">
                <span className="crbn-chat-menu__section-title">Branches</span>
                <button
                  type="button"
                  className="crbn-chat-menu__tree-btn"
                  onClick={() => {
                    closeMenu();
                    onOpenTreeView?.();
                  }}
                  title="View complete session & branch tree"
                >
                  <TreeIcon />
                  <span>View Tree</span>
                </button>
              </div>

              <div className="crbn-chat-menu__branch-list">
                {branchList.map((b) => {
                  const isActive = b.name === activeBranch;
                  return (
                    <div
                      key={b.id || b.name}
                      className={`crbn-chat-menu__branch-item ${
                        isActive ? 'is-active' : ''
                      } ${isAgentRunning && !isActive ? 'is-disabled' : ''}`}
                      onClick={() => handleSelectBranch(b.name)}
                      role="menuitemradio"
                      aria-checked={isActive}
                    >
                      <div className="crbn-chat-menu__branch-left">
                        <span className="crbn-chat-menu__branch-icon">
                          <BranchIcon size={12} />
                        </span>
                        <span className="crbn-chat-menu__branch-name">{b.name}</span>
                      </div>

                      <div className="crbn-chat-menu__branch-actions">
                        {isActive ? (
                          <span className="crbn-chat-menu__check">
                            <CheckIcon />
                          </span>
                        ) : b.name !== 'main' && !isAgentRunning ? (
                          <button
                            type="button"
                            className="crbn-chat-menu__branch-delete"
                            title={`Delete ${b.name}`}
                            onClick={(e) => handleDeleteBranchClick(e, b.name)}
                          >
                            <TrashIcon />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="crbn-chat-menu__divider" />

            {/* Section 2: GitHub & Context Actions */}
            <div className="crbn-chat-menu__list">
              <button
                type="button"
                className="crbn-chat-menu__row"
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  onOpenPush?.();
                }}
              >
                <span className="crbn-chat-menu__row-icon">
                  <GitHubIcon />
                </span>
                <span className="crbn-chat-menu__row-body">
                  <span className="crbn-chat-menu__row-title">Push to GitHub</span>
                  <span className="crbn-chat-menu__row-sub">
                    Sync commits or publish repository
                  </span>
                </span>
                <span className="crbn-chat-menu__row-right">
                  <ChevronRightIcon />
                </span>
              </button>

              {!confirmingClear ? (
                <button
                  type="button"
                  className="crbn-chat-menu__row"
                  role="menuitem"
                  disabled={isAgentRunning}
                  onClick={() => setConfirmingClear(true)}
                  title={
                    isAgentRunning
                      ? 'Cannot clear context while agent is generating'
                      : 'Reset conversation memory while keeping workspace files & git intact'
                  }
                >
                  <span className="crbn-chat-menu__row-icon">
                    <ClearIcon />
                  </span>
                  <span className="crbn-chat-menu__row-body">
                    <span className="crbn-chat-menu__row-title">Clear Context</span>
                    <span className="crbn-chat-menu__row-sub">
                      {isAgentRunning
                        ? 'Unavailable while generating'
                        : 'Reset AI memory, keep files & git'}
                    </span>
                  </span>
                  <span className="crbn-chat-menu__row-right">
                    <ChevronRightIcon />
                  </span>
                </button>
              ) : (
                <div className="crbn-chat-menu__confirm">
                  <div className="crbn-chat-menu__confirm-title">
                    Reset conversation context?
                  </div>
                  <div className="crbn-chat-menu__confirm-desc">
                    AI memory will be dropped. Your workspace files, git commits, and
                    checkpoints remain safe.
                  </div>
                  <div className="crbn-chat-menu__confirm-actions">
                    <button
                      type="button"
                      className="crbn-chat-menu__confirm-cancel"
                      onClick={() => setConfirmingClear(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="crbn-chat-menu__confirm-danger"
                      onClick={() => {
                        closeMenu();
                        onExecuteClear?.();
                      }}
                    >
                      Clear Context
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
