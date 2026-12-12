import { isInsideFolder, normalizeVaultPath } from '../records/paths';

export const DEFAULT_QUESTION_BANK_FOLDER = 'AI Tutor/문제은행';

/** A visible, vault-relative folder on all supported desktop platforms. */
export function normalizeQuestionBankFolder(input: unknown): string | null {
  if (typeof input !== 'string' || /(^|[\\/])\s*\./.test(input)) return null;
  const path = normalizeVaultPath(input);
  // eslint-disable-next-line no-control-regex -- reject control characters in file names
  if (!path || /[:*?"<>|\x00-\x1f]/.test(path)) return null;
  return path.split('/').some((part) => part.trim() !== part || part.endsWith('.')) ? null : path;
}

export function isQuestionBankPath(path: string, folder = DEFAULT_QUESTION_BANK_FOLDER): boolean {
  const root = normalizeQuestionBankFolder(folder) ?? DEFAULT_QUESTION_BANK_FOLDER;
  const target = normalizeVaultPath(path)?.normalize().toLowerCase();
  const normalized = root.normalize().toLowerCase();
  return !!target && (target === normalized || isInsideFolder(target, normalized));
}
