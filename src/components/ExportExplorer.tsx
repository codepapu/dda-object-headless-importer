import { useCallback, useMemo, useRef, useState } from 'react';

import { buildExportCatalogModel } from '@/data/dynamicExportCatalog';
import { countByStatus, getMismatchNodes, scanEnvironment } from '@/services/environmentScanner';
import { deleteObjectsFromExport } from '@/services/objectCleanupExecutor';
import {
  getMissingNodeIds,
  getUpdatableNodeIds,
  runSelectiveImport,
  type SelectiveImportMode,
} from '@/services/selectiveImportExecutor';
import type {
  ExportCatalogModel,
  ExportItemNode,
  StatusFilter,
} from '@/types/exportModel';
import type { ImportLogEntry } from '@/types/liferay';
import {
  filterLabel,
  friendlyIssue,
  GROUP_LABEL,
  KIND_LABEL,
  STATUS_HELP,
  STATUS_LABEL,
} from '@/lib/userLabels';

const LOG_STATUS_LABEL: Record<ImportLogEntry['status'], string> = {
  pending: 'Pending',
  running: 'Running',
  success: 'Success',
  skipped: 'Skipped',
  error: 'Error',
};

function groupChildrenByGroup(children: ExportItemNode[]): Map<string, ExportItemNode[]> {
  const groups = new Map<string, ExportItemNode[]>();
  for (const child of children) {
    const list = groups.get(child.group) ?? [];
    list.push(child);
    groups.set(child.group, list);
  }
  return groups;
}

function matchesFilter(node: ExportItemNode, filter: StatusFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  return node.syncStatus === filter;
}

function matchesSearch(node: ExportItemNode, query: string): boolean {
  if (!query.trim()) {
    return true;
  }
  const q = query.trim().toLowerCase();
  return (
    node.label.toLowerCase().includes(q) ||
    (node.erc?.toLowerCase().includes(q) ?? false) ||
    (node.resolvedErc?.toLowerCase().includes(q) ?? false) ||
    (node.issue?.toLowerCase().includes(q) ?? false)
  );
}

function nodeOrDescendantMatches(
  node: ExportItemNode,
  filter: StatusFilter,
  search: string
): boolean {
  if (matchesFilter(node, filter) && matchesSearch(node, search)) {
    return true;
  }
  return node.children.some((child) => nodeOrDescendantMatches(child, filter, search));
}

interface TreeNodeProps {
  node: ExportItemNode;
  depth: number;
  expanded: Set<string>;
  selected: Set<string>;
  statusFilter: StatusFilter;
  searchQuery: string;
  showTechnical: boolean;
  onToggleExpand: (id: string) => void;
  onToggleSelect: (id: string, checked: boolean) => void;
}

