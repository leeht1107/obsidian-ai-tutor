/**
 * Tests for MessageRenderer - Stored Message Rendering
 */

import type { App } from 'obsidian';
import { Notice, TFile } from 'obsidian';

import { type BankItem, questionBank } from '@/core/learning/questionBank';
import { buildQuizSnapshot } from '@/core/learning/records';
import type { ChatMessage } from '@/core/types';
import { MessageRenderer, renderLearningRecordActions } from '@/features/chat/rendering/MessageRenderer';
import { QuestionBankActions } from '@/features/chat/rendering/QuestionBankActions';
import { StudyReviewCard } from '@/features/chat/rendering/StudyReviewCard';
import { ChatState } from '@/features/chat/state/ChatState';
import {
  renderStoredAsyncSubagent,
  renderStoredSubagent,
  renderStoredThinkingBlock,
  renderStoredToolCall,
  renderStoredWriteEdit,
} from '@/ui';

jest.mock('@/ui', () => ({
  renderStoredAsyncSubagent: jest.fn(),
  renderStoredSubagent: jest.fn(),
  renderStoredThinkingBlock: jest.fn(),
  renderStoredToolCall: jest.fn(),
  renderStoredWriteEdit: jest.fn(),
}));

function createMockElement() {
  const children: any[] = [];
  const classList = new Set<string>();

  const element: any = {
    children,
    classList: {
      add: (cls: string) => classList.add(cls),
      remove: (cls: string) => classList.delete(cls),
      contains: (cls: string) => classList.has(cls),
    },
    addClass: (cls: string) => classList.add(cls),
    removeClass: (cls: string) => classList.delete(cls),
    hasClass: (cls: string) => classList.has(cls),
    style: {},
    dataset: {} as Record<string, string>,
    scrollTop: 0,
    scrollHeight: 0,
    textContent: '',
    empty: jest.fn(() => { children.length = 0; }),
    createDiv: (opts?: { cls?: string; text?: string }) => {
      const child = createMockElement();
      if (opts?.cls) child.addClass(opts.cls);
      if (opts?.text) child.textContent = opts.text;
      children.push(child);
      return child;
    },
    createSpan: (opts?: { cls?: string; text?: string }) => {
      const child = createMockElement();
      if (opts?.cls) child.addClass(opts.cls);
      if (opts?.text) child.textContent = opts.text;
      children.push(child);
      return child;
    },
    createEl: (tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }) => {
      const child = createMockElement();
      child.tagName = tag.toUpperCase();
      child.attr = opts?.attr;
      if (opts?.cls) child.addClass(opts.cls);
      if (opts?.text) child.textContent = opts.text;
      children.push(child);
      return child;
    },
    appendChild: (child: any) => { children.push(child); return child; },
    querySelector: jest.fn().mockReturnValue(null),
    querySelectorAll: jest.fn().mockReturnValue([]),
    setText: jest.fn((text: string) => { element.textContent = text; }),
    addEventListener: jest.fn(),
  };

  return element;
}

function createMockComponent() {
  return {
    registerDomEvent: jest.fn(),
    register: jest.fn(),
    addChild: jest.fn(),
    load: jest.fn(),
    unload: jest.fn(),
  };
}

