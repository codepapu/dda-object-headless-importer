import { useCallback, useMemo, useRef, useState } from 'react';

import {
  runCleanup,
  type CleanupProgress,
} from '@/services/objectCleanupExecutor';
import {
  scanServerInventory,
  type InventoryProgress,
  type ServerFolderGroup,
  type ServerInventory,
  type ServerObjectItem,
} from '@/services/serverInventoryService';
import type { ImportLogEntry } from '@/types/liferay';

const LOG_STATUS_LABEL: Record<ImportLogEntry['status'], string> = {
  pending: 'Pending',
  running: 'Running',
  success: 'Success',
  skipped: 'Skipped',
  error: 'Error',
};

interface ObjectRowProps {
  item: ServerObjectItem;
  selected: boolean;
  onToggle: (erc: string, checked: boolean) => void;
}

function ObjectRow({ item, selected, onToggle }: ObjectRowProps) {
  const hasLinks = item.incomingLinks > 0 || item.outgoingLinks > 0;

  return (
    <label className={`cleanup-item ${selected ? 'is-selected' : ''}`}>
      <input
        type="checkbox"
        checked={selected}
        disabled={!item.canDelete}
        onChange={(event) => onToggle(item.erc, event.target.checked)}
      />
      <div className="cleanup-item__body">
        <div className="cleanup-item__title-row">
          <strong>{item.label}</strong>
          {!item.canDelete ? (
            <span className="cleanup-item__badge cleanup-item__badge--locked">Protected</span>
          ) : null}
        </div>
        {hasLinks ? (
          <p className="cleanup-item__meta">
            {item.outgoingLinks > 0 ? (
              <span>
                Links to {item.outgoingLinks} other object
                {item.outgoingLinks === 1 ? '' : 's'}
              </span>
            ) : null}
            {item.incomingLinks > 0 ? (
              <span>
                {item.outgoingLinks > 0 ? ' · ' : ''}
                Linked from {item.incomingLinks} other object
                {item.incomingLinks === 1 ? '' : 's'}
              </span>
            ) : null}
            <span className="cleanup-item__meta-note"> — links will be removed first</span>
          </p>
        ) : (
          <p className="cleanup-item__meta">No links to other objects</p>
        )}
      </div>
    </label>
  );
}

interface FolderSectionProps {
  folder: ServerFolderGroup;
  selectedObjects: Set<string>;
  selectedFolders: Set<string>;
  onToggleObject: (erc: string, checked: boolean) => void;
  onToggleFolder: (erc: string, checked: boolean) => void;
}

