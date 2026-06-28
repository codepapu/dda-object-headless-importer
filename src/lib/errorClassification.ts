import { LiferayApiError } from '@/lib/liferayApi';

export function getErrorMessage(error: unknown): string {
  if (error instanceof LiferayApiError) {
    return error.body || error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function isAlreadyExistsError(error: unknown): boolean {
  if (!(error instanceof LiferayApiError)) {
    const message = getErrorMessage(error).toLowerCase();
    return (
      message.includes('duplicate') ||
      message.includes('already exists') ||
      message.includes('already been used')
    );
  }

  const haystack = `${error.body} ${error.message}`.toLowerCase();

  return (
    error.status === 409 ||
    (error.status === 400 &&
      (haystack.includes('duplicate') ||
        haystack.includes('already exists') ||
        haystack.includes('already been used') ||
        haystack.includes('must be unique'))) ||
    haystack.includes('duplicate') ||
    haystack.includes('already exists') ||
    haystack.includes('already been used') ||
    haystack.includes('duplicateentryexception') ||
    haystack.includes('duplicatelisttypeentry') ||
    haystack.includes('objectdefinitionname') ||
    haystack.includes('must be unique')
  );
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof LiferayApiError && error.status === 404;
}

/** Errors that should not abort the full import — log and continue. */
export function isRecoverableImportError(error: unknown): boolean {
  if (isAlreadyExistsError(error) || isNotFoundError(error)) {
    return true;
  }

  if (!(error instanceof LiferayApiError)) {
    return false;
  }

  const haystack = `${error.body} ${error.message}`.toLowerCase();

  return (
    error.status === 403 ||
    error.status === 401 ||
    haystack.includes('not found') ||
    haystack.includes('no such') ||
    haystack.includes('cannot be created') ||
    haystack.includes('validation') ||
    haystack.includes('constraint') ||
    haystack.includes('published') ||
    haystack.includes('approved')
  );
}