describe('MessageRenderer', () => {
  it('renders welcome element and calls renderStoredMessage for each message', () => {
    const messagesEl = createMockElement();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer({} as any, mockComponent as any, messagesEl);
    const renderStoredSpy = jest.spyOn(renderer, 'renderStoredMessage').mockImplementation(() => {});

    const messages: ChatMessage[] = [
      { id: 'm1', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [], contentBlocks: [] },
    ];

    const welcomeEl = renderer.renderMessages(messages, () => 'Hello');

    expect(messagesEl.empty).toHaveBeenCalled();
    expect(renderStoredSpy).toHaveBeenCalledTimes(1);
    expect(welcomeEl.hasClass('ocop-welcome')).toBe(true);
    expect(welcomeEl.children[0].textContent).toBe('Hello');
  });

  it('renders assistant content blocks using specialized renderers', () => {
    const messagesEl = createMockElement();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer({} as any, mockComponent as any, messagesEl);
    const renderContentSpy = jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'todo', name: 'TodoWrite', input: { items: [] } } as any,
        { id: 'edit', name: 'Edit', input: { file_path: 'notes/test.md' } } as any,
        { id: 'read', name: 'Read', input: { file_path: 'notes/test.md' } } as any,
      ],
      contentBlocks: [
        { type: 'thinking', content: 'thinking', durationSeconds: 2 } as any,
        { type: 'text', content: 'Text block' } as any,
        { type: 'tool_use', toolId: 'todo' } as any,
        { type: 'tool_use', toolId: 'edit' } as any,
        { type: 'tool_use', toolId: 'read' } as any,
        { type: 'subagent', subagentId: 'sub-1', mode: 'async' } as any,
        { type: 'subagent', subagentId: 'sub-2' } as any,
      ],
      subagents: [
        { id: 'sub-1', mode: 'async' } as any,
        { id: 'sub-2', mode: 'sync' } as any,
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredThinkingBlock).toHaveBeenCalled();
    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'Text block');
    // TodoWrite is not rendered inline - only in bottom panel
    expect(renderStoredWriteEdit).toHaveBeenCalled();
    expect(renderStoredToolCall).toHaveBeenCalled();
    expect(renderStoredAsyncSubagent).toHaveBeenCalled();
    expect(renderStoredSubagent).toHaveBeenCalled();
  });
});

describe('stored quiz messages recovered on replay', () => {
  // Straight out of the vault: while codex glued its blocks together the header ended up
  // mid-line, so `parseQuizQuestionMeta` returned undefined at stream end and the saved
  // message carries `quizQuestion: undefined` forever. Reopening must recover both the
  // text the student reads and the panel they answer with.
  const GLUED = '[Solo] 노트를 읽고 작성합니다.## 1/5번 문제\n\n#### 질문\n\nA. 첫째\nB. 둘째';

  const storedMessage = (): ChatMessage => ({
    id: 'm-quiz',
    role: 'assistant',
    content: '',
    timestamp: Date.now(),
    toolCalls: [],
    contentBlocks: [{ type: 'text', content: GLUED } as any],
  });

  const flatten = (el: any): any[] => [el, ...el.children.flatMap((child: any) => flatten(child))];

  it('mounts the answer panel for a message saved without quizQuestion', () => {
    const messagesEl = createMockElement();
    const renderer = new MessageRenderer({} as any, createMockComponent() as any, messagesEl);
    const renderContentSpy = jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg = storedMessage();
    expect(msg.quizQuestion).toBeUndefined();
    renderer.renderStoredMessage(msg);

    // The student stops seeing a run-on line...
    const rendered = renderContentSpy.mock.calls[0][1];
    expect(rendered).not.toContain('작성합니다.##');
    expect(/^##\s*1\s*\/\s*5번 문제/m.test(rendered)).toBe(true);

    // ...and gets the clickable options plus the progress bar back.
    const all = flatten(messagesEl);
    expect(all.some((el) => el.hasClass('ocop-quiz-progress-fill'))).toBe(true);
    expect(all.filter((el) => el.hasClass('ocop-quiz-answer-btn')).length).toBe(2);

    // The recovered metadata is for this render only — the stored message is untouched,
    // so nothing rewrites the student's session file.
    expect(msg.quizQuestion).toBeUndefined();
  });

  it('does not recover answer controls for a failed partial Quiz message', () => {
    const messagesEl = createMockElement();
    const renderer = new MessageRenderer({} as any, createMockComponent() as any, messagesEl);
    jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);
    const msg = { ...storedMessage(), quizQuestion: null };

    renderer.renderStoredMessage(msg);

    const all = flatten(messagesEl);
    expect(all.some((el) => el.hasClass('ocop-quiz-progress-fill'))).toBe(false);
    expect(all.some((el) => el.hasClass('ocop-quiz-answer-btn'))).toBe(false);
  });

  it('draws the 힌트 and 모르겠어요 controls the live panel has', () => {
    const messagesEl = createMockElement();
    const renderer = new MessageRenderer({} as any, createMockComponent() as any, messagesEl);
    jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    renderer.renderStoredMessage(storedMessage());

    const all = flatten(messagesEl);
    expect(all.some((el) => el.hasClass('ocop-quiz-quick-actions'))).toBe(true);
    // These exact classes are what ObsidianCopilotView's delegation listens for.
    expect(all.some((el) => el.hasClass('ocop-quiz-quick-action-btn ocop-quiz-hint-btn'))).toBe(true);
    expect(all.some((el) => el.hasClass('ocop-quiz-quick-action-btn ocop-quiz-stuck-btn'))).toBe(true);
    expect(all.some((el) => el.textContent === '💡 힌트')).toBe(true);
    expect(all.some((el) => el.textContent === '🙋 모르겠어요')).toBe(true);
  });
});