function FolderSection({
  folder,
  selectedObjects,
  selectedFolders,
  onToggleObject,
  onToggleFolder,
}: FolderSectionProps) {
  const [expanded, setExpanded] = useState(true);
  const deletableObjects = folder.objects.filter((item) => item.canDelete);
  const allObjectsSelected =
    deletableObjects.length > 0 &&
    deletableObjects.every((item) => selectedObjects.has(item.erc));
  const folderSelected = selectedFolders.has(folder.erc);

  const selectAllInFolder = () => {
    onToggleFolder(folder.erc, true);
    for (const item of deletableObjects) {
      onToggleObject(item.erc, true);
    }
  };

  return (
    <section className="cleanup-folder">
      <div className="cleanup-folder__header">
        <button
          type="button"
          className="cleanup-folder__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path
              d={expanded ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <label className="cleanup-folder__select">
          <input
            type="checkbox"
            checked={folderSelected || allObjectsSelected}
            onChange={(event) => {
              if (event.target.checked) {
                selectAllInFolder();
              } else {
                onToggleFolder(folder.erc, false);
                for (const item of deletableObjects) {
                  onToggleObject(item.erc, false);
                }
              }
            }}
          />
          <div>
            <strong>{folder.label}</strong>
            <span className="cleanup-folder__count">
              {folder.objects.length} object{folder.objects.length === 1 ? '' : 's'}
            </span>
          </div>
        </label>
        <button type="button" className="btn btn--ghost btn--sm" onClick={selectAllInFolder}>
          Select folder
        </button>
      </div>

      {expanded ? (
        <div className="cleanup-folder__list">
          {folder.objects.length === 0 ? (
            <p className="cleanup-folder__empty">This folder is empty.</p>
          ) : (
            folder.objects.map((item) => (
              <ObjectRow
                key={item.erc}
                item={item}
                selected={selectedObjects.has(item.erc) || folderSelected}
                onToggle={onToggleObject}
              />
            ))
          )}
        </div>
      ) : null}
    </section>
  );
}

export interface ServerCleanupProps {
  onLogs?: (logs: ImportLogEntry[]) => void;
}

export function ServerCleanup({ onLogs }: ServerCleanupProps) {
  const [inventory, setInventory] = useState<ServerInventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [loadProgress, setLoadProgress] = useState<InventoryProgress | null>(null);
  const [removeProgress, setRemoveProgress] = useState<CleanupProgress | null>(null);
  const [selectedObjects, setSelectedObjects] = useState<Set<string>>(() => new Set());
  const [selectedFolders, setSelectedFolders] = useState<Set<string>>(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<ImportLogEntry[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const selectionSummary = useMemo(() => {
    const folderObjectErcs = new Set<string>();
    if (inventory) {
      for (const folder of inventory.folders) {
        if (selectedFolders.has(folder.erc)) {
          for (const item of folder.objects) {
            if (item.canDelete) {
              folderObjectErcs.add(item.erc);
            }
          }
        }
      }
    }

    const objectCount = new Set([...selectedObjects, ...folderObjectErcs]).size;
    return {
      objects: objectCount,
      folders: selectedFolders.size,
      total: objectCount + selectedFolders.size,
    };
  }, [inventory, selectedObjects, selectedFolders]);

  const handleLoad = async () => {
    setLoading(true);
    setError(null);
    setLoadProgress({ current: 0, total: 1, label: 'Loading…' });

    try {
      const result = await scanServerInventory(setLoadProgress);
      setInventory(result);
      setSelectedObjects(new Set());
      setSelectedFolders(new Set());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
      setLoadProgress(null);
    }
  };

  const toggleObject = useCallback((erc: string, checked: boolean) => {
    setSelectedObjects((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(erc);
      } else {
        next.delete(erc);
      }
      return next;
    });
  }, []);

  const toggleFolder = useCallback((erc: string, checked: boolean) => {
    setSelectedFolders((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(erc);
      } else {
        next.delete(erc);
      }
      return next;
    });
  }, []);

  const clearSelection = () => {
    setSelectedObjects(new Set());
    setSelectedFolders(new Set());
  };

  const handleRemove = async () => {
    if (selectionSummary.total === 0) {
      return;
    }

    setRemoving(true);
    setError(null);
    setLogs([]);
    setConfirmOpen(false);
    setUnderstood(false);

    const controller = new AbortController();
    abortRef.current = controller;

    const collectedLogs: ImportLogEntry[] = [];
    const appendLog = (entry: ImportLogEntry) => {
      collectedLogs.push(entry);
      setLogs((current) => [...current, entry]);
    };

    try {
      const folderOnly = Array.from(selectedFolders);
      const objectsOnly = Array.from(selectedObjects).filter((erc) => {
        if (!inventory) {
          return true;
        }
        for (const folder of inventory.folders) {
          if (selectedFolders.has(folder.erc)) {
            if (folder.objects.some((item) => item.erc === erc)) {
              return false;
            }
          }
        }
        return true;
      });

      const result = await runCleanup({
        objectErcs: objectsOnly,
        folderErcs: folderOnly,
        signal: controller.signal,
        onLog: (entry) =>
          appendLog({
            ...entry,
            timestamp: Date.now(),
          }),
        onProgress: setRemoveProgress,
      });

      onLogs?.(collectedLogs);

      if (result.aborted) {
        setError('Removal cancelled.');
      } else if (result.errors > 0) {
        setError(`Removal finished with ${result.errors} error(s). See the log below.`);
      }

      clearSelection();
      setLoading(true);
      try {
        const refreshed = await scanServerInventory();
        setInventory(refreshed);
      } catch {
        /* list may be stale after partial removal */
      } finally {
        setLoading(false);
      }
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        setError('Removal cancelled.');
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      setRemoving(false);
      setRemoveProgress(null);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const loadPercent = loadProgress
    ? Math.round((loadProgress.current / Math.max(loadProgress.total, 1)) * 100)
    : 0;
  const removePercent = removeProgress
    ? Math.round((removeProgress.current / Math.max(removeProgress.total, 1)) * 100)
    : 0;

  return (
    <div className="cleanup">
      <section className="explorer-hero">
        <div className="explorer-hero__text">
          <h2>Remove items from this server</h2>
          <p>
            See what data objects and folders exist on this site. You can remove an entire folder
            or individual objects. Any links between objects are disconnected first — then the
            items are removed.
          </p>
        </div>
        <button
          type="button"
          className="btn btn--primary btn--lg"
          disabled={loading || removing}
          onClick={handleLoad}
        >
          {loading ? 'Loading…' : inventory ? 'Refresh list' : 'Show what’s on the server'}
        </button>
      </section>

      {(loading || removing) && (
        <div className="explorer-progress" role="status">
          <div className="explorer-progress__label">
            {loading
              ? `Loading: ${loadProgress?.label ?? '…'} (${loadProgress?.current ?? 0}/${loadProgress?.total ?? 0})`
              : `Removing: ${removeProgress?.label ?? '…'} (${removeProgress?.current ?? 0}/${removeProgress?.total ?? 0})`}
          </div>
          <div className="explorer-progress__track">
            <div
              className="explorer-progress__bar"
              style={{ width: `${loading ? loadPercent : removePercent}%` }}
            />
          </div>
        </div>
      )}

      {error ? (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      ) : null}

      {!inventory && !loading ? (
        <div className="explorer-empty">
          <h3>Nothing loaded yet</h3>
          <p>
            Click <strong>Show what’s on the server</strong> to list folders and data objects
            currently on this Liferay site.
          </p>
        </div>
      ) : null}

      {inventory ? (
        <>
          <section className="explorer-summary">
            <div className="explorer-summary__text">
              <strong>{inventory.totalObjects}</strong> data object
              {inventory.totalObjects === 1 ? '' : 's'} on this server
              {inventory.folders.length > 0 ? (
                <span>
                  {' '}
                  in <strong>{inventory.folders.length}</strong> folder
                  {inventory.folders.length === 1 ? '' : 's'}
                </span>
              ) : null}
              .
            </div>
          </section>

          <div className="cleanup-list">
            {inventory.folders.map((folder) => (
              <FolderSection
                key={folder.erc}
                folder={folder}
                selectedObjects={selectedObjects}
                selectedFolders={selectedFolders}
                onToggleObject={toggleObject}
                onToggleFolder={toggleFolder}
              />
            ))}

            {inventory.ungrouped.length > 0 ? (
              <section className="cleanup-folder">
                <div className="cleanup-folder__header">
                  <div>
                    <strong>Not in a folder</strong>
                    <span className="cleanup-folder__count">
                      {inventory.ungrouped.length} object
                      {inventory.ungrouped.length === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>
                <div className="cleanup-folder__list">
                  {inventory.ungrouped.map((item) => (
                    <ObjectRow
                      key={item.erc}
                      item={item}
                      selected={selectedObjects.has(item.erc)}
                      onToggle={toggleObject}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </>
      ) : null}

      {selectionSummary.total > 0 ? (
        <div className="explorer-dock" role="region" aria-label="Removal actions">
          <div className="explorer-dock__info">
            <strong>{selectionSummary.total}</strong>
            <span>selected</span>
            {selectionSummary.folders > 0 ? (
              <span className="explorer-dock__hint">
                {selectionSummary.folders} folder{selectionSummary.folders === 1 ? '' : 's'}
              </span>
            ) : null}
            <button type="button" className="btn btn--link" onClick={clearSelection}>
              Clear
            </button>
          </div>
          <div className="explorer-dock__actions">
            <button
              type="button"
              className="btn btn--danger"
              disabled={removing}
              onClick={() => setConfirmOpen(true)}
            >
              Remove from server
            </button>
            {removing ? (
              <button type="button" className="btn btn--ghost" onClick={handleCancel}>
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {confirmOpen ? (
        <div className="cleanup-modal" role="dialog" aria-modal="true" aria-labelledby="cleanup-confirm-title">
          <div className="cleanup-modal__backdrop" onClick={() => setConfirmOpen(false)} />
          <div className="cleanup-modal__panel">
            <h3 id="cleanup-confirm-title">Remove {selectionSummary.total} item(s)?</h3>
            <p>
              This permanently removes the selected data objects and folders from this server.
              Links between objects are disconnected first. This cannot be undone.
            </p>
            <label className="cleanup-modal__confirm">
              <input
                type="checkbox"
                checked={understood}
                onChange={(event) => setUnderstood(event.target.checked)}
              />
              I understand this will permanently remove these items
            </label>
            <div className="cleanup-modal__actions">
              <button
                type="button"
                className="btn btn--danger"
                disabled={!understood || removing}
                onClick={handleRemove}
              >
                Yes, remove
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={removing}
                onClick={() => setConfirmOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {logs.length > 0 ? (
        <section className="panel">
          <h3 className="panel__title">Removal activity</h3>
          <div className="log-list">
            {logs
              .slice()
              .reverse()
              .map((entry, index) => (
                <article
                  key={`${entry.timestamp}-${entry.resource}-${index}`}
                  className={`log-item log-item--${entry.status}`}
                >
                  <div className="log-item__meta">
                    <span className={`log-item__badge log-item__badge--${entry.status}`}>
                      {LOG_STATUS_LABEL[entry.status]}
                    </span>
                    <span className="log-item__resource">{entry.resource}</span>
                  </div>
                  <p>{entry.message}</p>
                </article>
              ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
