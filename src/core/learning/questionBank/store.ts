import { promises as fs } from 'fs';
import type { App, MarkdownView, TFile } from 'obsidian';
import { join } from 'path';

import { ObsidianRecordFs, physicalBasePath } from '../../storage/LearningRecordFs';
import type { BankInventory, BankItem, BankQuestion, QuestionBank } from '../questionBank';
import { sanitizeFileName, utf8Bytes } from '../records/paths';
import { MAX_RECORD_FILE_BYTES } from '../records/types';
import { DEFAULT_QUESTION_BANK_FOLDER, normalizeQuestionBankFolder } from './folder';
import { sameMeta } from './grade';
import { bankMarkdown, parseBankNote, withFavorite } from './markdown';

class BankError extends Error {}

const CONFLICT = '문제 노트가 바뀌었거나 같은 문제가 여러 개 있습니다. 파일을 확인한 뒤 다시 시도하세요.';

function destination(folder: string, sources: string[]): string {
  const parents = new Set(sources.map((p) => p.split('/').slice(0, -1).join('/')));
  const name = parents.size === 1 ? [...parents][0].split('/').pop() : '';
  return name && normalizeQuestionBankFolder(name) ? folder + '/' + name : folder;
}

function isSource(path: string, sources: string[]): boolean {
  return sources.some((source) => source.normalize().toLowerCase() === path.normalize().toLowerCase());
}