describe('learning record actions', () => {
  const flatten = (el: any): any[] => [el, ...el.children.flatMap((child: any) => flatten(child))];
  const snapshot = {
    version: 1 as const, conversationId: 'c', completionMessageId: 'm1', mode: 'quiz' as const, origin: 'quiz' as const,
    learningSessionId: 'u', completedAt: 1, sourcePaths: [], scopeLabel: '', questions: [], reportOrigin: 'local-evidence' as const,
  };

  it('shows due concepts locally, with a reversible collapse and no auto-start or deletion', async () => {
    const root = createMockElement();
    const review = { topic: '정밀도', sourcePath: '통계/분류.md', due: '2020-01-01' };
    const storage = {
      readStateStrict: jest.fn().mockResolvedValue({ studyReviews: [review] }),
      updateStudyReview: jest.fn(),
    };
    const start = jest.fn();
    const card = new StudyReviewCard(root, storage, start);
    const find = (label: string) => flatten(root).find(el => el.textContent === label);
    await card.refresh();
    expect(find('정밀도')).toBeDefined();
    find('나중에').onclick();
    expect(find('정밀도')).toBeUndefined();
    find('오늘 복습할 개념 1개').onclick();
    expect(start).not.toHaveBeenCalled();
    await find('1분 복습').onclick();
    expect(start).toHaveBeenCalledWith(review);
    find('×').onclick();
    await card.refresh();
    expect(root.children).toHaveLength(0);
    expect(storage.updateStudyReview).not.toHaveBeenCalled();
  });

  it('requires a real source, accepts a more specific concept and only resolves after self-assessment', async () => {
    const storage = { readStateStrict: jest.fn().mockResolvedValue({}), updateStudyReview: jest.fn() };
    const card = new StudyReviewCard(createMockElement(), storage, jest.fn());
    const root = createMockElement();
    const find = (label: string) => flatten(root).find(el => el.textContent === label);
    const msg: ChatMessage = { id: 'm1', role: 'assistant', content: 'x', timestamp: 1, learningSnapshot: snapshot };
    renderLearningRecordActions(root, msg, card);
    expect(find('🤔 아직 헷갈려요')).toBeUndefined();
    const item = { topic: '정밀도', sourcePath: '통계/분류.md' };
    const lesson = { ...snapshot, sourcePaths: ['다른 수업.md', item.sourcePath] };
    renderLearningRecordActions(root, { ...msg, learningSnapshot: lesson }, card);
    const input = flatten(root).find(el => el.tagName === 'INPUT');
    const source = flatten(root).find(el => el.tagName === 'SELECT');
    source.focus = jest.fn();
    source.value = '';
    input.value = item.topic;
    expect(find('🤔 아직 헷갈려요').children[0].textContent).toBe('내일 다시 보기');
    await find('🤔 아직 헷갈려요').onclick();
    expect(storage.updateStudyReview).not.toHaveBeenCalled();
    expect(source.focus).toHaveBeenCalled();
    source.value = item.sourcePath;
    await find('🤔 아직 헷갈려요').onclick();
    expect(storage.updateStudyReview).toHaveBeenCalledWith(item, 'tomorrow');
    renderLearningRecordActions(root, { ...msg, learningSnapshot: {
      ...lesson, minuteReview: true, focusText: item.topic, sourcePaths: [item.sourcePath],
    } }, card);
    expect(storage.updateStudyReview).toHaveBeenCalledTimes(1);
    expect(find('😊 이해했어요').children[0].textContent).toBe('복습 마치기');
    expect(find('🤔 아직 헷갈려요').children[0].textContent).toBe('내일 다시 보기');
    await find('😊 이해했어요').onclick();
    expect(storage.updateStudyReview).toHaveBeenLastCalledWith(item, 'resolve');
  });

  it('draws one save action for a completed message that carries a snapshot', () => {
    const contentEl = createMockElement();
    renderLearningRecordActions(contentEl, { id: 'm1', role: 'assistant', content: 'x', timestamp: 1, learningSnapshot: snapshot });
    const buttons = flatten(contentEl).filter((el) => el.hasClass('ocop-learning-record-save-btn'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].dataset.messageId).toBe('m1');
    expect(buttons[0].textContent).toBe('[학습 기록 저장]');
  });

  it('draws nothing for a legacy message, even one whose prose looks like a summary', () => {
    const contentEl = createMockElement();
    renderLearningRecordActions(contentEl, { id: 'm2', role: 'assistant', content: '##SOCRATIC_SUMMARY##\n요약', timestamp: 1, socraticTurn: { isSummary: true } });
    expect(contentEl.children).toHaveLength(0);
  });

  it('hides the control marker in a reopened summary but preserves a quoted code example', () => {
    const renderer = new MessageRenderer({} as any, createMockComponent() as any, createMockElement());
    const show = jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);
    const quoted = '~~~\n##SOCRATIC_SUMMARY##\n~~~';
    renderer.renderStoredMessage({
      id: 'm', role: 'assistant', timestamp: 1, socraticTurn: { isSummary: true },
      content: quoted + '\n##SOCRATIC_SUMMARY##\n### 발견의 여정 요약\n명단을 구별했어요.',
    });
    expect(show.mock.calls[0][1]).toContain(quoted);
    expect(show.mock.calls[0][1].split('##SOCRATIC_SUMMARY##')).toHaveLength(2);
  });

  it('shows the saved location once the note exists', () => {
    const contentEl = createMockElement();
    renderLearningRecordActions(contentEl, {
      id: 'm1', role: 'assistant', content: 'x', timestamp: 1,
      learningSnapshot: { ...snapshot, saved: { path: 'f/n.md', recordId: 'r', contentFingerprint: 'h', savedAt: 1 } },
    });
    const all = flatten(contentEl);
    expect(all.some((el) => el.textContent === '저장한 학습 기록 열기')).toBe(true);
    expect(all.some((el) => el.textContent === 'f/n.md')).toBe(true);
  });

  it('is drawn again from the stored snapshot after a restart and never revives the Quiz controls', () => {
    const messagesEl = createMockElement();
    const renderer = new MessageRenderer({} as any, createMockComponent() as any, messagesEl);
    jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);
    renderer.renderStoredMessage({
      id: 'm1', role: 'assistant', content: '### 정답 확인\n\n## 3/3번 문제\n\n#### 인용된 질문\n\nA. 가\nB. 나', timestamp: 1,
      requestOutcome: 'completed', quizQuestion: null, learningSnapshot: snapshot,
      contentBlocks: [{ type: 'text', content: '### 정답 확인\n\n## 3/3번 문제\n\n#### 인용된 질문\n\nA. 가\nB. 나' }],
    });
    const all = flatten(messagesEl);
    expect(all.some((el) => el.hasClass('ocop-learning-record-save-btn'))).toBe(true);
    expect(all.some((el) => el.hasClass('ocop-quiz-answer-btn'))).toBe(false);
    expect(all.some((el) => el.hasClass('ocop-quiz-progress-fill'))).toBe(false);
  });
});

