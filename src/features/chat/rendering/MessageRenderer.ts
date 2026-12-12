/**
 * Message rendering for chat view.
 *
 * Handles DOM creation and updates for chat messages, following the triadic
 * pattern (streaming render, update, stored render).
 */

import type { App, Component } from 'obsidian';
import { MarkdownRenderer, setIcon } from 'obsidian';

import { getImageAttachmentDataUri } from '../../../core/images/imageLoader';
import { displaySocraticText, normalizeQuizMarkdown, parseQuizQuestionMeta } from '../../../core/learning';
import { isWriteEditTool, TOOL_ASK_USER_QUESTION, TOOL_TODO_WRITE } from '../../../core/tools/toolNames';
import type { ChatMessage, ImageAttachment, QuizQuestionMeta, ToolCallInfo } from '../../../core/types';
import {
  renderStoredAskUserQuestion,
  renderStoredAsyncSubagent,
  renderStoredSubagent,
  renderStoredThinkingBlock,
  renderStoredToolCall,
  renderStoredWriteEdit,
} from '../../../ui';
import { processFileLinks, registerFileLinkHandler } from '../../../utils/fileLink';
import { markMentions } from '../../../utils/mentionDisplay';
import { type EditReviewCardDeps, renderEditReviewCard } from '../../edit-review/EditReviewCard';
import type { QuestionBankActions } from './QuestionBankActions';
import type { StudyReviewCard } from './StudyReviewCard';

/** Render content function type for callbacks. */
export type RenderContentFn = (el: HTMLElement, markdown: string) => Promise<void>;

const WELCOME_SUGGESTIONS = [
  'Summarize the current note and outline what matters.',
  'Plan a code or note change before editing anything.',
  'Compare attached files and call out the important differences.',
] as const;

/** The Quiz review button for live and stored messages; the view delegates its click. */
export function renderQuizReviewButton(contentEl: HTMLElement, messageId: string): void {
  const review = contentEl.createEl('button', { cls: 'ocop-quiz-review-btn', text: '오답을 소크라테스식으로 복습하기' });
  review.type = 'button';
  review.dataset.messageId = messageId;
}

/** The save action of a completed learning turn; the view delegates its click. */
export function renderLearningRecordActions(contentEl: HTMLElement, msg: ChatMessage, reviews?: StudyReviewCard): void {
  if (!msg.learningSnapshot) return;
  reviews?.renderChoice(contentEl, msg.learningSnapshot);
  const row = contentEl.createDiv({ cls: 'ocop-learning-record-actions' });
  const label = msg.learningSnapshot.saved ? '저장한 학습 기록 열기' : '[학습 기록 저장]';
  const save = row.createEl('button', { cls: 'ocop-learning-record-save-btn', text: label });
  save.type = 'button';
  save.dataset.messageId = msg.id;
  row.createSpan({
    cls: 'ocop-learning-record-hint',
    text: msg.learningSnapshot.saved
      ? msg.learningSnapshot.saved.path
      : '저장 위치를 미리 보여 드리고, 허락하셔야만 저장합니다.',
  });
}

/**
 * MessageRenderer handles all message DOM rendering.
 *
 * Separates rendering concerns from view lifecycle and stream handling.
 */
export class MessageRenderer {
  private app: App;
  private component: Component;
  private messagesEl: HTMLElement;

  constructor(
    app: App,
    component: Component,
    messagesEl: HTMLElement,
    readonly questionActions?: QuestionBankActions,
    readonly reviews?: StudyReviewCard,
  ) {
    this.app = app;
    this.component = component;
    this.messagesEl = messagesEl;

    // Register delegated click handler for file links
    registerFileLinkHandler(this.app, this.messagesEl, this.component);
  }

  private editReviewHandlers: Omit<EditReviewCardDeps, 'app'> = {
    onChange: () => {},
    resend: () => {},
    isBusy: () => true,
  };

  /** Wires stored review cards to saving and to sending a fresh request. */
  setEditReviewHandlers(handlers: Omit<EditReviewCardDeps, 'app'>): void {
    this.editReviewHandlers = handlers;
  }

  /** Sets the messages container element. */
  setMessagesEl(el: HTMLElement): void {
    this.messagesEl = el;
  }

  // ============================================
  // Streaming Message Rendering
  // ============================================

