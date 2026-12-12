import type { App } from 'obsidian';
import { Notice, TFile } from 'obsidian';

import { type BankItem, questionBank } from '../../core/learning/questionBank';
import { renderQuizInline, renderQuizMarkdown } from './quizMarkdown';

/** Open only an existing file. A stale link must never create an empty note. */
export async function openBankNote(app: App, path: string): Promise<boolean> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) {
    new Notice('문제 노트를 찾지 못했습니다. 목록을 다시 확인해 주세요.');
    return false;
  }
  try {
    await app.workspace.getLeaf().openFile(file);
    return true;
  } catch {
    new Notice('문제 노트를 열지 못했습니다.');
    return false;
  }
}

/** Local practice has no chat, provider or learning-session callbacks. */
export class QuestionBankPanel {
  private selected = new Set<string>();
  private query = '';
  private removing = false;

  constructor(
    private readonly app: App,
    private readonly root: HTMLElement,
    private readonly folder: string,
    private readonly close: () => void,
  ) {}

  async load(start = false): Promise<void> {
    if (this.removing) return;
    const { root } = this;
    root.empty();
    root.createDiv({ text: '즐겨찾기를 불러오는 중…', attr: { role: 'status' } });
    try {
      const { items, invalidPaths } = await questionBank(this.app).list(this.folder);
      const favorites = items.filter(item => item.favorite).sort((a, b) => a.path.localeCompare(b.path, 'ko'));
      const queue = favorites.filter(item => this.selected.has(item.questionId));
      if (start && queue.length && queue.length === this.selected.size) {
        this.practice(queue, 0);
        return;
      }
      if (start) new Notice('목록이 바뀌었습니다. 다시 풀 문제를 확인해 주세요.');
      this.selected = new Set(queue.map(item => item.questionId));
      this.list(favorites, invalidPaths);
    } catch (error) {
      root.empty();
      root.createDiv({ text: error instanceof Error ? error.message : '즐겨찾기를 불러오지 못했습니다.', attr: { role: 'alert' } });
      root.createEl('button', { text: '다시 불러오기' }).addEventListener('click', () => void this.load());
    }
  }

  private list(items: BankItem[], invalidPaths: string[]): void {
    const { root } = this;
    root.empty();
    root.createEl('h3', { text: '즐겨찾기' });
    root.createEl('p', {
      cls: 'setting-item-description',
      text: '이 기기에서 원래 문제를 다시 풉니다. 답은 저장하거나 AI에 보내지 않습니다. 즐겨찾기를 해제해도 노트는 남습니다.',
    });
    const search = root.createEl('input', {
      cls: 'ocop-bank-search',
      attr: { type: 'search', placeholder: '문제 제목 검색', 'aria-label': '문제 제목 검색' },
    });
    search.value = this.query;
    const list = root.createDiv({ cls: 'ocop-quiz-note-list ocop-bank-list' });
    const buttons = root.createDiv({ cls: 'ocop-setup-modal-buttons' });
    buttons.createEl('button', { text: '닫기' }).addEventListener('click', this.close);
    const start = buttons.createEl('button', { cls: 'mod-cta' });
    const update = () => {
      start.disabled = !this.selected.size;
      start.setText(`선택한 ${this.selected.size}문제 다시 풀기`);
    };
    update();
    start.addEventListener('click', () => { if (this.selected.size) void this.load(true); });

    const render = () => {
      list.empty();
      const term = this.query.trim().normalize().toLowerCase();
      const matches = items.filter(item => item.title.normalize().toLowerCase().includes(term));
      if (!matches.length) {
        list.createDiv({ attr: { role: 'status' }, text: items.length
          ? '제목에 검색어가 들어간 문제가 없습니다.'
          : '채점이 끝난 문제에서 ☆를 누르면 여기에 모입니다.' });
      }
      const groups = new Map<string, HTMLElement>();
      for (const item of matches) {
        const folder = item.path.split('/').slice(this.folder.split('/').length, -1).join('/');
        let group = groups.get(folder);
        if (!group) {
          group = list.createDiv();
          group.createEl('strong', { text: folder || '기본 폴더' });
          groups.set(folder, group);
        }
        const row = group.createDiv({ cls: 'ocop-quiz-note-item' });
        const label = row.createEl('label', { attr: { title: item.path } });
        const box = label.createEl('input', { attr: { type: 'checkbox' } });
        box.checked = this.selected.has(item.questionId);
        box.addEventListener('change', () => {
          if (box.checked) this.selected.add(item.questionId);
          else this.selected.delete(item.questionId);
          update();
        });
        label.createSpan({ text: item.title });
        this.openButton(row, item.path, item.title);
        this.removeButton(row, item);
      }
    };
    search.addEventListener('input', () => { this.query = search.value; render(); });
    render();
    if (invalidPaths.length) {
      const help = root.createEl('details', { cls: 'ocop-learning-record-banner' });
      help.createEl('summary', { text: `확인이 필요한 문제 노트 ${invalidPaths.length}개` });
      help.createEl('p', { text: '다시 풀 수 없는 파일입니다. 노트의 속성과 문제 형식, 같은 노트의 사본이 있는지 확인해 주세요.' });
      for (const path of invalidPaths) {
        const row = help.createDiv({ cls: 'ocop-quiz-note-item' });
        row.createSpan({ text: path });
        this.openButton(row, path, path);
      }
    }
    search.focus();
  }

