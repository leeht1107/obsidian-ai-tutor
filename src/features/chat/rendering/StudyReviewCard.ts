import { Notice } from 'obsidian';

import { getBasename } from '../../../core/learning';
import type { CompletedLearningSnapshot } from '../../../core/learning/records';
import { dueReviews, localReviewDay, type ReviewTopic, type StudyReview } from '../../../core/learning/studyReview';
import type { StorageService } from '../../../core/storage/StorageService';

/** The card owns presentation only. Neither opening nor snoozing starts a provider. */
export class StudyReviewCard {
  private day = '';
  private display: 'open' | 'collapsed' | 'closed' = 'open';
  private version = 0;

  constructor(
    private root: HTMLElement,
    private storage: Pick<StorageService, 'readStateStrict' | 'updateStudyReview'>,
    private start: (item: StudyReview) => Promise<boolean>,
  ) {}

  checkDay(): void {
    if (this.day !== localReviewDay()) void this.refresh();
  }

  async refresh(): Promise<void> {
    const version = ++this.version;
    const now = new Date();
    if (this.day !== localReviewDay(now)) this.display = 'open';
    this.day = localReviewDay(now);
    try {
      const state = await this.storage.readStateStrict();
      if (version === this.version) this.render(dueReviews(state.studyReviews, now));
    } catch {
      if (version === this.version) {
        this.root.empty();
        this.root.createEl('button', { text: '복습 목록 다시 불러오기' }).onclick = () => void this.refresh();
      }
    }
  }

  private render(items: StudyReview[]): void {
    this.root.empty();
    if (!items.length || this.display === 'closed') return;
    const setDisplay = (mode: StudyReviewCard['display']) => {
      this.display = mode;
      this.render(items);
    };
    const title = `오늘 복습할 개념 ${items.length}개`;
    if (this.display === 'collapsed') {
      this.root.createEl('button', { text: title, cls: 'ocop-review-expand' }).onclick = () => setDisplay('open');
      return;
    }
    const heading = this.root.createDiv({ cls: 'ocop-review-row' });
    heading.createEl('strong', { text: title });
    const close = heading.createEl('button', { text: '×', attr: { 'aria-label': '이 창에서 오늘 닫기' } });
    close.onclick = () => setDisplay('closed');
    let current = items[0];
    if (items.length === 1) {
      this.root.createDiv({ text: current.topic, cls: 'ocop-review-topic' });
    } else {
      const select = this.root.createEl('select', { attr: { 'aria-label': '복습할 개념' } });
      for (const item of items) select.createEl('option', { text: `${item.topic} · ${item.sourcePath}` });
      select.onchange = () => {
        current = items[select.selectedIndex];
        path.setText(current.sourcePath);
      };
    }
    const path = this.root.createDiv({ cls: 'ocop-learning-record-hint', text: current.sourcePath });
    const row = this.root.createDiv({ cls: 'ocop-review-row' });
    const review = row.createEl('button', { cls: 'mod-cta', text: '1분 복습' });
    review.onclick = async () => {
      review.disabled = true;
      try {
        if (await this.start(current) && review.isConnected) setDisplay('collapsed');
      } catch {
        new Notice('복습을 시작하지 못했어요. 목록에 그대로 남겨 두었어요.');
      } finally {
        review.disabled = false;
      }
    };
    row.createEl('button', { text: '나중에' }).onclick = () => setDisplay('collapsed');
    row.createEl('button', { cls: 'ocop-review-remove', text: '목록에서 빼기' }).onclick = () => void this.change(current, 'resolve');
  }

  private async change(item: ReviewTopic, action: 'tomorrow' | 'resolve'): Promise<boolean> {
    try {
      await this.storage.updateStudyReview(item, action);
    } catch {
      new Notice('복습 목록에 변경 사항을 저장하지 못했어요. 다시 시도해 주세요.');
      return false;
    }
    await this.refresh();
    return true;
  }

  /** Offered only on an acknowledged completion, including a reopened chat. */
  renderChoice(parent: HTMLElement, snapshot: CompletedLearningSnapshot): void {
    const paths = snapshot.sourcePaths;
    if (!paths.length) return;
    const row = parent.createDiv({ cls: 'ocop-review-choice' });
    const reviewing = snapshot.minuteReview && Boolean(snapshot.focusText);
    if (reviewing) row.createSpan({ cls: 'ocop-learning-record-hint', text: snapshot.focusText });
    row.createEl('strong', { text: reviewing ? '이제 어떤가요?' : '내일 다시 볼 개념' });
    const source = paths.length > 1 ? row.createEl('select', { attr: { 'aria-label': '이 개념을 배운 노트' } }) : null;
    if (source) {
      source.createEl('option', { text: '이 개념을 배운 노트 선택', value: '' });
      for (const path of paths) source.createEl('option', { text: path, value: path });
    }
    const input = reviewing ? null : row.createEl('input', {
      type: 'text', attr: { 'aria-label': '내일 다시 볼 개념', maxlength: '80' },
    });
    if (input) {
      input.value = (snapshot.focusText || (source ? '' : getBasename(paths[0]).replace(/\.md$/i, ''))).slice(0, 80);
      input.placeholder = '헷갈리는 개념을 적어 주세요';
    }
    const actions = row.createDiv({ cls: 'ocop-review-row' });
    const choose = (label: string, action: 'tomorrow' | 'resolve') => {
      const next = action === 'tomorrow' ? '내일 다시 보기' : '복습 마치기';
      const button = actions.createEl('button', {
        cls: 'ocop-review-decision', text: label, attr: { 'aria-label': `${label} · ${next}` },
      });
      button.type = 'button';
      button.createSpan({ cls: 'ocop-review-outcome', text: next });
      button.onclick = async () => {
        const topic = (input?.value ?? snapshot.focusText ?? '').trim();
        const sourcePath = source?.value ?? paths[0];
        if (!sourcePath || !topic) {
          new Notice(!sourcePath ? '이 개념을 배운 노트를 선택해 주세요.' : '복습할 개념을 적어 주세요.');
          (!sourcePath ? source : input)?.focus();
          return;
        }
        const buttons = actions.querySelectorAll('button');
        buttons.forEach(b => { b.disabled = true; });
        const saved = await this.change({ topic, sourcePath }, action);
        buttons.forEach(b => { b.disabled = false; });
        if (!saved) return;
        row.empty();
        row.createSpan({
          attr: { role: 'status' },
          text: action === 'tomorrow' ? `내일 복습에 추가했어요. ‘${topic}’` : `‘${topic}’ 복습을 마쳤어요.`,
        });
      };
    };
    if (reviewing) choose('😊 이해했어요', 'resolve');
    choose('🤔 아직 헷갈려요', 'tomorrow');
  }
}