  /**
   * Adds a new message to the chat during streaming.
   * Returns the message element for content updates.
   */
  addMessage(msg: ChatMessage): HTMLElement {
    // Skip hidden messages
    if (msg.hidden) {
      this.ensureTodoPanelAtBottom();
      this.scrollToBottom();
      const lastChild = this.messagesEl.lastElementChild as HTMLElement;
      return lastChild ?? this.messagesEl;
    }

    // Render images above message bubble for user messages
    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      this.renderMessageImages(this.messagesEl, msg.images);
    }

    // Skip empty bubble for image-only messages
    if (msg.role === 'user') {
      const textToShow = msg.displayContent ?? msg.content;
      if (!textToShow) {
        this.ensureTodoPanelAtBottom();
        this.scrollToBottom();
        const lastChild = this.messagesEl.lastElementChild as HTMLElement;
        return lastChild ?? this.messagesEl;
      }
    }

    const msgEl = this.messagesEl.createDiv({
      cls: `ocop-message ocop-message-${msg.role}`,
    });

    const contentEl = msgEl.createDiv({ cls: 'ocop-message-content' });

    if (msg.role === 'assistant') {
      this.createCopyButton(msgEl, msg);
    }

    if (msg.role === 'user') {
      const textToShow = msg.displayContent ?? msg.content;
      if (textToShow) {
        const textEl = contentEl.createDiv({ cls: 'ocop-text-block' });
        void this.renderContent(textEl, textToShow).then(() => markMentions(textEl));
      }
    }