  private openButton(row: HTMLElement, path: string, title: string): void {
    const button = row.createEl('button', { text: '노트 열기', attr: { 'aria-label': `${title} 노트 열기` } });
    button.addEventListener('click', async () => {
      button.disabled = true;
      if (await openBankNote(this.app, path)) this.close();
      else await this.load();
    });
  }

  private removeButton(row: HTMLElement, item: BankItem): void {
    const button = row.createEl('button', { text: '★ 해제', attr: { 'aria-label': `${item.title} 즐겨찾기 해제` } });
    button.addEventListener('click', async () => {
      if (this.removing) return;
      this.removing = button.disabled = true;
      try {
        await questionBank(this.app).setFavorite(this.folder, item.questionId, false);
      } catch (error) {
        new Notice(error instanceof Error ? error.message : '즐겨찾기를 해제하지 못했습니다.');
      }
      this.removing = false;
      await this.load();
    });
  }

  private practice(queue: BankItem[], index: number): void {
    const { root } = this;
    const item = queue[index];
    root.empty();
    const heading = root.createEl('h3', { text: `다시 풀기 · ${index + 1} / ${queue.length}`, attr: { tabindex: '-1' } });
    renderQuizMarkdown(root, item.question);
    const answer = root.createDiv({ cls: 'ocop-bank-answer' });
    const buttons = root.createDiv({ cls: 'ocop-setup-modal-buttons' });
    buttons.createEl('button', { text: '목록으로' }).addEventListener('click', () => void this.load());
    const compare = buttons.createEl('button', { cls: 'mod-cta', text: '이전 답안과 비교' });
    compare.disabled = true;
    let response = '';
    const update = (text: string) => {
      response = text;
      compare.disabled = !text.trim();
    };
    let choices: HTMLFieldSetElement | undefined;
    if (item.meta.freeText) {
      const input = answer.createEl('textarea', {
        attr: { rows: '4', 'aria-label': '이번 답안', placeholder: '답을 입력하세요', spellcheck: 'false', autocomplete: 'off' },
      });
      input.addEventListener('input', () => update(input.value));
    } else {
      const fieldset = answer.createEl('fieldset');
      choices = fieldset;
      fieldset.createEl('legend', { text: item.meta.multiSelect ? '해당하는 답을 모두 고르세요.' : '답을 하나 고르세요.' });
      const options = item.meta.options.map(option => {
        const label = fieldset.createEl('label');
        const input = label.createEl('input', {
          attr: { type: item.meta.multiSelect ? 'checkbox' : 'radio', name: 'ocop-bank-option', value: option.label },
        });
        renderQuizInline(label.createSpan({ text: `${option.label}. ` }), option.text);
        input.addEventListener('change', () => update(options.filter(el => el.checked).map(el => el.value).join(', ')));
        return input;
      });
    }
    compare.addEventListener('click', () => {
      if (!response.trim()) return;
      compare.remove();
      if (choices) choices.disabled = true;
      else answer.empty();
      // Keep both student submissions verbatim, including indentation and Markdown exercises.
      for (const [title, text] of [['이번 답안', response], ['이전 답안', item.answer]]) {
        answer.createEl('strong', { text: title });
        answer.createDiv({ cls: 'ocop-bank-text', text });
      }
      answer.createEl('strong', { text: '이전 피드백' });
      renderQuizMarkdown(answer, item.feedback);
      const last = index + 1 === queue.length;
      buttons.createEl('button', { cls: 'mod-cta', text: last ? '완료' : '다음 문제' })
        .addEventListener('click', () => last ? this.close() : this.practice(queue, index + 1));
      answer.setAttribute('tabindex', '-1');
      answer.focus();
    });
    heading.focus();
  }
}