function TreeNode({
  node,
  depth,
  expanded,
  selected,
  statusFilter,
  searchQuery,
  showTechnical,
  onToggleExpand,
  onToggleSelect,
}: TreeNodeProps) {
  if (!nodeOrDescendantMatches(node, statusFilter, searchQuery)) {
    return null;
  }

  const hasChildren = node.children.length > 0;
  const isExpanded = expanded.has(node.id);
  const childGroups = hasChildren ? groupChildrenByGroup(node.children) : null;
  const plainHelp = friendlyIssue(node);
  const showIds =
    showTechnical && node.erc && (node.syncStatus === 'mismatch' || isExpanded);

  return (
    <div className="explorer-item" data-depth={depth}>
      <div className={`explorer-item__row explorer-item__row--${node.syncStatus}`}>
        <div className="explorer-item__leading">
          {hasChildren ? (
            <button
              type="button"
              className="explorer-item__toggle"
              aria-expanded={isExpanded}
              aria-label={isExpanded ? 'Collapse' : 'Expand'}
              onClick={() => onToggleExpand(node.id)}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
                <path
                  d={isExpanded ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          ) : (
            <span className="explorer-item__toggle explorer-item__toggle--spacer" />
          )}

          <input
            type="checkbox"
            className="explorer-item__check"
            checked={selected.has(node.id)}
            disabled={node.syncStatus === 'unsupported' || node.syncStatus === 'scanning'}
            aria-label={`Select ${node.label}`}
            onChange={(event) => onToggleSelect(node.id, event.target.checked)}
          />
        </div>

        <div className="explorer-item__body">
          <div className="explorer-item__title-row">
            <span className="explorer-item__kind">{KIND_LABEL[node.kind]}</span>
            <span className="explorer-item__name">{node.label}</span>
            <span
              className={`explorer-item__status explorer-item__status--${node.syncStatus}`}
              title={STATUS_HELP[node.syncStatus]}
            >
              {STATUS_LABEL[node.syncStatus]}
            </span>
          </div>

          {plainHelp ? <p className="explorer-item__help">{plainHelp}</p> : null}

          {showIds ? (
            <div className="explorer-item__meta explorer-item__meta--technical">
              {node.erc ? (
                <span>
                  <span className="explorer-item__meta-label">Export ID</span>
                  <code>{node.erc}</code>
                </span>
              ) : null}
              {node.resolvedErc && node.resolvedErc !== node.erc ? (
                <span>
                  <span className="explorer-item__meta-label">Server ID</span>
                  <code>{node.resolvedErc}</code>
                </span>
              ) : null}
            </div>
          ) : null}

          {node.unsupportedReason ? (
            <p className="explorer-item__detail explorer-item__detail--muted">
              {node.unsupportedReason}
            </p>
          ) : null}
        </div>
      </div>

      {isExpanded && childGroups
        ? Array.from(childGroups.entries()).map(([groupName, items]) => (
            <div key={`${node.id}-${groupName}`} className="explorer-item__group">
              <div className="explorer-item__group-label">
                {GROUP_LABEL[groupName] ?? groupName}
              </div>
              {items.map((child) => (
                <TreeNode
                  key={child.id}
                  node={child}
                  depth={depth + 1}
                  expanded={expanded}
                  selected={selected}
                  statusFilter={statusFilter}
                  searchQuery={searchQuery}
                  showTechnical={showTechnical}
                  onToggleExpand={onToggleExpand}
                  onToggleSelect={onToggleSelect}
                />
              ))}
            </div>
          ))
        : null}
    </div>
  );
}

interface StatCardProps {
  label: string;
  value: number;
  tone: string;
  active: boolean;
  onClick: () => void;
}

function StatCard({ label, value, tone, active, onClick }: StatCardProps) {
  return (
    <button
      type="button"
      className={`explorer-kpi explorer-kpi--${tone} ${active ? 'is-active' : ''}`}
      onClick={onClick}
    >
      <span className="explorer-kpi__value">{value}</span>
      <span className="explorer-kpi__label">{label}</span>
    </button>
  );
}

export function ExportExplorer() {
  const initialModel = useMemo(() => buildExportCatalogModel(), []);
  const [model, setModel] = useState<ExportCatalogModel>(initialModel);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ current: number; total: number; label: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number; label: string } | null>(null);
  const [logs, setLogs] = useState<ImportLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showConflicts, setShowConflicts] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [removeUnderstood, setRemoveUnderstood] = useState(false);
  const [removing, setRemoving] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const stats = useMemo(() => countByStatus(model), [model]);
  const hasScanned = stats.unknown < model.allNodes.length;
  const mismatchNodes = useMemo(() => getMismatchNodes(model), [model]);
  const importantMismatches = useMemo(
    () => mismatchNodes.filter((n) => n.kind !== 'picklist-entry'),
    [mismatchNodes]
  );

  const selectionBreakdown = useMemo(() => {
    let missing = 0;
    let mismatch = 0;
    let other = 0;
    for (const id of selected) {
      const node = model.allNodes.find((n) => n.id === id);
      if (!node) continue;
      if (node.syncStatus === 'missing') missing += 1;
      else if (node.syncStatus === 'mismatch') mismatch += 1;
      else other += 1;
    }
    return { missing, mismatch, other };
  }, [selected, model.allNodes]);

  const onlyMismatchesSelected =
    selected.size > 0 &&
    selectionBreakdown.missing === 0 &&
    selectionBreakdown.other === 0 &&
    selectionBreakdown.mismatch > 0;

  const removableSelection = useMemo(() => {
    const objectErcs: string[] = [];
    const folderErcs: string[] = [];
    for (const id of selected) {
      const node = model.allNodes.find((n) => n.id === id);
      if (!node || node.syncStatus === 'missing' || node.syncStatus === 'unsupported') {
        continue;
      }
      const serverErc = node.resolvedErc ?? node.erc;
      if (!serverErc) {
        continue;
      }
      if (node.kind === 'object-definition') {
        objectErcs.push(serverErc);
      } else if (node.kind === 'object-folder') {
        folderErcs.push(serverErc);
      }
    }
    return {
      objectErcs,
      folderErcs,
      count: objectErcs.length + folderErcs.length,
    };
  }, [selected, model.allNodes]);
  const progressPercent = scanProgress
    ? Math.round((scanProgress.current / scanProgress.total) * 100)
    : importProgress
      ? Math.round((importProgress.current / importProgress.total) * 100)
      : 0;

  const handleScan = async () => {
    setScanning(true);
    setError(null);
    setScanProgress({ current: 0, total: 1, label: 'Starting…' });

    try {
      const scanned = await scanEnvironment((progress) => {
        setScanProgress(progress);
      });
      setModel(scanned);
      setSelected(new Set());
      setExpanded(
        new Set([
          ...scanned.batches.map((b) => b.id),
          'derived-folders-section',
          ...scanned.objects
            .filter((o) => o.syncStatus === 'missing' || o.syncStatus === 'mismatch' || o.syncStatus === 'partial')
            .map((o) => o.id),
        ])
      );
      if (importantMismatches.length > 0) {
        setShowConflicts(false);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
  };

  const toggleExpand = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const expandAll = () => {
    setExpanded(
      new Set([
        ...model.batches.map((b) => b.id),
        'derived-folders-section',
        ...model.allNodes.filter((n) => n.children.length > 0).map((n) => n.id),
      ])
    );
  };

  const collapseAll = () => {
    setExpanded(new Set());
  };

  const toggleSelect = useCallback((id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }, []);

  const clearSelection = () => setSelected(new Set());

  const selectMissing = () => {
    setSelected(new Set(getMissingNodeIds(model)));
    setStatusFilter('missing');
  };

  const selectUpdatable = () => {
    setSelected(new Set(getUpdatableNodeIds(model)));
    setStatusFilter('partial');
  };

  const setFilter = (filter: StatusFilter) => {
    setStatusFilter(filter);
  };

  const runImportWithIds = async (ids: string[], mode: SelectiveImportMode) => {
    if (ids.length === 0) {
      return;
    }

    setImporting(true);
    setError(null);
    setLogs([]);
    setImportProgress(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await runSelectiveImport({
        model,
        selectedIds: ids,
        mode,
        signal: controller.signal,
        onLog: (entry) => setLogs((current) => [...current, entry]),
        onProgress: (current, total, label) => {
          setImportProgress({ current, total, label });
        },
      });

      if (result.aborted) {
        setError('Import cancelled.');
      } else if (result.totalErrors > 0) {
        setError(`Finished with ${result.totalErrors} problem(s). See the activity log below.`);
      }

      const rescanned = await scanEnvironment();
      setModel(rescanned);
      setSelected(new Set());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setImporting(false);
      setImportProgress(null);
      abortRef.current = null;
    }
  };

  const runImport = async (mode: SelectiveImportMode) => {
    if (selected.size === 0) {
      setError('Tick one or more items in the list below, or use “Add all missing items”.');
      return;
    }
    await runImportWithIds(Array.from(selected), mode);
  };

  const addAllMissing = async () => {
    const ids = getMissingNodeIds(model);
    if (ids.length === 0) {
      setError('Everything in the export is already on the server — nothing to add.');
      return;
    }
    await runImportWithIds(ids, 'create');
  };

  const handleRemoveSelected = async () => {
    if (removableSelection.count === 0) {
      return;
    }

    setRemoving(true);
    setError(null);
    setRemoveConfirmOpen(false);
    setRemoveUnderstood(false);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await deleteObjectsFromExport(removableSelection.objectErcs, {
        folderErcs: removableSelection.folderErcs,
        signal: controller.signal,
        onLog: (entry) => {
          setLogs((current) => [...current, { ...entry, timestamp: Date.now() }]);
        },
        onProgress: setImportProgress,
      });

      if (result.aborted) {
        setError('Removal cancelled.');
      } else if (result.errors > 0) {
        setError(`Removal finished with ${result.errors} error(s).`);
      }

      setSelected(new Set());
      await handleScan();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        setError('Removal cancelled.');
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      setRemoving(false);
      setImportProgress(null);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  return (
    <div className="explorer">
      <section className="explorer-hero">
        <div className="explorer-hero__text">
          <h2>Check what&apos;s on the server</h2>
          <p>
            Compare your export files with this Liferay site. You&apos;ll see what&apos;s
            already here, what needs to be added, and what will connect to existing items
            automatically — no duplicates.
          </p>
        </div>
        <button
          type="button"
          className="btn btn--primary btn--lg"
          disabled={scanning || importing || removing}
          onClick={handleScan}
        >
          {scanning ? 'Checking server…' : hasScanned ? 'Check again' : 'Check server'}
        </button>
      </section>

      <ol className="explorer-steps" aria-label="Workflow">
        <li className={hasScanned ? 'is-done' : scanning ? 'is-active' : ''}>
          <span className="explorer-steps__num">1</span>
          <span>Check server</span>
        </li>
        <li className={hasScanned && selected.size === 0 ? 'is-active' : hasScanned ? 'is-done' : ''}>
          <span className="explorer-steps__num">2</span>
          <span>Review results</span>
        </li>
        <li className={selected.size > 0 ? 'is-active' : ''}>
          <span className="explorer-steps__num">3</span>
          <span>Add or update</span>
        </li>
      </ol>

      <p className="explorer-order-hint">
        Items are added in the right order automatically (lists and folders first, then data
        objects, then links and layouts).
      </p>

      {(scanning || importing || removing) && (
        <div className="explorer-progress" role="status">
          <div className="explorer-progress__label">
            {scanning
              ? `Checking: ${scanProgress?.label ?? '…'} (${scanProgress?.current ?? 0}/${scanProgress?.total ?? 0})`
              : removing
                ? `Removing: ${importProgress?.label ?? '…'} (${importProgress?.current ?? 0}/${importProgress?.total ?? 0})`
                : `Adding items: ${importProgress?.label ?? '…'} (${importProgress?.current ?? 0}/${importProgress?.total ?? 0})`}
          </div>
          <div className="explorer-progress__track">
            <div className="explorer-progress__bar" style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      )}

      {error ? (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      ) : null}

      {!hasScanned && !scanning ? (
        <div className="explorer-empty">
          <div className="explorer-empty__icon" aria-hidden>
            <svg viewBox="0 0 48 48" width="48" height="48">
              <circle cx="24" cy="24" r="20" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M24 14v12l8 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </div>
          <h3>Ready to check</h3>
          <p>
            {model.summary.totalFiles} export files are loaded. Click{' '}
            <strong>Check server</strong> to see what is already on this site and what still
            needs to be added.
          </p>
        </div>
      ) : (
        <>
          {hasScanned ? (
            <section className="explorer-summary">
              <div className="explorer-summary__text">
                <strong>Check complete.</strong>
                {stats.missing > 0 ? (
                  <span>
                    {' '}
                    <strong>{stats.missing}</strong> item{stats.missing === 1 ? '' : 's'} can be
                    added to the server.
                  </span>
                ) : (
                  <span> Everything from the export is already on the server.</span>
                )}
                {stats.present > 0 ? (
                  <span>
                    {' '}
                    <strong>{stats.present}</strong> already on server.
                  </span>
                ) : null}
                {importantMismatches.length > 0 ? (
                  <span>
                    {' '}
                    <strong>{importantMismatches.length}</strong> will link to existing items by
                    name.
                  </span>
                ) : null}
              </div>
              {stats.missing > 0 ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={importing || scanning}
                  onClick={addAllMissing}
                >
                  Add all missing items ({stats.missing})
                </button>
              ) : null}
            </section>
          ) : null}

          <div className="explorer-kpi-grid">
            <StatCard
              label="Already on server"
              value={stats.present}
              tone="present"
              active={statusFilter === 'present'}
              onClick={() => setFilter(statusFilter === 'present' ? 'all' : 'present')}
            />
            <StatCard
              label="Needs to be added"
              value={stats.missing}
              tone="missing"
              active={statusFilter === 'missing'}
              onClick={() => setFilter(statusFilter === 'missing' ? 'all' : 'missing')}
            />
            <StatCard
              label="Partly complete"
              value={stats.partial}
              tone="partial"
              active={statusFilter === 'partial'}
              onClick={() => setFilter(statusFilter === 'partial' ? 'all' : 'partial')}
            />
            <StatCard
              label="Will link by name"
              value={importantMismatches.length}
              tone="mismatch"
              active={statusFilter === 'mismatch'}
              onClick={() => setFilter(statusFilter === 'mismatch' ? 'all' : 'mismatch')}
            />
            <StatCard
              label="Manual setup"
              value={stats.unsupported}
              tone="muted"
              active={statusFilter === 'unsupported'}
              onClick={() => setFilter(statusFilter === 'unsupported' ? 'all' : 'unsupported')}
            />
          </div>

          {importantMismatches.length > 0 ? (
            <section className="explorer-alert explorer-alert--info">
              <button
                type="button"
                className="explorer-alert__header"
                onClick={() => setShowConflicts((v) => !v)}
                aria-expanded={showConflicts}
              >
                <span className="explorer-alert__title">
                  {importantMismatches.length} item
                  {importantMismatches.length === 1 ? '' : 's'} already exist under the same name
                </span>
                <span className="explorer-alert__toggle">{showConflicts ? 'Hide' : 'Details'}</span>
              </button>
              {showConflicts ? (
                <div className="explorer-alert__body">
                  <p>
                    These are already on the server with the same name. When you import, the tool
                    will <strong>connect to the existing copy</strong> — it will not create
                    duplicates. Usually no action is needed.
                  </p>
                  <ul className="explorer-alert__simple-list">
                    {importantMismatches.slice(0, 6).map((item) => (
                      <li key={item.id}>
                        <strong>{item.label}</strong>
                        <span>{KIND_LABEL[item.kind]}</span>
                      </li>
                    ))}
                  </ul>
                  {importantMismatches.length > 6 ? (
                    <p className="explorer-alert__more">
                      +{importantMismatches.length - 6} more — filter by “Will link by name” in
                      the list below
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}

      <section className="explorer-catalog">
        <div className="explorer-catalog__toolbar">
          <div className="explorer-catalog__search-wrap">
            <svg className="explorer-catalog__search-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              className="explorer-catalog__search"
              placeholder="Search by name…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>

          <div className="explorer-catalog__actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={selectMissing} disabled={!hasScanned}>
              Select items to add
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={selectUpdatable} disabled={!hasScanned}>
              Select partial items
            </button>
            <label className="explorer-catalog__tech-toggle">
              <input
                type="checkbox"
                checked={showTechnical}
                onChange={(event) => setShowTechnical(event.target.checked)}
              />
              Show technical IDs
            </label>
            <button type="button" className="btn btn--ghost btn--sm" onClick={expandAll}>
              Expand all
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={collapseAll}>
              Collapse all
            </button>
            {statusFilter !== 'all' ? (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setFilter('all')}>
                {filterLabel('all')}
              </button>
            ) : null}
          </div>
        </div>

        <div className="explorer-catalog__list">
          {model.batches.map((batch) => {
            const batchExpanded = expanded.has(batch.id);
            const visibleItems = batch.items.filter((item) =>
              nodeOrDescendantMatches(item, statusFilter, searchQuery)
            );

            if (visibleItems.length === 0) {
              return null;
            }

            return (
              <div key={batch.id} className="explorer-batch">
                <button
                  type="button"
                  className="explorer-batch__header"
                  onClick={() => toggleExpand(batch.id)}
                >
                  <svg
                    className={`explorer-batch__chevron ${batchExpanded ? 'is-open' : ''}`}
                    viewBox="0 0 16 16"
                    width="16"
                    height="16"
                    aria-hidden
                  >
                    <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                  <span className="explorer-batch__title">{batch.label}</span>
                  <span className="explorer-batch__count">{visibleItems.length} items</span>
                </button>

                {batchExpanded
                  ? visibleItems.map((item) => (
                      <TreeNode
                        key={item.id}
                        node={item}
                        depth={0}
                        expanded={expanded}
                        selected={selected}
                        statusFilter={statusFilter}
                        searchQuery={searchQuery}
                        showTechnical={showTechnical}
                        onToggleExpand={toggleExpand}
                        onToggleSelect={toggleSelect}
                      />
                    ))
                  : null}
              </div>
            );
          })}

          {model.folders.length > 0 ? (
            <div className="explorer-batch">
              <button
                type="button"
                className="explorer-batch__header"
                onClick={() => toggleExpand('derived-folders-section')}
              >
                <svg
                  className={`explorer-batch__chevron ${expanded.has('derived-folders-section') ? 'is-open' : ''}`}
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                  aria-hidden
                >
                  <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                <span className="explorer-batch__title">Object folders</span>
                <span className="explorer-batch__count">{model.folders.length}</span>
              </button>

              {expanded.has('derived-folders-section')
                ? model.folders
                    .filter((folder) => nodeOrDescendantMatches(folder, statusFilter, searchQuery))
                    .map((folder) => (
                      <TreeNode
                        key={folder.id}
                        node={folder}
                        depth={0}
                        expanded={expanded}
                        selected={selected}
                        statusFilter={statusFilter}
                        searchQuery={searchQuery}
                        showTechnical={showTechnical}
                        onToggleExpand={toggleExpand}
                        onToggleSelect={toggleSelect}
                      />
                    ))
                : null}
            </div>
          ) : null}

          {hasScanned &&
          model.batches.every((b) =>
            b.items.every((item) => !nodeOrDescendantMatches(item, statusFilter, searchQuery))
          ) &&
          !model.folders.some((f) => nodeOrDescendantMatches(f, statusFilter, searchQuery)) ? (
            <p className="explorer-catalog__empty">No items match your filter or search.</p>
          ) : null}
        </div>
      </section>

      {selected.size > 0 ? (
        <div className="explorer-dock" role="region" aria-label="Selection actions">
          <div className="explorer-dock__info">
            <strong>{selected.size}</strong>
            <span>selected</span>
            {selectionBreakdown.missing > 0 ? (
              <span className="explorer-dock__hint">
                {selectionBreakdown.missing} to add
              </span>
            ) : null}
            <button type="button" className="btn btn--link" onClick={clearSelection}>
              Clear
            </button>
          </div>
          <div className="explorer-dock__actions">
            {onlyMismatchesSelected ? (
              <span className="explorer-dock__hint">
                These already exist on the server — no action needed
              </span>
            ) : (
              <>
                {selectionBreakdown.missing > 0 ? (
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={importing || removing}
                    onClick={() => runImport('create')}
                  >
                    Add to server
                  </button>
                ) : null}
                {selectionBreakdown.other > 0 ? (
                  <button
                    type="button"
                    className="btn btn--secondary"
                    disabled={importing || removing}
                    onClick={() => runImport('update')}
                  >
                    Update existing
                  </button>
                ) : null}
                {selectionBreakdown.missing > 0 && selectionBreakdown.other > 0 ? (
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={importing || removing}
                    onClick={() => runImport('all')}
                  >
                    Add &amp; update
                  </button>
                ) : null}
                {removableSelection.count > 0 ? (
                  <button
                    type="button"
                    className="btn btn--danger"
                    disabled={importing || removing}
                    onClick={() => setRemoveConfirmOpen(true)}
                  >
                    Remove from server
                  </button>
                ) : null}
              </>
            )}
            {importing || removing ? (
              <button type="button" className="btn btn--ghost" onClick={handleCancel}>
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {removeConfirmOpen ? (
        <div className="cleanup-modal" role="dialog" aria-modal="true">
          <div className="cleanup-modal__backdrop" onClick={() => setRemoveConfirmOpen(false)} />
          <div className="cleanup-modal__panel">
            <h3>Remove {removableSelection.count} item(s) from server?</h3>
            <p>
              Links between objects will be disconnected first, then the selected items are
              permanently removed. This cannot be undone.
            </p>
            <label className="cleanup-modal__confirm">
              <input
                type="checkbox"
                checked={removeUnderstood}
                onChange={(event) => setRemoveUnderstood(event.target.checked)}
              />
              I understand this will permanently remove these items
            </label>
            <div className="cleanup-modal__actions">
              <button
                type="button"
                className="btn btn--danger"
                disabled={!removeUnderstood || removing}
                onClick={handleRemoveSelected}
              >
                Yes, remove
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setRemoveConfirmOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {logs.length > 0 ? (
        <section className="panel">
          <h3 className="panel__title">Import activity</h3>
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
                    <span>{entry.phase}</span>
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
