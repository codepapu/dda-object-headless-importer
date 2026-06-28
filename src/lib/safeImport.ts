import { getErrorMessage, isRecoverableImportError } from '@/lib/errorClassification';
import type { ImportLogEntry, ImportStatus } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

export interface SafeRunResult {
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

export async function runSafely(
  phase: string,
  resource: string,
  log: LogFn,
  action: () => Promise<void>,
  options: {
    skipMessage?: string;
    rethrow?: boolean;
  } = {}
): Promise<SafeRunResult> {
  try {
    await action();
    return { ok: true };
  } catch (error) {
    const message = getErrorMessage(error);
    const status: ImportStatus = isRecoverableImportError(error) ? 'skipped' : 'error';

    log({
      phase,
      resource,
      status,
      message:
        status === 'skipped'
          ? options.skipMessage ?? `Skipped (${message})`
          : message,
    });

    if (status === 'error' && options.rethrow) {
      throw error;
    }

    return { ok: false, skipped: status === 'skipped', error: message };
  }
}