    this.ensureTodoPanelAtBottom();
    this.scrollToBottom();
    return msgEl;
  }

  // ============================================
  // Stored Message Rendering (Batch/Replay)
  // ============================================

  /**
   * Renders all messages for conversation load/switch.
   * @param messages Array of messages to render
   * @param getGreeting Function to get greeting text
   * @returns The newly created welcome element
   */
  renderMessages(
    messages: ChatMessage[],
    getGreeting: () => string
  ): HTMLElement {
    const existingTodoPanel = this.messagesEl.querySelector('.ocop-todo-panel') as HTMLElement | null;
    this.messagesEl.empty();

    const newWelcomeEl = this.createWelcomeElement(getGreeting());

    this.questionActions?.reset(messages);
    for (const msg of messages) {
      this.renderStoredMessage(msg);
    }
    void this.questionActions?.refresh();

    this.ensureTodoPanelAtBottom(existingTodoPanel);
    this.scrollToBottom();
    return newWelcomeEl;
  }

  createWelcomeElement(greeting: string): HTMLElement {
    const welcomeEl = this.messagesEl.createDiv({ cls: 'ocop-welcome' });
    welcomeEl.createDiv({ cls: 'ocop-welcome-greeting', text: greeting });
    welcomeEl.createDiv({
      cls: 'ocop-welcome-subtitle',
      text: 'Your vault-aware pair programmer for note analysis, planning, and implementation work.',
    });

    welcomeEl.createDiv({
      cls: 'ocop-review-welcome',
      text: '지난번에 헷갈렸던 개념을 새 예시에 적용해 봐요. 한 문제를 풀면 답과 이유를 함께 확인해요.',
    });

    const suggestionsEl = welcomeEl.createDiv({ cls: 'ocop-welcome-suggestions' });
    for (const prompt of WELCOME_SUGGESTIONS) {
      const button = suggestionsEl.createEl('button', {
        cls: 'ocop-welcome-suggestion',
        text: prompt,
      });
      button.type = 'button';
    }

    return welcomeEl;
  }

  /**
   * Renders a persisted message from history.
   */
  renderStoredMessage(msg: ChatMessage): void {
    // Skip hidden messages
    if (msg.hidden) {
      return;
    }

    // Render images above bubble for user messages
    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      this.renderMessageImages(this.messagesEl, msg.images);
    }

    // Skip empty bubble for image-only messages
    if (msg.role === 'user') {
      const textToShow = msg.displayContent ?? msg.content;
      if (!textToShow) {
        return;
      }
    }

    const msgEl = this.messagesEl.createDiv({
      cls: `ocop-message ocop-message-${msg.role}`,
    });

    const contentEl = msgEl.createDiv({ cls: 'ocop-message-content' });

    if (msg.role === 'assistant') {
      this.createCopyButton(msgEl, msg);
    }

    if (msg.role === 'user') {
      const textToShow = msg.displayContent ?? msg.content;
      if (textToShow) {
        const textEl = contentEl.createDiv({ cls: 'ocop-text-block' });
        void this.renderContent(textEl, textToShow);
      }
    } else if (msg.role === 'assistant') {
      this.renderAssistantContent(msg, contentEl);
    }
  }

  /**
   * Renders assistant message content (content blocks or fallback).
   */
  private renderAssistantContent(msg: ChatMessage, contentEl: HTMLElement): void {
    // Conversations saved while codex glued its blocks together carry the run-on text
    // AND `quizQuestion: undefined` — the metadata is only ever parsed once, at stream
    // end. `null` marks a failed partial Quiz response and prevents replay from turning
    // its unfinished text into an answer target. Normalising is display-only.
    let recoveredQuizQuestion: QuizQuestionMeta | undefined;
    const displayText = (raw: string): string => {
      const normalized = normalizeQuizMarkdown(raw);
      if (msg.quizQuestion === undefined && !recoveredQuizQuestion) {
        recoveredQuizQuestion = parseQuizQuestionMeta(normalized);
      }
      return displaySocraticText(normalized);
    };

    if (msg.contentBlocks && msg.contentBlocks.length > 0) {
      for (const block of msg.contentBlocks) {
        if (block.type === 'thinking') {
          renderStoredThinkingBlock(
            contentEl,
            block.content,
            block.durationSeconds,
            (el, md) => this.renderContent(el, md)
          );
        } else if (block.type === 'text') {
          const textEl = contentEl.createDiv({ cls: 'ocop-text-block' });
          void this.renderContent(textEl, displayText(block.content));
        } else if (block.type === 'tool_use') {
          const toolCall = msg.toolCalls?.find(tc => tc.id === block.toolId);
          if (toolCall) {
            this.renderToolCall(contentEl, toolCall);
          }
        } else if (block.type === 'subagent') {
          const subagent = msg.subagents?.find(s => s.id === block.subagentId);
          if (subagent) {
            const mode = block.mode || subagent.mode || 'sync';
            if (mode === 'async') {
              renderStoredAsyncSubagent(contentEl, subagent);
            } else {
              renderStoredSubagent(contentEl, subagent);
            }
          }
        }
      }
    } else {
      // Fallback for old conversations without contentBlocks
      if (msg.content) {
        const textEl = contentEl.createDiv({ cls: 'ocop-text-block' });
        void this.renderContent(textEl, displayText(msg.content));
      }
      if (msg.toolCalls) {
        for (const toolCall of msg.toolCalls) {
          this.renderToolCall(contentEl, toolCall);
        }
      }
    }

    this.questionActions?.attach(contentEl, msg);
    const quizQuestion = msg.quizQuestion ?? recoveredQuizQuestion;
    if (quizQuestion) {
      this.renderQuizAnswerActions(contentEl, quizQuestion);
    }
    if (msg.quizReviewAvailable) {
      renderQuizReviewButton(contentEl, msg.id);
    }
    if (msg.editReview && msg.editReview.status !== 'awaiting') {
      renderEditReviewCard(contentEl, msg.editReview, { app: this.app, ...this.editReviewHandlers });
    }
    renderLearningRecordActions(contentEl, msg, this.reviews);
  }

  private renderQuizAnswerActions(contentEl: HTMLElement, quizQuestion: NonNullable<ChatMessage['quizQuestion']>): void {
    this.renderQuizAnswerControls(contentEl, quizQuestion);
    this.renderQuizQuickActions(contentEl);
  }

  /**
   * The 힌트 / 모르겠어요 row, mirroring the live panel's (QuizAnswerPanel §8.2).
   * These are inert DOM: the click is caught by the container delegation in
   * ObsidianCopilotView, which is where the two classes below are read.
   */
  private renderQuizQuickActions(contentEl: HTMLElement): void {
    const rowEl = contentEl.createDiv({ cls: 'ocop-quiz-quick-actions' });
    const hintBtn = rowEl.createEl('button', {
      cls: 'ocop-quiz-quick-action-btn ocop-quiz-hint-btn',
      text: '💡 힌트',
    });
    hintBtn.type = 'button';
    const stuckBtn = rowEl.createEl('button', {
      cls: 'ocop-quiz-quick-action-btn ocop-quiz-stuck-btn',
      text: '🙋 모르겠어요',
      attr: { 'aria-label': '모르겠어요. 정답과 핵심 개념 확인하기' },
    });
    stuckBtn.type = 'button';
  }

  private renderQuizAnswerControls(contentEl: HTMLElement, quizQuestion: NonNullable<ChatMessage['quizQuestion']>): void {
    // Progress bar
    const progressWrapper = contentEl.createDiv({ cls: 'ocop-quiz-progress-wrapper' });
    const progressEl = progressWrapper.createDiv({ cls: 'ocop-quiz-progress' });
    const fillPct = Math.round((quizQuestion.current / quizQuestion.total) * 100);
    progressEl.createDiv({ cls: 'ocop-quiz-progress-fill', attr: { style: `width: ${fillPct}%` } });
    progressWrapper.createSpan({ cls: 'ocop-quiz-progress-label', text: `${quizQuestion.current} / ${quizQuestion.total}번` });

    const actionsEl = contentEl.createDiv({ cls: 'ocop-quiz-actions' });

    // Free-text questions: show input field in stored messages
    if (quizQuestion.freeText) {
      const input = actionsEl.createEl('input', {
        cls: 'ocop-quiz-answer-freetext-input',
        attr: { type: 'text', placeholder: '답변을 입력하세요', 'data-freetext-input': 'true' },
      });
      const submitBtn = actionsEl.createEl('button', {
        cls: 'ocop-quiz-submit-btn',
        text: '제출',
        attr: { 'data-answer-submit': 'true' },
      });
      submitBtn.type = 'button';
      submitBtn.addEventListener('click', () => {
        const value = input.value.trim();
        if (value) {
          submitBtn.setAttribute('data-answer-value', value);
        }
      });
      input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const value = input.value.trim();
          if (value) {
            submitBtn.setAttribute('data-answer-value', value);
            submitBtn.click();
          }
        }
      });
      return;
    }

    const selected = new Set<string>();
    let submitBtn: HTMLButtonElement | null = null;

    if (quizQuestion.multiSelect) {
      submitBtn = actionsEl.createEl('button', {
        cls: 'ocop-quiz-submit-btn',
        text: '선택 제출',
        attr: { 'data-answer-submit': 'true' },
      });
      submitBtn.type = 'button';
      submitBtn.disabled = true;
      submitBtn.addEventListener('click', () => {
        submitBtn?.setAttribute('data-answer-value', Array.from(selected).sort().join(','));
      });
    }

    for (const option of quizQuestion.options) {
      const button = actionsEl.createEl('button', {
        cls: 'ocop-quiz-answer-btn',
        text: `${option.label}. ${option.text}`,
        attr: {
          'data-answer-label': option.label,
          'data-answer-text': option.text,
          'data-multi-select': quizQuestion.multiSelect ? 'true' : 'false',
        },
      });
      button.type = 'button';
      if (quizQuestion.multiSelect) {
        button.addEventListener('click', () => {
          if (selected.has(option.label)) {
            selected.delete(option.label);
            button.removeClass('is-selected');
          } else {
            selected.add(option.label);
            button.addClass('is-selected');
          }
          if (submitBtn) {
            submitBtn.disabled = selected.size === 0;
          }
        });
      }
    }
  }

  /**
   * Renders a tool call with special handling for Write/Edit, and AskUserQuestion.
   * TodoWrite is not rendered inline - it only shows in the bottom panel.
   */
  private renderToolCall(contentEl: HTMLElement, toolCall: ToolCallInfo): void {
    if (toolCall.name === TOOL_TODO_WRITE) {
      // TodoWrite is not rendered inline - only in bottom panel
      return;
    } else if (toolCall.name === TOOL_ASK_USER_QUESTION) {
      renderStoredAskUserQuestion(contentEl, toolCall);
    } else if (isWriteEditTool(toolCall.name)) {
      renderStoredWriteEdit(contentEl, toolCall);
    } else {
      renderStoredToolCall(contentEl, toolCall);
    }
  }

  // ============================================
  // Image Rendering
  // ============================================

  /**
   * Renders image attachments above a message.
   */
  renderMessageImages(containerEl: HTMLElement, images: ImageAttachment[]): void {
    const imagesEl = containerEl.createDiv({ cls: 'ocop-message-images' });

    for (const image of images) {
      const imageWrapper = imagesEl.createDiv({ cls: 'ocop-message-image' });
      const imgEl = imageWrapper.createEl('img', {
        attr: {
          alt: image.name,
        },
      });

      void this.setImageSrc(imgEl, image);

      // Click to view full size
      imgEl.addEventListener('click', () => {
        void this.showFullImage(image);
      });
    }
  }

  /**
   * Shows full-size image in modal overlay.
   */
  async showFullImage(image: ImageAttachment): Promise<void> {
    const dataUri = getImageAttachmentDataUri(this.app, image);
    if (!dataUri) return;

    const overlay = document.body.createDiv({ cls: 'ocop-image-modal-overlay' });
    const modal = overlay.createDiv({ cls: 'ocop-image-modal' });

    modal.createEl('img', {
      attr: {
        src: dataUri,
        alt: image.name,
      },
    });

    const closeBtn = modal.createDiv({ cls: 'ocop-image-modal-close' });
    closeBtn.setText('\u00D7');

    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
      }
    };

    const close = () => {
      document.removeEventListener('keydown', handleEsc);
      overlay.remove();
    };

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    document.addEventListener('keydown', handleEsc);
  }

  /**
   * Sets image src from attachment data.
   */
  async setImageSrc(imgEl: HTMLImageElement, image: ImageAttachment): Promise<void> {
    const dataUri = getImageAttachmentDataUri(this.app, image);
    if (dataUri) {
      imgEl.setAttribute('src', dataUri);
    } else {
      imgEl.setAttribute('alt', `${image.name} (missing)`);
    }
  }

  // ============================================
  // Content Rendering
  // ============================================

  /**
   * Renders markdown content with code block enhancements.
   */
  async renderContent(el: HTMLElement, markdown: string): Promise<void> {
    el.empty();
    await MarkdownRenderer.renderMarkdown(markdown, el, '', this.component);

    // Wrap pre elements and move buttons outside scroll area
    el.querySelectorAll('pre').forEach((pre) => {
      // Skip if already wrapped
      if (pre.parentElement?.classList.contains('ocop-code-wrapper')) return;

      // Create wrapper
      const wrapper = createEl('div', { cls: 'ocop-code-wrapper' });
      pre.parentElement?.insertBefore(wrapper, pre);
      wrapper.appendChild(pre);

      // Check for language class and add label
      const code = pre.querySelector('code[class*="language-"]');
      if (code) {
        const match = code.className.match(/language-(\w+)/);
        if (match) {
          wrapper.classList.add('has-language');
          const label = createEl('span', {
            cls: 'ocop-code-lang-label',
            text: match[1],
          });
          wrapper.appendChild(label);
          label.addEventListener('click', async () => {
            await navigator.clipboard.writeText(code.textContent || '');
            label.setText('copied!');
            setTimeout(() => label.setText(match[1]), 1500);
          });
        }
      }

      // Move Obsidian's copy button outside pre into wrapper
      const copyBtn = pre.querySelector('.copy-code-button');
      if (copyBtn) {
        wrapper.appendChild(copyBtn);
      }
    });

    // Process file paths to make them clickable links
    processFileLinks(this.app, el);
  }

  // ============================================
  // Utilities
  // ============================================

  /** Creates a copy button for assistant messages. */
  private createCopyButton(msgEl: HTMLElement, msg: ChatMessage): void {
    const btn = msgEl.createEl('button', {
      cls: 'ocop-msg-copy-btn',
      attr: { 'aria-label': 'Copy message', type: 'button' },
    });
    setIcon(btn, 'copy');
    btn.addEventListener('click', () => {
      void navigator.clipboard.writeText(msg.content).then(() => {
        setIcon(btn, 'check');
        btn.classList.add('is-copied');
        setTimeout(() => {
          setIcon(btn, 'copy');
          btn.classList.remove('is-copied');
        }, 1500);
      });
    });
  }

  /** Scrolls messages container to bottom. */
  scrollToBottom(): void {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  /** Scrolls to bottom if already near bottom (within threshold). */
  scrollToBottomIfNeeded(threshold = 100): void {
    const { scrollTop, scrollHeight, clientHeight } = this.messagesEl;
    const isNearBottom = scrollHeight - scrollTop - clientHeight < threshold;
    if (isNearBottom) {
      requestAnimationFrame(() => {
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      });
    }
  }

  /** Keeps the persistent todo panel pinned to the bottom of the messages container. */
  private ensureTodoPanelAtBottom(panelEl?: HTMLElement | null): void {
    const todoPanel = panelEl ?? (this.messagesEl.querySelector('.ocop-todo-panel') as HTMLElement | null);
    if (todoPanel) {
      this.messagesEl.appendChild(todoPanel);
    }
  }
}
