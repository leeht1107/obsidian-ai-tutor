import { quizConversation } from '@test/unit/core/learning/records/helpers';
import { existsSync, promises as fs } from 'fs';
import type { App } from 'obsidian';
import { tmpdir } from 'os';
import { join } from 'path';

import { parseQuizQuestionMeta } from '@/core/learning/parsing';
import { DEFAULT_QUESTION_BANK_FOLDER as folder, gradedQuestion, questionBank } from '@/core/learning/questionBank';
import { buildQuizSnapshot } from '@/core/learning/records';
import { SessionStorage } from '@/core/storage/SessionStorage';
import { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

function openVault(base: string): App {
  const file = (path: string) => join(base, path);
  const adapter = {
    getBasePath: () => base,
    exists: async (path: string) => existsSync(file(path)),
    mkdir: (path: string) => fs.mkdir(file(path)),
    write: (path: string, text: string) => fs.writeFile(file(path), text),
    read: (path: string) => fs.readFile(file(path), 'utf8'),
    stat: (path: string) => fs.stat(file(path)),
    remove: (path: string) => fs.unlink(file(path)),
    list: async (path: string) => {
      const entries = await fs.readdir(file(path), { withFileTypes: true });
      const paths = (directory: boolean) => entries.filter(e => e.isDirectory() === directory)
        .map(e => path + '/' + e.name);
      return { files: paths(false), folders: paths(true) };
    },
  };
  return { vault: { adapter } } as unknown as App;
}

it('retains only the chosen graded question after the original conversation is deleted and the vault reopens', async () => {
  const base = await fs.mkdtemp(join(tmpdir(), 'quiz-bank-integration-'));
  try {
    const app = openVault(base);
    const sessions = new SessionStorage(new VaultFileAdapter(app));
    const conversation = quizConversation();
    const { id, messages } = conversation;
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      message.requestOutcome = 'completed';
      message.quizQuestion = parseQuizQuestionMeta(message.content) ?? null;
    }
    messages[5].learningSnapshot = buildQuizSnapshot({
      session: {
        conversationId: id, learningSessionId: 'u1', totalQuestions: 2,
        scopeLabel: '덧셈', sourcePaths: ['수학/덧셈.md'],
      },
      messages, completionMessageId: 'a3', now: 10,
    });
    await sessions.saveConversation(conversation);
    const restored = await sessions.loadConversation(id);
    const second = gradedQuestion(id, restored!.messages, 'a3');
    const note = await questionBank(app).save(folder, second!);
    await fs.appendFile(join(base, note.path), '\n내 필기\n');
    await sessions.deleteConversation(id);

    const reopened = openVault(base);
    expect(await new SessionStorage(new VaultFileAdapter(reopened)).loadConversation(id)).toBeNull();
    const { items, invalidPaths } = await questionBank(reopened).list(folder);
    expect(invalidPaths).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      favorite: true, number: 2, answer: 'A', sourcePaths: ['수학/덧셈.md'],
      title: '2+2는?', feedback: '### 정답 확인\n- 정오: 오답',
      meta: { options: [{ label: 'A', text: '3' }, { label: 'B', text: '4' }] },
    });
    const markdown = await reopened.vault.adapter.read(items[0].path);
    expect(markdown).toContain('내 필기');
    expect(markdown).not.toMatch(/1\+1|학습 요약/);
  } finally {
    await fs.rm(base, { recursive: true });
  }
});