/** Neither a linked directory nor a linked file can safely be treated as a bank-owned note. */
async function checkLocation(base: string, path: string): Promise<void> {
  if (normalizeQuestionBankFolder(path) !== path) throw new BankError('문제은행 경로를 확인하세요.');
  let current = base;
  for (const part of path.split('/')) {
    current = join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))) {
        throw new BankError('연결된 파일이나 폴더는 문제은행으로 사용할 수 없습니다.');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

interface Entry {
  item: BankItem;
  text: string;
}

/** Avoid reading a large unrelated note in full. A bank header still reserves its id. */
async function readPrefix(path: string): Promise<string> {
  const handle = await fs.open(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_RECORD_FILE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

export class BankStore implements QuestionBank {
  private readonly files: ObsidianRecordFs;
  private queue = Promise.resolve();

  constructor(private readonly app: App) {
    this.files = new ObsidianRecordFs(app);
  }

  private run<T>(folder: string, action: (root: string, base: string) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const root = normalizeQuestionBankFolder(folder === undefined ? DEFAULT_QUESTION_BANK_FOLDER : folder);
      const base = physicalBasePath(this.app);
      if (!root || !base) throw new BankError('보관함에서 보이는 문제은행 폴더를 지정하세요.');
      return action(root, base);
    }).catch((error) => {
      if (error instanceof BankError) throw error;
      throw new BankError('문제은행에 접근할 수 없습니다. 폴더와 파일을 확인하세요.');
    });
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** A scan retains the original bytes only for the note about to change. */
  private async scan(root: string, base: string, target?: string) {
    const entries = new Map<string, Entry>();
    const conflicts = new Set<string>();
    const invalid = new Set<string>();
    const folders = [root];
    while (folders.length) {
      const folder = folders.pop()!;
      await checkLocation(base, folder);
      if (!(await this.files.exists(folder))) continue;
      const listing = await this.files.list(folder);
      const child = (path: string) => path.startsWith(folder + '/') && !path.slice(folder.length + 1).includes('/')
        && !path.slice(folder.length + 1).startsWith('.');
      folders.push(...listing.folders.filter(child));
      for (const path of listing.files.filter((p) => child(p) && /\.md$/i.test(p))) {
        let note;
        let text: string;
        try {
          await checkLocation(base, path);
          const stat = await this.files.stat(path);
          const oversized = stat && stat.size > MAX_RECORD_FILE_BYTES;
          text = oversized ? await readPrefix(join(base, path)) : await this.files.read(path);
          note = parseBankNote(path, text);
          if (note && (oversized || utf8Bytes(text) > MAX_RECORD_FILE_BYTES)) note = { ids: note.ids };
        } catch {
          invalid.add(path);
          if (target) throw new BankError(CONFLICT);
          continue;
        }
        if (!note) continue;
        if (!note.item) invalid.add(path);
        for (const id of note.ids) {
          const previous = entries.get(id);
          if (previous || conflicts.has(id) || !note.item) {
            if (previous) invalid.add(previous.item.path);
            invalid.add(path);
            entries.delete(id);
            conflicts.add(id);
          } else {
            entries.set(id, { item: note.item, text: target === id ? text : '' });
          }
        }
      }
    }
    if (target && conflicts.has(target)) throw new BankError(CONFLICT);
    return { entries, invalidPaths: [...invalid].sort() };
  }

  list(folder: string): Promise<BankInventory> {
    return this.run(folder, async (root, base) => {
      const { entries, invalidPaths } = await this.scan(root, base);
      const items = [...entries.values()].map(({ item }) => item).sort((a, b) => a.path.localeCompare(b.path));
      return { items, invalidPaths };
    });
  }

  save(folder: string, question: BankQuestion): Promise<BankItem> {
    return this.run(folder, async (root, base) => {
      const existing = (await this.scan(root, base, question.questionId)).entries.get(question.questionId);
      if (existing) {
        if (isSource(existing.item.path, question.sourcePaths)) throw new BankError(CONFLICT);
        return this.update(base, existing, true);
      }

      const parent = destination(root, question.sourcePaths);
      await checkLocation(base, parent);
      const file = sanitizeFileName(question.title, '문제');
      let path = parent + '/' + file;
      for (let n = 2; isSource(path, question.sourcePaths) || await this.files.exists(path); n++) {
        path = parent + '/' + file.slice(0, -3) + ' (' + n + ').md';
      }
      const text = bankMarkdown(question);
      const item = parseBankNote(path, text)?.item;
      if (!item || utf8Bytes(text) > MAX_RECORD_FILE_BYTES || item.questionId !== question.questionId
        || !sameMeta(item.meta, question.meta) || item.question !== question.question || item.title !== question.title
        || item.answer !== question.answer || item.feedback !== question.feedback
        || item.sourcePaths.length !== question.sourcePaths.length
        || item.sourcePaths.some((p, i) => p !== question.sourcePaths[i])) {
        throw new BankError('문제와 답안을 안전하게 저장할 수 없습니다. 원문 형식을 확인하세요.');
      }
      await this.files.createOnly(path, text);
      if (await this.files.read(path) !== text) throw new BankError(CONFLICT);
      return item;
    });
  }

  setFavorite(folder: string, questionId: string, favorite: boolean): Promise<BankItem> {
    return this.run(folder, async (root, base) => {
      const entry = (await this.scan(root, base, questionId)).entries.get(questionId);
      if (!entry) throw new BankError('저장한 문제를 찾을 수 없습니다. 문제은행을 다시 열어 주세요.');
      return this.update(base, entry, favorite);
    });
  }

  private async update(base: string, { item, text }: Entry, favorite: boolean): Promise<BankItem> {
    if (item.favorite === favorite) return item;
    const { path } = item;
    if (isSource(path, item.sourcePaths)) throw new BankError(CONFLICT);
    const { vault, workspace } = this.app;
    await checkLocation(base, path);
    const file = vault.getAbstractFileByPath?.(path) as TFile | null;
    const next = withFavorite(text, favorite);
    const change = (current: string) => {
      if (current !== text || (file && file.path !== path)) throw new BankError(CONFLICT);
      // An open editor may be ahead of disk even inside Vault.process.
      for (const leaf of workspace?.getLeavesOfType?.('markdown') ?? []) {
        const view = leaf.view as MarkdownView;
        if (view.file?.path === path && view.editor?.getValue() !== text.replace(/\r\n/g, '\n')) {
          throw new BankError('문제 노트의 편집 내용을 저장한 뒤 다시 시도하세요.');
        }
      }
      return next;
    };
    if (file && typeof vault.process === 'function') {
      await vault.process(file, change);
    } else if (typeof vault.adapter.process === 'function') {
      await vault.adapter.process(path, change);
    } else {
      throw new BankError('즐겨찾기를 안전하게 변경하려면 Obsidian을 업데이트하세요.');
    }
    if (await this.files.read(path) !== next) throw new BankError(CONFLICT);
    return { ...item, favorite };
  }
}
