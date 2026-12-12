import type { TAbstractFile, WorkspaceLeaf } from 'obsidian';
import { ItemView, Notice, setIcon } from 'obsidian';

import { SlashCommandManager } from '../../core/commands';
import { isQuestionBankPath } from '../../core/learning/questionBank';
import { type ProviderId, PROVIDERS,resolveProviderCliPath } from '../../core/providers/providerRegistry';
import { connectionLabel } from '../../core/setup/providerConnection';
import type { CopilotModel, PermissionMode, ThinkingBudget } from '../../core/types';
import {
  COPILOT_MODELS,
  DEFAULT_THINKING_BUDGET,
  VIEW_TYPE_OBSIDIAN_COPILOT,
} from '../../core/types';
import type ObsidianCopilotPlugin from '../../main';
import {
  cleanupThinkingBlock,
  type ContextUsageMeter,
  createInputToolbar,
  type ExternalContextSelector,
  FileContextManager,
  ImageContextManager,
  type InstructionModeManager,
  InstructionModeManager as InstructionModeManagerClass,
  type LearningSetupMode,
  type ModelSelector,
  type PermissionToggle,
  QUIZ_STUCK_ANSWER,
  SlashCommandDropdown,
  SocraticBanner,
  type ThinkingBudgetSelector,
  TodoPanel,
  toToolbarSettings,
  type WebSearchToggle,
} from '../../ui';
import { MentionHighlighter } from '../../ui/components/MentionHighlighter';
import { BlanketWriteConsentModal } from '../../ui/modals';
import { getVaultPath } from '../../utils/path';
import { LOGO_SVG, PROVIDER_MARKS } from './constants';
import {
  ConversationController,
  InputController,
  NavigationController,
  SelectionController,
  StreamController,
} from './controllers';
import { LearningRecordController } from './controllers/LearningRecordController';
import { MessageRenderer } from './rendering';
import { QuestionBankActions } from './rendering/QuestionBankActions';
import { StudyReviewCard } from './rendering/StudyReviewCard';
import { AsyncSubagentManager } from './services/AsyncSubagentManager';
import { InstructionRefineService } from './services/InstructionRefineService';
import { TitleGenerationService } from './services/TitleGenerationService';
import { ChatState } from './state';

/** Keep the toolbar launcher on the same slash setup path used by typed commands. */
export async function dispatchLearningSetup(
  inputController: Pick<InputController, 'sendMessage'> | null,
  mode: LearningSetupMode,
): Promise<void> {
  await inputController?.sendMessage({ content: `/${mode}` });
}

export class ObsidianCopilotView extends ItemView {
  private plugin: ObsidianCopilotPlugin;
  public readonly state: ChatState;

  private selectionController: SelectionController | null = null;
  private conversationController: ConversationController | null = null;
  private streamController: StreamController | null = null;
  private inputController: InputController | null = null;
  private learningRecordController: LearningRecordController;
  private navigationController: NavigationController | null = null;

  private renderer: MessageRenderer | null = null;

  private asyncSubagentManager: AsyncSubagentManager;
  private instructionRefineService: InstructionRefineService | null = null;
  private titleGenerationService: TitleGenerationService | null = null;

  private messagesEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;

  /** Put text in the chat box for the student to read and send (never sends it). */
  prefillInput(text: string): void {
    if (!this.inputEl) return;
    this.inputEl.value = text;
    this.inputEl.dispatchEvent(new Event('input'));
    this.inputEl.focus();
  }
  private inputWrapper: HTMLElement | null = null;
  private mentionHighlighter: MentionHighlighter | null = null;
  private historyDropdown: HTMLElement | null = null;
  private welcomeEl: HTMLElement | null = null;
  private selectionIndicatorEl: HTMLElement | null = null;

