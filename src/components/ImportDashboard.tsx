import { useMemo, useRef, useState } from 'react';

import { ExportExplorer } from '@/components/ExportExplorer';
import { ServerCleanup } from '@/components/ServerCleanup';
import { getImportPlan, runImport } from '@/services/importOrchestrator';
import type { PhaseId } from '@/types/exportModel';
import type { ImportLogEntry, ImportProgress } from '@/types/liferay';

type TabId = 'explorer' | 'import' | 'cleanup' | 'log';

const STATUS_LABEL: Record<ImportLogEntry['status'], string> = {
  pending: 'Pending',
  running: 'Running',
  success: 'Success',
  skipped: 'Skipped',
  error: 'Error',
};

const TABS: { id: TabId; label: string; description: string }[] = [
  { id: 'explorer', label: 'Check & add', description: 'See what’s missing and add it' },
  { id: 'cleanup', label: 'Remove', description: 'Delete folders and objects from server' },
  { id: 'import', label: 'Import everything', description: 'Run all steps in one go' },
  { id: 'log', label: 'Activity log', description: 'What happened during import' },
];

export function ImportDashboard() {
  const plan = useMemo(() => getImportPlan(), []);
  const [activeTab, setActiveTab] = useState<TabId>('explorer');
  const [selectedPhases, setSelectedPhases] = useState<Set<PhaseId>>(
    () => new Set(plan.phases.map((phase) => phase.id as PhaseId))
  );
  const [logs, setLogs] = useState<ImportLogEntry[]>([]);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const togglePhase = (phaseId: PhaseId) => {
    setSelectedPhases((current) => {
      const next = new Set(current);
      if (next.has(phaseId)) {
        next.delete(phaseId);
      } else {
        next.add(phaseId);
      }
      return next;
    });
  };

  const selectAllPhases = () => {
    setSelectedPhases(new Set(plan.phases.map((p) => p.id as PhaseId)));
  };

  const clearAllPhases = () => {
    setSelectedPhases(new Set());
  };

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    setLogs([]);
    setProgress(null);
    setActiveTab('log');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await runImport({
        phases: Array.from(selectedPhases),
        signal: controller.signal,
        onLog: (entry) => {
          setLogs((current) => [...current, entry]);
        },
        onProgress: setProgress,
      });

      if (result.aborted) {
        setError('Import cancelled.');
      } else if (result.totalErrors > 0) {
        setError(
          `Import completed with ${result.totalErrors} error(s). Check the activity log — other items were not stopped.`
        );
      } else if (result.completed) {
        setError(null);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setRunning(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const successCount = logs.filter((entry) => entry.status === 'success').length;
  const skippedCount = logs.filter((entry) => entry.status === 'skipped').length;
  const errorCount = logs.filter((entry) => entry.status === 'error').length;
  const summary = plan.summary;
  const progressPercent = progress
    ? Math.round((progress.current / Math.max(progress.total, 1)) * 100)
    : 0;

  return (
    <div className="importer">
      <header className="importer-top">
        <div className="importer-top__brand">
          <h1>Import site content</h1>
          <p>
            Bring data objects, dropdown lists, folders, and related settings from your export
            files into this Liferay site. Start with <strong>Check &amp; add</strong> to see what
            still needs to be added.
          </p>
        </div>
        <div className="importer-top__stats">
          <div className="importer-top__stat">
            <span className="importer-top__stat-value">{summary.totalFiles}</span>
            <span className="importer-top__stat-label">Export files</span>
          </div>
          <div className="importer-top__stat">
            <span className="importer-top__stat-value">{summary.objects}</span>
            <span className="importer-top__stat-label">Data objects</span>
          </div>
          <div className="importer-top__stat">
            <span className="importer-top__stat-value">{summary.picklists}</span>
            <span className="importer-top__stat-label">Dropdown lists</span>
          </div>
          <div className="importer-top__stat">
            <span className="importer-top__stat-value">{summary.fields}</span>
            <span className="importer-top__stat-label">Fields</span>
          </div>
        </div>
      </header>

      <nav className="importer-nav" aria-label="Sections">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`importer-nav__tab ${activeTab === tab.id ? 'is-active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="importer-nav__label">{tab.label}</span>
            <span className="importer-nav__desc">{tab.description}</span>
            {tab.id === 'log' && logs.length > 0 ? (
              <span className="importer-nav__badge">{logs.length}</span>
            ) : null}
          </button>
        ))}
      </nav>

      <main className="importer-main">
        {activeTab === 'explorer' ? <ExportExplorer /> : null}

        {activeTab === 'cleanup' ? (
          <ServerCleanup
            onLogs={(entries) => {
              setLogs((current) => [...current, ...entries]);
            }}
          />
        ) : null}

        {activeTab === 'import' ? (
          <div className="import-page">
            <section className="panel">
              <div className="panel__header">
                <div>
                  <h2 className="panel__title">Import steps</h2>
                  <p className="panel__subtitle">
                    Choose which steps to run. For most people, <strong>Check &amp; add</strong> is
                    easier — it shows exactly what is missing first.
                  </p>
                </div>
                <div className="panel__header-actions">
                  <button type="button" className="btn btn--ghost btn--sm" onClick={selectAllPhases} disabled={running}>
                    Select all
                  </button>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={clearAllPhases} disabled={running}>
                    Clear all
                  </button>
                </div>
              </div>

              <div className="phase-grid">
                {plan.phases.map((phase) => {
                  const phaseId = phase.id as PhaseId;
                  const checked = selectedPhases.has(phaseId);

                  return (
                    <label
                      key={phase.id}
                      className={`phase-card ${checked ? 'is-selected' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={running}
                        onChange={() => togglePhase(phaseId)}
                      />
                      <div className="phase-card__body">
                        <strong>{phase.label}</strong>
                        <span>{phase.description}</span>
                      </div>
                    </label>
                  );
                })}
              </div>
            </section>

            <div className="import-page__actions">
              <button
                type="button"
                className="btn btn--primary btn--lg"
                disabled={running || selectedPhases.size === 0}
                onClick={handleRun}
              >
                {running ? 'Import running…' : `Start import (${selectedPhases.size} steps)`}
              </button>
              {running ? (
                <button type="button" className="btn btn--ghost" onClick={handleCancel}>
                  Cancel
                </button>
              ) : null}
            </div>

            {progress ? (
              <div className="explorer-progress" role="status">
                <div className="explorer-progress__label">
                  {progress.label} — step {progress.current} of {progress.total}
                </div>
                <div className="explorer-progress__track">
                  <div className="explorer-progress__bar" style={{ width: `${progressPercent}%` }} />
                </div>
              </div>
            ) : null}

            {error ? <div className="alert alert--error">{error}</div> : null}

            <section className="panel panel--muted">
              <h3 className="panel__title">Before you start</h3>
              <ul className="tips-list">
                <li>Steps run in the right order automatically — lists and folders first, then data objects, then links and layouts.</li>
                <li>If something already exists on the server with the same name, the tool connects to it instead of creating a duplicate.</li>
                <li>Use <strong>Check &amp; add</strong> to review what is missing before importing.</li>
                <li>Some advanced action types cannot be imported automatically and need manual setup in Liferay.</li>
              </ul>
            </section>
          </div>
        ) : null}

        {activeTab === 'log' ? (
          <div className="log-page">
            {running && progress ? (
              <div className="explorer-progress" role="status">
                <div className="explorer-progress__label">
                  {progress.label} — step {progress.current} of {progress.total}
                </div>
                <div className="explorer-progress__track">
                  <div
                    className="explorer-progress__bar"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            ) : null}

            {error ? <div className="alert alert--error">{error}</div> : null}

            <div className="log-page__summary">
              <div className="log-summary-card log-summary-card--success">
                <span className="log-summary-card__value">{successCount}</span>
                <span className="log-summary-card__label">Success</span>
              </div>
              <div className="log-summary-card log-summary-card--skipped">
                <span className="log-summary-card__value">{skippedCount}</span>
                <span className="log-summary-card__label">Skipped</span>
              </div>
              <div className="log-summary-card log-summary-card--error">
                <span className="log-summary-card__value">{errorCount}</span>
                <span className="log-summary-card__label">Errors</span>
              </div>
            </div>

            <section className="panel">
              <h2 className="panel__title">Activity log</h2>
              <div className="log-list">
                {logs.length === 0 ? (
                  <div className="explorer-empty explorer-empty--compact">
                    <p>No activity yet. Use Check &amp; add or Import everything to get started.</p>
                  </div>
                ) : (
                  logs
                    .slice()
                    .reverse()
                    .map((entry, index) => (
                      <article
                        key={`${entry.timestamp}-${entry.resource}-${index}`}
                        className={`log-item log-item--${entry.status}`}
                      >
                        <div className="log-item__meta">
                          <span className={`log-item__badge log-item__badge--${entry.status}`}>
                            {STATUS_LABEL[entry.status]}
                          </span>
                          <span>{entry.phase}</span>
                          <span className="log-item__resource">{entry.resource}</span>
                        </div>
                        <p>{entry.message}</p>
                      </article>
                    ))
                )}
              </div>
            </section>
          </div>
        ) : null}
      </main>
    </div>
  );
}