describe('question bank on replay', () => {
  const folder = '수업/내 문제';
  const path = folder + '/파이썬/배열.md';

  function setup(pending = false) {
    const openFile = jest.fn();
    const file = Object.assign(new TFile(), { path });
    const app = {
      vault: { getAbstractFileByPath: (p: string) => p === path ? file : null },
      workspace: { getLeaf: () => ({ openFile }) },
    } as unknown as App;
    const bank = questionBank(app);
    const items: BankItem[] = [];
    const list = jest.spyOn(bank, 'list').mockResolvedValue({ items, invalidPaths: [] });
    const save = jest.spyOn(bank, 'save').mockImplementation(async (_, question) => {
      const saved = { ...question, path, favorite: true };
      items.push(saved);
      return saved;
    });
    const toggle = jest.spyOn(bank, 'setFavorite').mockImplementation(async (_, id, favorite) => {
      items[0] = { ...items[0], favorite };
      return items[0];
    });

    const state = new ChatState();
    state.currentConversationId = 'c';
    const session = {
      learningSessionId: 'start', totalQuestions: 3, scopeLabel: '파이썬', sourcePaths: ['파이썬/배열.md'],
    };
    const options = [{ label: 'A', text: '0' }, { label: 'B', text: '1' }];
    state.messages = [
      { id: 'start', role: 'user', content: '/quiz', timestamp: 1 },
      { id: 'q2', role: 'assistant', content: '## 2/3번 문제\n\n#### 배열의 시작은?\n\nA. 0\nB. 1', timestamp: 2,
        quizQuestion: { current: 2, total: 3, freeText: false, multiSelect: false, options }, requestOutcome: 'completed' },
      { id: 'a2', role: 'user', content: 'B', timestamp: 3 },
      { id: 'g2', role: 'assistant', content: '### 정답 확인\n정답 A\n\n## 3/3번 문제\n\n#### 이유는?\n(자유 서술)', timestamp: 4,
        quizQuestion: { current: 3, total: 3, freeText: true, multiSelect: false, options: [] }, requestOutcome: 'completed' },
    ];
    if (pending) {
      state.quizSession = { ...session, currentQuestion: 3 };
    } else {
      const last: ChatMessage = {
        id: 'g3', role: 'assistant', content: '### 정답 확인\n설명입니다.', timestamp: 6, quizQuestion: null, requestOutcome: 'completed',
      };
      state.messages.push({ id: 'a3', role: 'user', content: '서술', timestamp: 5 }, last);
      last.learningSnapshot = buildQuizSnapshot({
        session: { ...session, conversationId: 'c' }, messages: state.messages, completionMessageId: 'g3', now: 7,
      });
    }
    const root = createMockElement();
    const actions = new QuestionBankActions(app, state, () => folder);
    const renderer = new MessageRenderer(app, createMockComponent() as any, root, actions);
    jest.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);
    const render = async () => {
      renderer.renderMessages(state.messages, () => '');
      await Promise.resolve();
    };
    const flatten = (el: any): any[] => [el, ...el.children.flatMap(flatten)];
    const button = (text: string) => flatten(root).find(el => el.textContent === text);
    const click = (text: string) => button(text).addEventListener.mock.calls[0][1]();
    return { render, button, click, list, save, toggle, openFile, items, state };
  }

  it('scans once for both grades and waits for the actual save before starring and opening the right note', async () => {
    const { render, button, click, list, save, toggle, openFile, items } = setup();
    await render();
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(folder);
    expect(button('☆ 3번 문제 즐겨찾기')).toBeDefined();
    expect(button('2번 노트 열기')).toBeUndefined();
    const pending = click('☆ 2번 문제 즐겨찾기');
    expect(button('★ 2번 문제 즐겨찾기')).toBeUndefined();
    await click('☆ 2번 문제 즐겨찾기');
    await pending;
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(folder, expect.objectContaining({
      number: 2, answer: 'B', feedback: '### 정답 확인\n정답 A', sourcePaths: ['파이썬/배열.md'],
    }));
    await render();
    expect(button('★ 2번 문제 즐겨찾기').attr['aria-pressed']).toBe('true');
    await click('2번 노트 열기');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ path }));
    await click('★ 2번 문제 즐겨찾기');
    expect(toggle).toHaveBeenCalledWith(folder, items[0].questionId, false);
    expect(button('2번 노트 열기')).toBeDefined();
    await click('☆ 2번 문제 즐겨찾기');
    expect(toggle).toHaveBeenCalledWith(folder, items[0].questionId, true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('restores a pending session without showing a star for failed saves or interrupted turns', async () => {
    const { render, button, click, save, list, state } = setup(true);
    save.mockRejectedValueOnce(new Error('저장할 수 없습니다.'));
    await render();
    await click('☆ 2번 문제 즐겨찾기');
    expect((Notice as any).messages).toContain('저장할 수 없습니다.');
    expect(button('2번 노트 열기')).toBeUndefined();
    expect(button('☆ 2번 문제 즐겨찾기').attr['aria-pressed']).toBe('false');
    list.mockRejectedValueOnce(new Error('읽기 실패'));
    await render();
    expect(button('☆ 2번 문제 즐겨찾기')).toBeUndefined();
    await click('2번 즐겨찾기 다시 확인');
    expect(button('☆ 2번 문제 즐겨찾기')).toBeDefined();
    state.messages[3].requestOutcome = 'interrupted';
    await render();
    expect(button('☆ 2번 문제 즐겨찾기')).toBeUndefined();
  });
});
