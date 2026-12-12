import type { App } from 'obsidian';
import { Notice } from 'obsidian';

import {
  type BankItem,
  type BankQuestion,
  DEFAULT_QUESTION_BANK_FOLDER,
  gradedQuestion,
  questionBank,
} from '../../../core/learning/questionBank';
import type { ChatMessage, QuizSessionState } from '../../../core/types';
import { openBankNote } from '../../../ui/components/QuestionBankPanel';
import type { ChatState } from '../state/ChatState';

interface GradeRow {
  el: HTMLElement;
  question: BankQuestion;
  busy: boolean;
}

/** One inventory lookup for all the grades in a rendered conversation. */
export class QuestionBankActions {
  private rows: GradeRow[] = [];
  private feedbackIds = new Set<string>();
  private revision = 0;

  constructor(
    private readonly app: App,
    private readonly state: ChatState,
    private readonly getFolder: () => string,
  ) {}

  reset(messages: ChatMessage[] = []): void {
    this.revision++;
    this.rows = [];
    this.feedbackIds.clear();
    for (const message of messages) {
      if (message.learningSnapshot?.mode !== 'quiz') continue;
      for (const ref of message.learningSnapshot.questions) {
        if (ref.feedbackMessageId) this.feedbackIds.add(ref.feedbackMessageId);
      }
    }
  }

  attach(el: HTMLElement, message: ChatMessage, session: QuizSessionState | null = this.state.quizSession): void {
    const { currentConversationId, messages } = this.state;
    if (!currentConversationId || message.requestOutcome !== 'completed' || message.quizHint) return;
    if (!session && !this.feedbackIds.has(message.id)) return;
    const question = gradedQuestion(currentConversationId, messages, message.id, session);
    if (!question) return;
    const row = el.createDiv({ cls: 'ocop-bank-actions' });
    this.rows.push({ el: row, question, busy: false });
  }

  async refresh(): Promise<void> {
    if (!this.rows.length) return;
    const revision = ++this.revision;
    const folder = this.getFolder() ?? DEFAULT_QUESTION_BANK_FOLDER;
    try {
      const { items } = await questionBank(this.app).list(folder);
      if (revision !== this.revision) return;
      const byId = new Map(items.map(item => [item.questionId, item]));
      for (const row of this.rows) {
        if (!row.busy) this.render(row, folder, byId.get(row.question.questionId));
      }
    } catch {
      if (revision !== this.revision) return;
      for (const { el, question, busy } of this.rows) {
        if (busy) continue;
        el.empty();
        el.createEl('button', { text: `${question.number}번 즐겨찾기 다시 확인` })
          .addEventListener('click', () => void this.refresh());
      }
    }
  }

  private render(row: GradeRow, folder: string, item?: BankItem): void {
    const { question, el } = row;
    const active = item?.favorite ?? false;
    const label = `${question.number}번 문제 즐겨찾기`;
    el.empty();
    const star = el.createEl('button', {
      text: `${active ? '★' : '☆'} ${label}`,
      attr: { type: 'button', 'aria-label': label, 'aria-pressed': String(active),
        title: active ? '즐겨찾기에서만 뺍니다. 노트는 남습니다.' : '문제은행에 저장합니다.' },
    });
    star.addEventListener('click', async () => {
      if (row.busy) return;
      if (folder !== (this.getFolder() ?? DEFAULT_QUESTION_BANK_FOLDER)) {
        await this.refresh();
        return;
      }
      row.busy = star.disabled = true;
      try {
        const bank = questionBank(this.app);
        const saved = item
          ? await bank.setFavorite(folder, question.questionId, !active)
          : await bank.save(folder, question);
        this.render(row, folder, saved);
      } catch (error) {
        new Notice(error instanceof Error ? error.message : '즐겨찾기를 변경하지 못했습니다.');
        row.busy = false;
        await this.refresh();
      } finally {
        row.busy = false;
      }
    });
    if (item) {
      const open = el.createEl('button', { text: `${question.number}번 노트 열기`, attr: { type: 'button', title: item.path } });
      open.addEventListener('click', async () => {
        open.disabled = true;
        if (!await openBankNote(this.app, item.path)) await this.refresh();
        open.disabled = false;
      });
    }
  }
}
