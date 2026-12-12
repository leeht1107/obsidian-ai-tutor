import * as fs from 'fs';
import type { App, TFile } from 'obsidian';
import * as os from 'os';
import * as path from 'path';

import {
  type BankQuestion, DEFAULT_QUESTION_BANK_FOLDER as root, isQuestionBankPath, questionBank,
} from '@/core/learning/questionBank';

const question: BankQuestion = {
  questionId: 'q-2', number: 2, title: '배열의 마지막 인덱스는?',
  question: '#### 배열의 마지막 인덱스는?\n\n```python\na = [12,8,5,7]\n```',
  meta: {
    current: 2, total: 5, multiSelect: false, freeText: false,
    options: [{ label: 'A', text: '0' }, { label: 'B', text: '1' }, { label: 'C', text: '2' }, { label: 'D', text: '3' }],
  },
  answer: 'C', feedback: '### 정답 확인\n- 정답: D\n- 해설: 0부터 셉니다.', sourcePaths: ['파이썬/03 배열.md'],
};
const expected = 'AI Tutor/문제은행/파이썬/배열의 마지막 인덱스는.md';

function diskVault() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-bank-'));
  const abs = (p: string) => path.join(base, p);
  const read = (p: string) => fs.readFileSync(abs(p), 'utf8');
  const write = (p: string, data: string) => fs.writeFileSync(abs(p), data);
  const adapter = {
    getBasePath: () => base,
    exists: async (p: string) => fs.existsSync(abs(p)),
    mkdir: async (p: string) => { fs.mkdirSync(abs(p)); },
    read: async (p: string) => read(p),
    stat: async (p: string) => fs.statSync(abs(p)),
    list: async (p: string) => {
      const entries = fs.readdirSync(abs(p), { withFileTypes: true });
      return {
        folders: entries.filter((e) => e.isDirectory()).map((e) => p + '/' + e.name),
        files: entries.filter((e) => !e.isDirectory()).map((e) => p + '/' + e.name),
      };
    },
  };
  const process = jest.fn(async (file: TFile, fn: (s: string) => string) => {
    const next = fn(read(file.path));
    write(file.path, next);
    return next;
  });
  const app = {
    workspace: { getLeavesOfType: jest.fn(() => []) },
    vault: { adapter, process, getAbstractFileByPath: (p: string) => ({ path: p, extension: 'md' }) },
  } as unknown as App;
  return { app, abs, read, write, process, bank: questionBank(app) };
}