  public fileContextManager: FileContextManager | null = null;
  private imageContextManager: ImageContextManager | null = null;
  private modelSelector: ModelSelector | null = null;
  private thinkingBudgetSelector: ThinkingBudgetSelector | null = null;
  private externalContextSelector: ExternalContextSelector | null = null;
  private webSearchToggle: WebSearchToggle | null = null;
  private permissionToggle: PermissionToggle | null = null;
  /** Filled by `createProviderSelector` with a `refresh` callback; see that call site. */
  private providerSelectorHandle: { refresh?: () => void } = {};
  private slashCommandManager: SlashCommandManager | null = null;
  private slashCommandDropdown: SlashCommandDropdown | null = null;
  private instructionModeManager: InstructionModeManager | null = null;
  private contextUsageMeter: ContextUsageMeter | null = null;
  private socraticBanner: SocraticBanner | null = null;
  private todoPanel: TodoPanel | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: ObsidianCopilotPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.learningRecordController = new LearningRecordController(plugin);
    this.state = new ChatState({
      onUsageChanged: (usage) => {
        this.contextUsageMeter?.update(usage);
      },
      onTodosChanged: (todos) => this.todoPanel?.updateTodos(todos),
    });
    this.asyncSubagentManager = new AsyncSubagentManager(
      (subagent) => this.streamController?.onAsyncSubagentStateChange(subagent)
    );
  }

  getViewType(): string {
    return VIEW_TYPE_OBSIDIAN_COPILOT;
  }

  getDisplayText(): string {
    return 'Obsidian AI Tutor';
  }

  getIcon(): string {
    return 'bot';
  }

  async onOpen() {
    this.plugin.resetPermissionAuthority();
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass('ocop-container');

    const header = container.createDiv({ cls: 'ocop-header' });
    this.buildHeader(header);
    const reviews = new StudyReviewCard(
      container.createDiv({ cls: 'ocop-study-review' }), this.plugin.storage,
      async item => await this.inputController?.startMinuteReview(item) ?? false,
    );

    this.socraticBanner = new SocraticBanner();
    this.socraticBanner.mount(container);

    this.messagesEl = container.createDiv({ cls: 'ocop-messages' });
    this.welcomeEl = this.messagesEl.createDiv({ cls: 'ocop-welcome' });

    this.todoPanel = new TodoPanel();
    this.todoPanel.mount(this.messagesEl);

    const inputContainerEl = container.createDiv({ cls: 'ocop-input-container' });
    this.buildInputArea(inputContainerEl);

    const questions = new QuestionBankActions(this.plugin.app, this.state, () => this.plugin.settings.questionBankFolder);
    this.renderer = new MessageRenderer(this.plugin.app, this, this.messagesEl, questions, reviews);

    this.initializeControllers();
    this.wireEventHandlers();
    this.renderer.setEditReviewHandlers({
      onChange: () => { void this.conversationController?.save(); },
      resend: (request) => { void this.inputController?.sendMessage({ content: request }); },
      isBusy: () => this.state.isStreaming,
    });

    this.selectionController?.start();

    await this.conversationController?.createNew();
    this.registerEvent(this.plugin.app.workspace.on('active-leaf-change', leaf => {
      if (leaf === this.leaf) reviews.checkDay();
    }));
    this.registerDomEvent(window, 'focus', () => reviews.checkDay());
    this.registerInterval(window.setInterval(() => reviews.checkDay(), 60000));
    await reviews.refresh();
  }

  async onClose() {
    this.mentionHighlighter?.destroy();
    this.mentionHighlighter = null;
    this.selectionController?.stop();
    this.selectionController?.clear();
    this.navigationController?.dispose();

    cleanupThinkingBlock(this.state.currentThinkingState);
    this.state.currentThinkingState = null;


    this.fileContextManager?.destroy();
    this.slashCommandDropdown?.destroy();
    this.slashCommandDropdown = null;
    this.slashCommandManager = null;
    this.instructionModeManager?.destroy();
    this.instructionModeManager = null;
    this.instructionRefineService?.cancel();
    this.instructionRefineService = null;
    this.titleGenerationService?.cancel();
    this.titleGenerationService = null;
    this.todoPanel?.destroy();
    this.todoPanel = null;

    this.asyncSubagentManager.orphanAllActive();
    this.state.asyncSubagentStates.clear();

    await this.conversationController?.save();
  }

  private buildHeader(header: HTMLElement) {
    const titleContainer = header.createDiv({ cls: 'ocop-title' });
    const logoEl = titleContainer.createSpan({ cls: 'ocop-logo' });
    logoEl.innerHTML = LOGO_SVG;
    titleContainer.createEl('h4', { text: 'Obsidian AI Tutor' });

    const headerActions = header.createDiv({ cls: 'ocop-header-actions' });

    const historyContainer = headerActions.createDiv({ cls: 'ocop-history-container' });
    const trigger = historyContainer.createDiv({ cls: 'ocop-header-btn' });
    setIcon(trigger, 'history');
    trigger.setAttribute('aria-label', 'Chat history');

    this.historyDropdown = historyContainer.createDiv({ cls: 'ocop-history-menu' });

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      this.conversationController?.toggleHistoryDropdown();
    });

    const newBtn = headerActions.createDiv({ cls: 'ocop-header-btn' });
    setIcon(newBtn, 'plus');
    newBtn.setAttribute('aria-label', 'New conversation');
    newBtn.addEventListener('click', () => this.conversationController?.createNew());
  }

  private buildInputArea(inputContainerEl: HTMLElement) {
    // Chips row: file chips (left) + quiz/learning buttons (right) — above the textarea border
    const chipsRowEl = inputContainerEl.createDiv({ cls: 'ocop-chips-row' });
    const learningGroupEl = chipsRowEl.createDiv({ cls: 'ocop-learning-group' });

    this.inputWrapper = inputContainerEl.createDiv({ cls: 'ocop-input-wrapper' });

    this.selectionIndicatorEl = this.inputWrapper.createDiv({ cls: 'ocop-selection-indicator' });
    this.selectionIndicatorEl.style.display = 'none';

    this.inputEl = this.inputWrapper.createEl('textarea', {
      cls: 'ocop-input',
      attr: {
        placeholder: '이 노트나 첨부한 파일에 대해 물어보세요…',
        rows: '3',
      },
    });

    // Paints @-mention highlights behind the textarea so a registered mention
    // is visually distinct from the same characters merely typed.
    this.mentionHighlighter = new MentionHighlighter(this.inputWrapper, this.inputEl);

    this.fileContextManager = new FileContextManager(
      this.plugin.app,
      chipsRowEl,
      this.inputEl,
      {
        getExcludedTags: () => this.plugin.settings.excludedTags,
        getQuestionBankFolder: () => this.plugin.settings.questionBankFolder,
        onChipsChanged: () => this.renderer?.scrollToBottomIfNeeded(),
        getExternalContexts: () => this.externalContextSelector?.getExternalContexts() || [],
      }
    );

    this.imageContextManager = new ImageContextManager(
      this.plugin.app,
      chipsRowEl,
      this.inputEl,
      {
        onImagesChanged: () => this.renderer?.scrollToBottomIfNeeded(),
        onVaultRefsDropped: (refs) => this.attachDroppedRefs(refs),
      }
    );

    const vaultPath = getVaultPath(this.plugin.app);
    if (vaultPath) {
      this.slashCommandManager = new SlashCommandManager(this.plugin.app, vaultPath);
      this.slashCommandManager.setCommands(this.plugin.settings.slashCommands);

      this.slashCommandDropdown = new SlashCommandDropdown(
        inputContainerEl,
        this.inputEl,
        {
          onSelect: () => {},
          onHide: () => {},
          getCommands: () => this.plugin.settings.slashCommands,
        }
      );
    }

    this.instructionRefineService = new InstructionRefineService(this.plugin);
    this.titleGenerationService = new TitleGenerationService(this.plugin);
    this.instructionModeManager = new InstructionModeManagerClass(
      this.inputEl,
      {
        onSubmit: async (rawInstruction) => {
          await this.inputController?.handleInstructionSubmit(rawInstruction);
        },
        getInputWrapper: () => this.inputWrapper,
      }
    );

    const launchLearningSetup = async (initialMode: LearningSetupMode) => {
      await dispatchLearningSetup(this.inputController, initialMode);
    };

    const inputToolbar = this.inputWrapper.createDiv({ cls: 'ocop-input-toolbar' });
    const toolbarComponents = createInputToolbar(inputToolbar, learningGroupEl, {
      getSettings: () => toToolbarSettings(this.plugin.settings),
      getEnvironmentVariables: () => this.plugin.getActiveEnvironmentVariables(),
      isBashExpansionInFlight: () => this.plugin.isBashExpansionInFlight(),
      getCapturedPermissionMode: () => this.plugin.getCapturedPermissionMode(),
      getPermissionAuthorityEpoch: () => this.plugin.getPermissionAuthorityEpoch(),
      confirmBlanketWrite: async (provider, authorityEpoch) => {
        const accepted = await new Promise<boolean>((resolve) => {
          new BlanketWriteConsentModal(this.app, provider, resolve).open();
        });
        if (!accepted) return false;
        // The modal await can straddle a write-capable region starting elsewhere (e.g. an
        // inline-edit bash expansion) and finishing before the student answers. Recording
        // the acknowledgment now would silently flip `resolveEffectivePermissionMode` for
        // this provider from 'ask' to 'agent' out from under that already-running work, even
        // though nothing here touches `permissionMode` itself. Re-check right before the
        // write, not just at the top of the flow that led here.
        if (this.plugin.isBashExpansionInFlight()) {
          new Notice('실행 중인 작업이 끝날 때까지 모드를 바꿀 수 없습니다.');
          return false;
        }
        if (this.plugin.getPermissionAuthorityEpoch() !== authorityEpoch
          || this.plugin.settings.selectedProvider !== provider) return false;
        const acknowledged = new Set(this.plugin.settings.blanketWriteAcknowledged ?? []);
        acknowledged.add(provider);
        this.plugin.settings.blanketWriteAcknowledged = [...acknowledged];
        // Accepting this dialog for agy is the unsafe-mode consent; the advanced setting
        // remains the place to turn it back off. Persisted by the mode change's save.
        if (provider === 'agy') this.plugin.settings.allowUnsafeAgyAgent = true;
        return true;
      },
      onModelChange: async (model: CopilotModel) => {
        this.plugin.settings.model = model;
        const isDefaultModel = COPILOT_MODELS.find((m) => m.value === model);
        if (isDefaultModel) {
          this.plugin.settings.thinkingBudget = DEFAULT_THINKING_BUDGET[model];
        }
        await this.plugin.saveSettings();
        this.thinkingBudgetSelector?.updateDisplay();
        this.modelSelector?.updateDisplay();
        this.modelSelector?.renderOptions();
      },
      onProviderModelChange: async (provider, model) => {
        this.plugin.settings.providerModels ??= {};
        this.plugin.settings.providerModels[provider] = model.trim();
        await this.plugin.saveSettings();
        this.modelSelector?.updateDisplay();
        this.modelSelector?.renderOptions();
      },
      onProviderEffortChange: async (provider, effort) => {
        this.plugin.settings.providerEfforts ??= {};
        // An empty choice clears the override so the CLI falls back to its own default.
        if (effort.trim()) this.plugin.settings.providerEfforts[provider] = effort.trim();
        else delete this.plugin.settings.providerEfforts[provider];
        await this.plugin.saveSettings();
        this.modelSelector?.updateDisplay();
        this.modelSelector?.renderOptions();
      },
      getNativeProviderModels: (provider) => this.plugin.agentService.listNativeProviderModels(provider),
      onThinkingBudgetChange: async (budget: ThinkingBudget) => {
        this.plugin.settings.thinkingBudget = budget;
        await this.plugin.saveSettings();
      },
      onPermissionModeChange: async (mode: PermissionMode) => {
        if (mode === 'ask') this.plugin.returnToAsk();
        else this.plugin.settings.permissionMode = mode;
        await this.plugin.saveSettings();
      },
      onOpenLearning: () => launchLearningSetup('quiz'),
    });

    this.buildProviderSelector(toolbarComponents.primaryToolbarEl, () => {
      this.modelSelector?.updateDisplay();
      this.modelSelector?.renderOptions();
      this.thinkingBudgetSelector?.updateDisplay();
    });
    const sendButton = toolbarComponents.primaryToolbarEl.createEl('button', {
      cls: 'ocop-send-btn',
      attr: { type: 'button', 'aria-label': 'Send message', title: 'Send message' },
    });
    setIcon(sendButton, 'arrow-up');
    sendButton.addEventListener('click', () => {
      void this.inputController?.sendMessage();
    });
    this.modelSelector = toolbarComponents.modelSelector;
    this.thinkingBudgetSelector = toolbarComponents.thinkingBudgetSelector;
    this.contextUsageMeter = toolbarComponents.contextUsageMeter;
    this.externalContextSelector = toolbarComponents.externalContextSelector;
    this.webSearchToggle = toolbarComponents.webSearchToggle;
    this.webSearchToggle.setEnabled(this.plugin.settings.enableWebSearch);
    this.permissionToggle = toolbarComponents.permissionToggle;

    // The agy web-search warning is a once-only popup on switching to agy
    // (main.ts maybeShowAgyWebSearchNotice), not a line in this toolbar.

    this.externalContextSelector.setOnChange(() => {
      this.fileContextManager?.preScanExternalContexts();
    });
  }

  private buildProviderSelector(toolbar: HTMLElement, onProviderChange?: () => void) {
    createProviderSelector(toolbar, this.plugin, onProviderChange, (handler) => {
      this.registerDomEvent(document, 'click', handler);
    }, this.providerSelectorHandle);
  }

  private initializeControllers() {
    this.selectionController = new SelectionController(
      this.plugin.app,
      this.selectionIndicatorEl!,
      this.inputEl!
    );

    this.streamController = new StreamController({
      plugin: this.plugin,
      state: this.state,
      renderer: this.renderer!,
      asyncSubagentManager: this.asyncSubagentManager,
      getMessagesEl: () => this.messagesEl!,
      getFileContextManager: () => this.fileContextManager,
      updateQueueIndicator: () => this.inputController?.updateQueueIndicator(),
    });

    this.conversationController = new ConversationController(
      {
        plugin: this.plugin,
        state: this.state,
        renderer: this.renderer!,
        asyncSubagentManager: this.asyncSubagentManager,
        getHistoryDropdown: () => this.historyDropdown,
        getWelcomeEl: () => this.welcomeEl,
        setWelcomeEl: (el) => {
          this.welcomeEl = el;
        },
        getMessagesEl: () => this.messagesEl!,
        getInputEl: () => this.inputEl!,
        getFileContextManager: () => this.fileContextManager,
        getImageContextManager: () => this.imageContextManager,
        getExternalContextSelector: () => this.externalContextSelector,
        clearQueuedMessage: () => this.inputController?.discardQueuedInput(),
        getTitleGenerationService: () => this.titleGenerationService,
        getTodoPanel: () => this.todoPanel,
      },
      {
        onNewConversation: () => {
          this.renderer?.questionActions?.reset();
          this.socraticBanner?.hide();
        },
      }
    );

    this.inputController = new InputController({
      plugin: this.plugin,
      state: this.state,
      renderer: this.renderer!,
      streamController: this.streamController,
      selectionController: this.selectionController,
      conversationController: this.conversationController,
      getInputEl: () => this.inputEl!,
      getWelcomeEl: () => this.welcomeEl,
      getMessagesEl: () => this.messagesEl!,
      getFileContextManager: () => this.fileContextManager,
      getImageContextManager: () => this.imageContextManager,
      getSlashCommandManager: () => this.slashCommandManager,
      getExternalContextSelector: () => this.externalContextSelector,
      getWebSearchToggle: () => this.webSearchToggle,
      getInstructionModeManager: () => this.instructionModeManager,
      getInstructionRefineService: () => this.instructionRefineService,
      getTitleGenerationService: () => this.titleGenerationService,
      getComponent: () => this,
      setBashExpansionActive: (active) => this.plugin.setBashExpansionActive(active),
      showSocraticBanner: (scopeLabel, focusText, onHint, onStuck) => {
        this.socraticBanner?.show(scopeLabel, focusText, onHint, onStuck, this.state.socraticSession?.minuteReview);
      },
      hideSocraticBanner: () => {
        this.socraticBanner?.hide();
      },
      generateId: () => this.generateId(),
      resetContextMeter: () => this.contextUsageMeter?.update(null),
    });

    this.navigationController = new NavigationController({
      getMessagesEl: () => this.messagesEl!,
      getInputEl: () => this.inputEl!,
      getSettings: () => this.plugin.settings.keyboardNavigation,
      isStreaming: () => this.state.isStreaming,
      shouldSkipEscapeHandling: () => {
        if (this.instructionModeManager?.isActive()) return true;
        if (this.slashCommandDropdown?.isVisible()) return true;
        if (this.fileContextManager?.isMentionDropdownVisible()) return true;
        return false;
      },
    });
    this.navigationController.initialize();
  }

  private wireEventHandlers() {
    // Keep this view's state and button in step with an acknowledged snapshot write; without
    // it a later save of the chat would overwrite the pending/saved reference.
    if (typeof this.plugin.onLearningSnapshotCommitted === 'function') {
      this.register(this.plugin.onLearningSnapshotCommitted((conversationId, messageId, snapshot) => {
        if (this.state.currentConversationId !== conversationId) return;
        const message = this.state.messages.find((m) => m.id === messageId);
        if (message) message.learningSnapshot = snapshot;
        const buttons = this.containerEl.querySelectorAll?.<HTMLButtonElement>('.ocop-learning-record-save-btn');
        buttons?.forEach((button) => {
          if (button.dataset.messageId !== messageId) return;
          button.textContent = snapshot.saved ? '저장한 학습 기록 열기' : '[학습 기록 저장]';
          const hint = button.nextElementSibling;
          if (hint) hint.textContent = snapshot.saved ? snapshot.saved.path : '저장 위치를 미리 보여 드리고, 허락하셔야만 저장합니다.';
        });
      }));
    }

    this.registerDomEvent(document, 'click', () => {
      this.historyDropdown?.removeClass('visible');
    });

    this.registerDomEvent(this.containerEl, 'click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.ocop-selection-indicator')) {
        this.selectionController?.clear();
      }
    });

    this.registerDomEvent(this.containerEl, 'click', (event) => {
      const target = event.target as HTMLElement | null;
      const suggestion = target?.closest('.ocop-welcome-suggestion') as HTMLButtonElement | null;
      if (!suggestion || !this.inputEl) {
        return;
      }

      const prompt = suggestion.dataset.prompt?.trim() || suggestion.textContent?.trim();
      if (!prompt) {
        return;
      }

      this.inputEl.value = prompt;
      this.inputEl.dispatchEvent(new Event('input'));
      this.inputEl.focus();
      this.inputEl.setSelectionRange(prompt.length, prompt.length);
    });

    this.registerDomEvent(this.containerEl, 'click', (event) => {
      const target = event.target as HTMLElement | null;
      const answerBtn = target?.closest('.ocop-quiz-answer-btn') as HTMLButtonElement | null;
      if (answerBtn && this.inputController) {
        const isMultiSelect = answerBtn.dataset.multiSelect === 'true';
        if (!isMultiSelect) {
          const answer = answerBtn.dataset.answerLabel || answerBtn.textContent || '';
          if (answer) {
            void this.inputController.sendMessage({ content: answer });
          }
        }
        return;
      }

      const submitBtn = target?.closest('.ocop-quiz-submit-btn') as HTMLButtonElement | null;
      if (submitBtn && this.inputController) {
        const answerValue = submitBtn.getAttribute('data-answer-value') || '';
        if (answerValue) {
          void this.inputController.sendMessage({ content: answerValue });
        }
        return;
      }

      const recordSave = resolveLearningRecordSave(target);
      if (recordSave) {
        const conversationId = this.state.currentConversationId;
        if (conversationId) {
          recordSave.button.disabled = true;
          void this.learningRecordController.openSave(conversationId, recordSave.messageId)
            .catch((error: unknown) => console.error('[ObsidianCopilot] Learning record save failed:', error))
            .finally(() => { recordSave.button.disabled = false; });
        }
        return;
      }

      const storedQuizControl = resolveStoredQuizControl(target);
      if (storedQuizControl && this.inputController) {
        if (storedQuizControl.kind === 'hint') {
          this.inputController.requestQuizHint();
        } else if (storedQuizControl.kind === 'review') {
          const button = target?.closest('.ocop-quiz-review-btn') as HTMLButtonElement | null;
          if (button) button.disabled = true;
          void this.inputController.startQuizReview(storedQuizControl.messageId).then((started) => {
            // `started` is false only for a retryable refusal or failure.
            if (button) button.disabled = started;
          }, (error: unknown) => {
            console.error('[ObsidianCopilot] Quiz review failed:', error);
            if (button) button.disabled = false;
          });
        } else {
          void this.inputController.sendMessage({ content: storedQuizControl.content });
        }
      }
    });

    this.registerDomEvent(document, 'keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.state.isStreaming) {
        e.preventDefault();
        this.inputController?.cancelStreaming();
      }
    });

    let refreshTimer: ReturnType<typeof setTimeout>;
    const onFileChange = (file: TAbstractFile, oldPath?: string) => {
      this.fileContextManager?.markFilesCacheDirty();
      const folder = this.plugin.settings.questionBankFolder;
      if (isQuestionBankPath(file.path, folder) || (oldPath && isQuestionBankPath(oldPath, folder))) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => void this.renderer?.questionActions?.refresh(), 150);
      }
    };
    this.register(() => clearTimeout(refreshTimer));
    this.registerEvent(this.plugin.app.vault.on('create', onFileChange));
    this.registerEvent(this.plugin.app.vault.on('delete', onFileChange));
    this.registerEvent(this.plugin.app.vault.on('rename', onFileChange));
    this.registerEvent(this.plugin.app.vault.on('modify', onFileChange));

    this.registerEvent(
      this.plugin.app.workspace.on('file-open', (file) => {
        if (file) {
          this.fileContextManager?.handleFileOpen(file);
        }
      })
    );

    this.registerDomEvent(document, 'click', (e) => {
      if (!this.fileContextManager?.containsElement(e.target as Node) && e.target !== this.inputEl) {
        this.fileContextManager?.hideMentionDropdown();
      }
    });

    const inputEl = this.inputEl;
    if (!inputEl) return;

    this.registerDomEvent(inputEl, 'keydown', (e) => {
      if (this.instructionModeManager?.handleTriggerKey(e)) {
        return;
      }

      if (this.instructionModeManager?.handleKeydown(e)) {
        return;
      }

      if (this.slashCommandDropdown?.handleKeydown(e)) {
        return;
      }

      if (this.fileContextManager?.handleMentionKeydown(e)) {
        return;
      }

      if (e.key === 'Escape' && this.state.isStreaming) {
        e.preventDefault();
        this.inputController?.cancelStreaming();
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.inputController?.sendMessage();
      }
    });

    this.registerDomEvent(inputEl, 'input', () => {
      this.fileContextManager?.handleInputChange();
      this.instructionModeManager?.handleInputChange();
    });

    this.registerDomEvent(inputEl, 'focus', () => {
      this.selectionController?.showHighlight();
    });
  }

  /**
   * Turns what was dropped into context chips. A reference the vault cannot resolve is
   * reported rather than ignored — silently swallowing the drop is what made the old
   * behaviour read as "drag and drop does nothing".
   */
  private attachDroppedRefs(refs: string[]): void {
    const manager = this.fileContextManager;
    if (!manager) return;
    const unresolved: string[] = [];
    let attached = 0;
    for (const ref of refs) {
      const resolved = manager.resolveDroppedRef(ref);
      if (!resolved) { unresolved.push(ref); continue; }
      manager.attachFileFromCommand(resolved);
      attached += 1;
    }
    if (attached > 0) this.renderer?.scrollToBottomIfNeeded();
    if (unresolved.length > 0) {
      new Notice(`보관함에서 찾을 수 없는 파일입니다: ${unresolved.join(', ')}`, 5000);
    }
  }

  private generateId(): string {
    return `msg-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
  }

  /** Repaints the Ask/Agent toggle and the provider selector so both reflect the
   * plugin's current bash-expansion busy flag. Called by the plugin, which may be
   * reacting to a bash expansion that started outside this view (e.g. InlineEditModal). */
  refreshPermissionToggle(): void {
    this.permissionToggle?.updateDisplay();
    this.providerSelectorHandle.refresh?.();
  }
}

/**
 * Open the install/login wizard. Imported lazily so the settings tab and the
 * provider popover can both reach it without pulling the modal into startup.
 */
type ProviderSelectorPlugin = Pick<ObsidianCopilotPlugin, 'settings' | 'saveSettings' | 'app' | 'agentService' | 'providerConnections'> & {
  /** Optional so every existing test-constructed plugin stub keeps working unchanged;
   * absent reads as "not busy", matching `ToolbarCallbacks.isBashExpansionInFlight`. */
  isBashExpansionInFlight?: () => boolean;
  resetPermissionAuthority?: () => void;
};

async function openProviderSetupWizard(plugin: ProviderSelectorPlugin, target?: ProviderId): Promise<void> {
  try {
    const { SetupWizardModal } = await import('../../ui/modals/SetupWizardModal');
    new SetupWizardModal(plugin.app, plugin as ObsidianCopilotPlugin, target).open();
  } catch (err) {
    console.warn('[ObsidianCopilot] Setup wizard failed to open:', err);
  }
}

/** What a stored quiz message's 힌트 / 모르겠어요 button fires. */
export type StoredQuizControlAction =
  | { kind: 'hint' }
  | { kind: 'review'; messageId: string }
  | { kind: 'answer'; content: string };

/**
 * The stored-message quiz row draws those two buttons as plain DOM with no handlers of
 * their own, so this container delegation is the only thing behind them — draw them
 * without registering here and a stuck student gets two buttons that do nothing.
 * Both take the live panel's route: the same hint request, and the very same
 * QUIZ_STUCK_ANSWER text, so a replayed question behaves like a live one.
 * Exported to be tested without a DOM.
 */
export function resolveStoredQuizControl(target: Element | null): StoredQuizControlAction | null {
  const review = target?.closest('.ocop-quiz-review-btn') as HTMLElement | null;
  if (review) {
    const messageId = review.dataset.messageId;
    return messageId ? { kind: 'review', messageId } : null;
  }
  if (target?.closest('.ocop-quiz-hint-btn')) return { kind: 'hint' };
  if (target?.closest('.ocop-quiz-stuck-btn')) return { kind: 'answer', content: QUIZ_STUCK_ANSWER };
  return null;
}

/**
 * The save button of a completed learning turn carries no handler of its own; this container
 * delegation is what opens the preview. Exported to be tested without a DOM.
 */
export function resolveLearningRecordSave(target: Element | null): { messageId: string; button: HTMLButtonElement } | null {
  const button = target?.closest('.ocop-learning-record-save-btn') as HTMLButtonElement | null;
  const messageId = button?.dataset.messageId;
  return button && messageId ? { messageId, button } : null;
}

const PROVIDER_BUSY_NOTICE = '실행 중인 작업이 끝날 때까지 provider를 바꿀 수 없습니다.';
export function createProviderSelector(
  toolbar: HTMLElement,
  plugin: ProviderSelectorPlugin,
  onProviderChange?: (provider: ProviderId) => void,
  registerDocumentClick?: (handler: (event: MouseEvent) => void) => void,
  /** Populated with a `refresh` callback so an owner holding no reference to the
   * returned container (whose shape existing tests pin) can still repaint the
   * busy-disabled affordance from an external event — the same edge `main.ts`
   * already repaints `PermissionToggle` on. */
  handle?: { refresh?: () => void }
): HTMLElement {
  const container = toolbar.createDiv({ cls: 'ocop-provider-selector' });
  const button = container.createEl('button', { cls: 'ocop-provider-btn', attr: { type: 'button', 'aria-label': 'Choose AI provider', 'aria-expanded': 'false' } });
  const popover = container.createDiv({ cls: 'ocop-provider-popover' });
  let setupHint: HTMLElement | null = null;
  const isBusy = () => plugin.isBashExpansionInFlight?.() ?? false;
  const updateButton = () => {
    const provider = PROVIDERS.find((item) => item.id === plugin.settings.selectedProvider) ?? PROVIDERS[0];
    button.empty();
    const mark = button.createSpan({ cls: `ocop-provider-mark is-${provider.id}` });
    mark.innerHTML = PROVIDER_MARKS[provider.id];
    button.createSpan({ cls: 'ocop-provider-btn-label', text: provider.label });
    button.createSpan({ cls: 'ocop-provider-btn-chevron', text: '⌄' });

    // Switching provider while a request is in flight is exactly how the write-authority
    // capture in main.ts and the live consent resolution diverge: the counter's capture
    // stays pinned to the FIRST region's provider, but a second overlapping region (an
    // inline edit, say) resolves against whatever provider is selected NOW. Locked here
    // the same way PermissionToggle already locks itself while busy, so neither control
    // can move the effective mode out from under the other mid-flight.
    if (isBusy()) {
      container.addClass('is-unavailable');
      container.setAttribute('aria-disabled', 'true');
      container.setAttribute('title', PROVIDER_BUSY_NOTICE);
    } else {
      container.removeClass('is-unavailable');
      container.removeAttribute('aria-disabled');
      container.removeAttribute('title');
    }
  };
  if (handle) handle.refresh = updateButton;
  const close = () => { popover.removeClass('is-visible'); button.setAttribute('aria-expanded', 'false'); };
  // This menu spawns nothing. It used to run a login probe per installed CLI on
  // every open — slow, and unanswerable for copilot, which has no status
  // command and so always read 확인 불가. Settings owns the check now; this
  // draws what it stored, corrected by whatever the last real request did.
  const renderPopover = () => {
    popover.empty();
    setupHint = null;
    popover.createDiv({ cls: 'ocop-provider-popover-title', text: 'AI 제공자' });
    for (const provider of PROVIDERS) {
      // The legacy copilotCliPath setting still holds the path for upgraded
      // installs; ignoring it showed an installed copilot as 설치 필요.
      // Installed only decides whether the option can be picked. Whether it will
      // actually work is a separate question, asked of the CLI below.
      const ready = !!resolveProviderCliPath(plugin.settings, provider.id);
      const option = popover.createEl('button', { cls: 'ocop-provider-option', attr: { type: 'button', 'aria-pressed': String(plugin.settings.selectedProvider === provider.id) } });
      const mark = option.createSpan({ cls: `ocop-provider-mark is-${provider.id}` });
      mark.innerHTML = PROVIDER_MARKS[provider.id];
      option.createSpan({ cls: 'ocop-provider-option-name', text: provider.label });
      // Only a state the student can act on gets words. A connected provider
      // and one nothing has checked yet both read as "nothing to do here", and
      // labelling the second 확인 안 됨 made a working default look broken.
      const connection = plugin.providerConnections?.[provider.id]?.state;
      const needsAction = !ready ? '설치 필요' : connection === 'not-connected' ? connectionLabel(connection) : '';
      if (needsAction) option.createSpan({ cls: 'ocop-provider-option-status', text: needsAction });
      option.addEventListener('click', async (event) => {
        event.stopPropagation();
        if (isBusy()) {
          new Notice(PROVIDER_BUSY_NOTICE);
          return;
        }
        if (ready) {
          plugin.resetPermissionAuthority?.();
          plugin.settings.selectedProvider = provider.id;
          await plugin.saveSettings();
          updateButton(); onProviderChange?.(provider.id); close();
        } else {
          if (!setupHint) setupHint = popover.createDiv({ cls: 'ocop-provider-setup-hint' });
          setupHint.setText(provider.status === 'manual-setup' ? 'Add agy to PATH, then reopen this provider menu.' : `Install or sign in to ${provider.label}, then reopen this provider menu.`);
          // The hint alone was a dead end: it told a student what to do and
          // offered no way to do it. The wizard drives the install and login.
          await openProviderSetupWizard(plugin, provider.id);
        }
      });
    }
    if (plugin.settings.selectedProvider !== 'copilot') popover.createDiv({ cls: 'ocop-provider-cli-note', text: '모델과 추론 강도는 오른쪽 모델 버튼에서 선택합니다.' });
  };
  updateButton(); renderPopover();
  const firstToolbarChild = toolbar.firstElementChild;
  if (firstToolbarChild && firstToolbarChild !== container) toolbar.insertBefore(container, firstToolbarChild);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (isBusy()) {
      new Notice(PROVIDER_BUSY_NOTICE);
      return;
    }
    if (popover.hasClass('is-visible')) close(); else { renderPopover(); popover.addClass('is-visible'); button.setAttribute('aria-expanded', 'true'); }
  });
  registerDocumentClick?.((event) => { if (!container.contains(event.target as Node)) close(); });
  return container;
}
