jest.mock('@/ui/modals/InlineEditModal', () => ({
  InlineEditModal: jest.fn(),
  cancelActiveInlineEdit: jest.fn(),
}));

import { normalizeQuestionBankFolder } from '@/core/learning/questionBank';
import ObsidianCopilotPlugin from '@/main';

describe('question bank settings', () => {
  it.each([undefined, null, 42, '.ai-tutor/questions', '노트/.숨김', '/바깥', '../바깥'])(
    'loads the visible default for %s without moving or resetting learning records', async (questionBankFolder) => {
      const file = '.ai-tutor/settings.json';
      let text = JSON.stringify({ learningRecordsFolder: '.ai-tutor/기록', questionBankFolder });
      const adapter = {
        exists: async (p: string) => p === file || p.startsWith('.ai-tutor'),
        read: async () => text,
        write: async (p: string, content: string) => { if (p === file) text = content; },
        list: async () => ({ files: [], folders: [] }),
        mkdir: jest.fn(),
      };
      const app = { vault: { adapter }, loadLocalStorage: () => null, saveLocalStorage: jest.fn() };
      const plugin = new ObsidianCopilotPlugin(app as never, { id: 'obsidian-ai-tutor' } as never);
      await plugin.loadSettings();
      expect(plugin.settings.questionBankFolder).toBe('AI Tutor/문제은행');
      expect(plugin.settings.learningRecordsFolder).toBe('.ai-tutor/기록');

      plugin.settings.questionBankFolder = normalizeQuestionBankFolder('  공부\\즐겨찾기/  ')!;
      await plugin.saveSettings();
      await plugin.loadSettings();
      expect(plugin.settings.questionBankFolder).toBe('공부/즐겨찾기');
      expect(plugin.settings.learningRecordsFolder).toBe('.ai-tutor/기록');
      expect(adapter.mkdir).not.toHaveBeenCalled();
    });
});