describe('desktop question bank', () => {
  it('uses a visible folder only on first save, groups by common parent and serializes double clicks', async () => {
    const { app, bank, abs, read } = diskVault();
    expect(questionBank(app)).toBe(bank);
    expect(await bank.list(root)).toEqual({ items: [], invalidPaths: [] });
    expect(fs.existsSync(abs(root))).toBe(false);
    const pair = await Promise.all([bank.save(root, question), bank.save(root, question)]);
    expect(pair[0]).toEqual({ ...question, path: expected, favorite: true });
    expect(pair[1]).toEqual(pair[0]);
    const text = read(expected);
    expect(text).toContain('type: ai-tutor-question\nversion: 1');
    expect(text).toContain('format: single');
    expect(text).toContain('[[파이썬/03 배열]]');
    expect(text).toContain('## 문제\n\n' + question.question);
    expect(text).toContain('> [!answer]- 이전 답안과 피드백');
    expect(text).toContain('## 나의 메모');
    expect(await questionBank({ ...app } as App).list(root)).toEqual({ items: [pair[0]], invalidPaths: [] });
  });

  it('round-trips multi and written answers, code and links from disk after a move, then drops a missing file', async () => {
    const { app, bank, abs, read } = diskVault();
    const multi = {
      ...question, answer: 'D, B', meta: { ...question.meta, multiSelect: true },
      sourcePaths: ['강의/1주/실습.md', '강의/1주/연습.md'],
    };
    const written = {
      ...question, questionId: 'q-3', sourcePaths: ['강의/실습.md', '과제/연습.md'],
      meta: { ...question.meta, freeText: true, options: [] }, answer: '```py\nprint(3)\n```\n\n두 번째 줄\n> 인용',
    };
    const a = await bank.save('공부', multi);
    const b = await bank.save('공부', written);
    expect(a.path).toBe('공부/1주/배열의 마지막 인덱스는.md');
    expect(b.path).toBe('공부/배열의 마지막 인덱스는.md');
    expect(read(a.path)).toContain('format: multi');
    expect(read(b.path)).toContain('format: written');
    const moved = '공부/1주/개인 제목.md';
    fs.renameSync(abs(b.path), abs(moved));
    const restarted = questionBank({ ...app } as App);
    const items = (await restarted.list('공부')).items;
    expect(items).toHaveLength(2);
    expect(items).toContainEqual({ ...written, path: moved, favorite: true });
    expect(items).toContainEqual({ ...multi, path: a.path, favorite: true });
    expect((await restarted.save('공부', written)).path).toBe(moved);
    fs.renameSync(abs(moved), abs('보관.md'));
    expect((await restarted.list('공부')).items).toEqual([a]);
  });

  it('changes only the boolean in frontmatter, keeping BOM, CRLF, comments, student edits and memo bytes', async () => {
    const { bank, read, write } = diskVault();
    await bank.save(root, question);
    const edited = '\uFEFF' + (read(expected).replace('favorite: true', 'favorite:   true  # 표시\ntags: [복습]')
      .replace('#### 배열', '#### 숫자 배열') + 'favorite: true\n  공백  \n').replace(/\n/g, '\r\n');
    write(expected, edited);
    const off = await bank.setFavorite(root, 'q-2', false);
    expect(off.favorite).toBe(false);
    expect(read(expected)).toBe(edited.replace('favorite:   true', 'favorite:   false'));
    expect((await bank.list(root)).items).toEqual([off]);
    const on = await bank.save(root, question);
    expect(on.favorite).toBe(true);
    expect(on.question).toContain('숫자 배열');
    expect(read(expected)).toBe(edited);
  });

  it('does not overwrite a colliding ordinary note or modify a source', async () => {
    const { bank, abs, read, write } = diskVault();
    fs.mkdirSync(abs(root + '/파이썬'), { recursive: true });
    write(expected, '내 노트');
    write(root + '/큰 자료.md', '가'.repeat(100_000));
    const saved = await bank.save(root, question);
    expect(saved.path).not.toBe(expected);
    expect(read(expected)).toBe('내 노트');
    expect(await bank.list(root)).toEqual({ items: [saved], invalidPaths: [] });
  });

  it('refuses an update if a saved note is moved onto its own source path', async () => {
    const { bank, abs, read } = diskVault();
    const source = root + '/원문.md';
    const saved = await bank.save(root, { ...question, sourcePaths: [source] });
    fs.renameSync(abs(saved.path), abs(source));
    const original = read(source);
    await expect(bank.setFavorite(root, question.questionId, false)).rejects.toThrow();
    expect(read(source)).toBe(original);
  });

  it('surfaces malformed or duplicate notes and refuses ambiguous writes', async () => {
    const { bank, read, write, process } = diskVault();
    await bank.save(root, question);
    const copy = root + '/사본.md';
    const original = read(expected);
    write(copy, original);
    expect(await bank.list(root)).toEqual({ items: [], invalidPaths: expect.arrayContaining([copy, expected]) });
    await expect(bank.setFavorite(root, 'q-2', false)).rejects.toThrow();
    write(copy, original.replace('favorite: true', 'favorite: true\nfavorite: false'));
    await expect(bank.save(root, question)).rejects.toThrow();
    write(copy, '일반 노트');
    write(expected, original.replace('## 문제', '??'));
    expect(await bank.list(root)).toEqual({ items: [], invalidPaths: [expected] });
    await expect(bank.save(root, question)).rejects.toThrow();
    expect(process).not.toHaveBeenCalled();
  });

  it('refuses a change after discovery, including a swapped note with the same id', async () => {
    const { bank, read, write, process } = diskVault();
    await bank.save(root, question);
    const changed = read(expected) + '학생이 방금 쓴 메모';
    process.mockImplementationOnce(async (file, fn) => {
      write(file.path, changed);
      write(file.path, fn(changed));
      return read(file.path);
    });
    await expect(bank.setFavorite(root, 'q-2', false)).rejects.toThrow(/[가-힣]/);
    expect(read(expected)).toBe(changed);
  });

  it('rejects duplicate YAML keys even if the second key is quoted', async () => {
    const { bank, read, write } = diskVault();
    await bank.save(root, question);
    const ambiguous = read(expected).replace('favorite: true', 'favorite: true\n"favorite": false');
    write(expected, ambiguous);
    await expect(bank.setFavorite(root, 'q-2', false)).rejects.toThrow();
    expect(read(expected)).toBe(ambiguous);
  });

  it('never replaces unsaved text in an open note', async () => {
    const { app, bank, read } = diskVault();
    await bank.save(root, question);
    const before = read(expected);
    const view = { file: { path: expected }, editor: { getValue: () => before + '수정 중' } };
    jest.mocked(app.workspace.getLeavesOfType).mockReturnValue([{ view }] as never);
    await expect(bank.setFavorite(root, 'q-2', false)).rejects.toThrow(/편집/);
    expect(read(expected)).toBe(before);
  });

  it('rejects a note that cannot reproduce the same choices and answer style', async () => {
    const { bank, abs } = diskVault();
    const inconsistent = { ...question, meta: { ...question.meta, freeText: true } };
    await expect(bank.save(root, inconsistent)).rejects.toThrow();
    expect(fs.existsSync(abs(root))).toBe(false);
  });

  it('fails closed when an old app has no atomic process API', async () => {
    const { app, bank, read } = diskVault();
    await bank.save(root, question);
    const before = read(expected);
    Object.assign(app.vault, { process: undefined });
    await expect(bank.setFavorite(root, 'q-2', false)).rejects.toThrow(/[가-힣]/);
    expect(read(expected)).toBe(before);
  });

  it('rejects hidden, absolute, traversing and linked locations before any write', async () => {
    const { bank, abs } = diskVault();
    for (const folder of ['.ai-tutor', '학습/.비밀', 'a\\.b', '/tmp', 'C:\\outside', '../자료', 'a/./b', '']) {
      await expect(bank.save(folder, question)).rejects.toThrow(/[가-힣]/);
    }
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-bank-'));
    fs.symlinkSync(outside, abs('연결'));
    await expect(bank.save('연결/하위', question)).rejects.toThrow(/[가-힣]/);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(abs(''))).toEqual(['연결']);
  });

  it('excludes only the bank subtree from folder learning, including legacy defaults', () => {
    expect(isQuestionBankPath(expected, undefined)).toBe(true);
    expect(isQuestionBankPath('AI Tutor/문제은행2/a.md', root)).toBe(false);
    expect(isQuestionBankPath('별표\\과목\\a.md', '별표/')).toBe(true);
    expect(isQuestionBankPath(expected, '별표')).toBe(false);
  });
});
