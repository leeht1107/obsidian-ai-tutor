import * as fs from 'fs';
import type { App } from 'obsidian';
import { Notice, PluginSettingTab, setIcon,Setting } from 'obsidian';
import * as os from 'os';

import { DEFAULT_QUESTION_BANK_FOLDER, normalizeQuestionBankFolder } from '../../core/learning/questionBank/folder';
import { DEFAULT_LEARNING_RECORDS_FOLDER, normalizeVaultPath } from '../../core/learning/records';
import { defaultModelSource, getConfiguredProviderCliPath, getProviderDescriptor, getStaticProviderModels, type ProviderId, type ProviderModelOption, PROVIDERS, storeDefaultModel } from '../../core/providers/providerRegistry';
import { findLibreOffice } from '../../core/setup/libreOffice';
import { checkProviderConnection, connectionLabel, resolveCheckedState } from '../../core/setup/providerConnection';
import { ERROR_LOG_PATH } from '../../core/storage/ErrorLog';
import { reportBlockingFailure } from '../../core/storage/FailureReport';
import { getCurrentPlatformKey } from '../../core/types';
import { COPILOT_MODELS } from '../../core/types/models';
import type ObsidianCopilotPlugin from '../../main';
import { EnvSnippetManager, SlashCommandSettings } from '../../ui';
import { UnsafeAgyAgentConsentModal } from '../../ui/modals/UnsafeAgyAgentConsentModal';
import { setupCollapsible } from '../../ui/utils/collapsible';
import { expandHomePath } from '../../utils/path';
import { docInstallLeftoverMessage } from '../skills/BundledSkills';
import {
  autoSkillsRoot,
  getInstalledSkills,
  installObsidianSkills,
  installSkillFromUrl,
  isMachineWideSkillsRoot,
  isObsidianSkillsInstalled,
  removeSkill,
  uninstallObsidianSkills,
} from '../skills/ObsidianSkillsInstaller';
import { copyRecentErrors } from './errorLogCopy';
import { buildNavMappingText, parseNavMappings } from './keyboardNavigation';

function formatHotkey(hotkey: { modifiers: string[]; key: string }): string {
  const isMac = navigator.platform.includes('Mac');
  const modMap: Record<string, string> = isMac
    ? { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' }
    : { Mod: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' };

  const mods = hotkey.modifiers.map((modifier) => modMap[modifier] || modifier);
  const key = hotkey.key.length === 1 ? hotkey.key.toUpperCase() : hotkey.key;
  return isMac ? [...mods, key].join('') : [...mods, key].join('+');
}

interface ObsidianAppInternals {
  setting?: {
    open: () => void;
    openTabById: (id: string) => void;
    activeTab?: {
      searchInputEl?: HTMLInputElement;
      searchComponent?: { inputEl?: HTMLInputElement };
      updateHotkeyVisibility?: () => void;
    };
  };
  hotkeyManager?: {
    customKeys?: Record<string, Array<{ modifiers: string[]; key: string }>>;
    defaultKeys?: Record<string, Array<{ modifiers: string[]; key: string }>>;
  };
}

function openHotkeySettings(app: App): void {
  const setting = (app as unknown as ObsidianAppInternals).setting;
  if (!setting) return;
  setting.open();
  setting.openTabById('hotkeys');
  setTimeout(() => {
    const tab = setting.activeTab;
    if (!tab) return;
    const searchEl = tab.searchInputEl ?? tab.searchComponent?.inputEl;
    if (!searchEl) return;
    searchEl.value = 'Obsidian AI Tutor';
    tab.updateHotkeyVisibility?.();
  }, 100);
}

function getHotkeyForCommand(app: App, commandId: string): string | null {
  const hotkeyManager = (app as unknown as ObsidianAppInternals).hotkeyManager;
  if (!hotkeyManager) return null;

  const customHotkeys = hotkeyManager.customKeys?.[commandId];
  const defaultHotkeys = hotkeyManager.defaultKeys?.[commandId];
  const hotkeys = customHotkeys && customHotkeys.length > 0 ? customHotkeys : defaultHotkeys;
  if (!hotkeys || hotkeys.length === 0) return null;
  return hotkeys.map(formatHotkey).join(', ');
}

export class ObsidianCopilotSettingTab extends PluginSettingTab {
  plugin: ObsidianCopilotPlugin;
  /**
   * Cancels the connection checks of the previous render. display() re-runs on
   * every provider switch and whenever the wizard closes, and without this each
   * render leaves four CLIs running against rows that no longer exist.
   */
  private probes = new AbortController();

  constructor(app: App, plugin: ObsidianCopilotPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * One provider's install-and-login row.
   *
   * The stored state is drawn first so the row is never blank, then the live
   * check replaces it. Every check here is free: three CLIs answer a status
   * command, and copilot is decided by whether a credential exists.
   */
  private renderProviderConnectionRow(containerEl: HTMLElement, providerId: ProviderId): void {
    const descriptor = getProviderDescriptor(providerId);
    // The legacy copilotCliPath setting still holds the path for upgraded
    // installs; ignoring it reports an installed copilot as not connected.
    // Optional chaining to match the chat popover: a settings file written
    // before providerCliPaths existed would otherwise throw here and take the
    // whole settings tab down with it.
    const stored = this.plugin.providerConnections?.[providerId]?.state;

    const row = new Setting(containerEl)
      .setName(descriptor.label)
      .setDesc(connectionLabel(stored));
    row.addButton((button) => {
      const label = (state: typeof stored) => (state === 'connected' ? '다시 연결' : '연결');
      button.setButtonText(label(stored));
      // Never disabled. Finding the binary says nothing about being logged in,
      // and disabling here once left copilot and agy users with no route to
      // the login flow at all.
      button.onClick(async () => {
        // The wizard sets `selectedProvider` to this row's provider unconditionally on
        // open (see SetupWizardModal#chooseProvider), including for a row that is not
        // the one currently in use — the same mid-flight provider switch the toolbar
        // selector guards against, reachable from here too since every provider gets a
        // row regardless of which one a request is running against.
        if (this.plugin.isBashExpansionInFlight()) {
          new Notice('실행 중인 작업이 끝날 때까지 provider를 바꿀 수 없습니다.');
          return;
        }
        const { SetupWizardModal } = await import('../../ui/modals/SetupWizardModal');
        // Carry the provider this row is about, so the wizard does not ask
        // again for something the settings tab already showed.
        const modal = new SetupWizardModal(this.app, this.plugin, providerId);
        const close = modal.onClose.bind(modal);
        // Redraw once the wizard is done, or a student who just logged in
        // would be left looking at the 연결 필요 that sent them there.
        modal.onClose = () => { close(); this.display(); };
        modal.open();
      });

      const { signal } = this.probes;
      void checkProviderConnection(providerId, { settings: this.plugin.settings, signal })
        .then((checked) => {
          // A later render owns the rows now; this answer is about dead ones.
          if (signal.aborted) return;
          // An inconclusive check must not erase what a working request proved:
          // on Windows the copilot check can only ever answer 'unknown'.
          const state = resolveCheckedState(stored, checked);
          this.plugin.setProviderConnection(providerId, state);
          row.setDesc(connectionLabel(state));
          button.setButtonText(label(state));
        });
    });
  }

  /**
   * The default model row, for whichever provider is selected.
   *
   * It used to list the bundled Copilot catalog no matter what, and write every
   * choice into settings.model — which native providers never read. Picking a
   * model after choosing Claude changed nothing.
   */
  private renderDefaultModelRow(containerEl: HTMLElement): void {
    const provider = this.plugin.settings.selectedProvider;
    const descriptor = getProviderDescriptor(provider);
    const save = async (value: string) => {
      storeDefaultModel(this.plugin.settings, provider, value);
      await this.plugin.saveSettings();
    };

    if (defaultModelSource(provider) === 'copilot-catalog') {
      new Setting(containerEl)
        .setName('기본 모델')
        .setDesc('채팅과 인라인 편집에 쓸 GitHub Copilot 모델입니다.')
        .addDropdown((dropdown) => {
          for (const model of COPILOT_MODELS) {
            dropdown.addOption(model.value, `${model.label} - ${model.costLabel}`);
          }
          dropdown.setValue(this.plugin.settings.model).onChange(save);
        });
      return;
    }

    const stored = this.plugin.settings.providerModels?.[provider]?.trim() || '';
    const row = new Setting(containerEl)
      .setName('기본 모델')
      .setDesc(`${descriptor.label}에 보낼 모델입니다. 비워 두면 CLI 기본값을 씁니다.`);

    const showList = (options: readonly ProviderModelOption[]) => {
      row.controlEl.empty();
      row.addDropdown((dropdown) => {
        dropdown.addOption('', 'CLI 기본값');
        for (const option of options) dropdown.addOption(option.id, option.label);
        // A stored id the CLI no longer lists still has to be selectable, or
        // the dropdown would quietly show the first option as if it were saved.
        if (stored && !options.some((option) => option.id === stored)) dropdown.addOption(stored, stored);
        dropdown.setValue(stored).onChange(save);
      });
    };

    const bundled = getStaticProviderModels(provider);
    if (bundled.length > 0) { showList(bundled); return; }

    // codex and agy know their own model list and nothing here does, so asking
    // costs a process. It happens on this button, never on opening settings.
    row.addButton((button) => {
      button.setButtonText(stored ? `${stored} · 목록 불러오기` : '모델 목록 불러오기');
      button.onClick(async () => {
        button.setButtonText('불러오는 중…');
        button.setDisabled(true);
        try {
          const options = await this.plugin.agentService.listNativeProviderModels(provider);
          if (options.length === 0) throw new Error('empty list');
          showList(options);
        } catch (error) {
          // The bare `catch {}` this replaces threw the cause away entirely. The
          // student is told to check their login, which is a guess — the CLI may
          // have failed for any reason, and only the cause says which.
          reportBlockingFailure(this.plugin, {
            notice: `${descriptor.label}에서 모델 목록을 가져오지 못했습니다. 로그인 여부를 확인해 주세요.`,
            provider,
            stage: 'exit',
            detail: error instanceof Error ? error.message : String(error),
          });
          button.setButtonText(stored ? `${stored} · 다시 시도` : '다시 시도');
          button.setDisabled(false);
        }
      });
    });
  }

  /**
   * The skills section, for the provider that is selected.
   *
   * Skipped entirely when that CLI has no skills mechanism. It used to return
   * out of display() instead, which took Chat Behavior and Advanced with it —
   * choosing Codex emptied the rest of the settings screen.
   */
  private renderSkillsSection(containerEl: HTMLElement): void {
    const skillProvider = this.plugin.settings.selectedProvider;

    // Skills & Obsidian Context — collapsible, default collapsed
    const skillsWrapperEl = containerEl.createDiv({ cls: 'ocop-settings-advanced-wrapper' });
    const skillsHeaderEl = skillsWrapperEl.createDiv({ cls: 'ocop-settings-advanced-header' });
    skillsHeaderEl.setAttribute('tabindex', '0');
    skillsHeaderEl.createSpan({ cls: 'ocop-settings-advanced-title', text: 'Skills & Obsidian Context' });
    skillsHeaderEl.createSpan({ cls: 'ocop-settings-advanced-toggle', text: 'Show' });
    const skillsContentEl = skillsWrapperEl.createDiv({ cls: 'ocop-settings-advanced-content' });
    setupCollapsible(skillsWrapperEl, skillsHeaderEl, skillsContentEl, { isExpanded: false }, {
      initiallyExpanded: false,
      onToggle: (isExpanded) => {
        const toggleEl = skillsHeaderEl.querySelector('.ocop-settings-advanced-toggle');
        if (toggleEl) toggleEl.textContent = isExpanded ? 'Hide' : 'Show';
      },
      baseAriaLabel: 'Skills & Obsidian Context settings',
    });

    // Every skill action targets the folder the SELECTED provider reads. The
    // installer used to write .copilot/skills whoever was chosen, so a Claude
    // Code student was told the skills were installed and their CLI never saw
    // them.
    skillsContentEl.createDiv({
      cls: 'setting-item-description',
      text: `${getProviderDescriptor(skillProvider).label}가 위키링크·콜아웃·속성·캔버스를 이해하도록 Obsidian 스킬을 설치합니다.`,
    });
    if (isMachineWideSkillsRoot(skillProvider)) {
      // codex keeps skills in CODEX_HOME, not in the vault, so this install
      // reaches every codex session on the computer. Saying so beats a student
      // discovering it later.
      skillsContentEl.createDiv({
        cls: 'setting-item-description',
        text: 'GitHub 주소로 직접 받은 Codex 스킬은 이 컴퓨터 전체에 저장됩니다 (~/.codex/skills). 기본 스킬은 이 금고의 .agents/skills에 들어갑니다.',
      });
    }

    const skillsInstalled = isObsidianSkillsInstalled(this.app, skillProvider);
    new Setting(skillsContentEl)
      .setName('Obsidian context skills')
      .setDesc(
        skillsInstalled
          ? `설치됨 - ${getProviderDescriptor(skillProvider).label}가 Obsidian 문법을 이해합니다.`
          : '설치 안 됨 - 대부분의 학생에게 권장합니다.'
      )
      .addButton((button) => {
        if (skillsInstalled) {
          button.setButtonText('Reinstall').onClick(async () => {
            await installObsidianSkills(this.app, skillProvider, this.plugin);
            await this.plugin.ensureBundledSkills(skillProvider); // record what is there now
            this.display();
          });
        } else {
          button.setButtonText('Install').setCta().onClick(async () => {
            // A deliberate click undoes an earlier Remove; forget that record first.
            await this.plugin.storage.clearBundledSkills(autoSkillsRoot(skillProvider), ['obsidian-markdown', 'json-canvas']);
            await installObsidianSkills(this.app, skillProvider, this.plugin);
            // Record them as installed now, so deleting them later is a deletion
            // the next ensure honours rather than a gap it fills.
            await this.plugin.ensureBundledSkills(skillProvider);
            this.display();
          });
        }
      })
      .addButton((button) => {
        if (skillsInstalled) {
          button.setButtonText('Remove').onClick(async () => {
            if (await uninstallObsidianSkills(this.app, skillProvider, this.plugin)) {
              // Record the choice now, so no ensure before the next one brings them back.
              const removed = { version: '', state: 'removed' as const };
              await this.plugin.storage.mergeBundledSkills(autoSkillsRoot(skillProvider), { 'obsidian-markdown': removed, 'json-canvas': removed });
            }
            this.display();
          });
        }
      });

    const docRoot = autoSkillsRoot(skillProvider);
    const docVault = (this.app.vault.adapter as { basePath?: string }).basePath;
    const DOC_SKILL_NAMES = ['pdf', 'xlsx', 'docx', 'pptx'];
    const missingDocSkills = docVault
      ? DOC_SKILL_NAMES.filter((name) => !fs.existsSync(`${docVault}/${docRoot}/${name}/SKILL.md`))
      : DOC_SKILL_NAMES;
    const docProblems = this.plugin.bundledSkillProblems?.get(docRoot) ?? [];
    new Setting(skillsContentEl)
      .setName('문서 스킬 (PDF·엑셀·워드·PPT)')
      .setDesc((missingDocSkills.length === 0
        ? `설치됨 - ${docRoot}`
        : `없음: ${missingDocSkills.join(', ')} - 설치를 누르면 다시 넣습니다. 일부 기능은 LibreOffice가 있어야 동작합니다.`)
        + (docProblems.length > 0 ? ` 손대지 않은 폴더: ${docProblems.join(' / ')}` : ''))
      .addButton((button) => {
        if (missingDocSkills.length === 0) return;
        button.setButtonText('설치').setCta().onClick(async () => {
          button.setDisabled(true);
          await this.plugin.storage.clearBundledSkills(docRoot, missingDocSkills);
          await this.plugin.ensureBundledSkills(skillProvider);
          const leftover = docVault ? docInstallLeftoverMessage(docVault, docRoot, missingDocSkills) : null;
          if (leftover) new Notice(leftover, 12000);
          this.display();
        });
      });

    if (process.platform === 'darwin' || process.platform === 'win32') {
      const officeDir = findLibreOffice({ platform: process.platform, env: process.env, home: os.homedir() });
      new Setting(skillsContentEl)
        .setName('LibreOffice')
        .setDesc(officeDir
          ? `찾음 - ${officeDir}. 문서 스킬의 모든 기능을 쓸 수 있어요.`
          : '없음 - 엑셀 수식 다시 계산, 워드·PPT를 PDF로 바꾸기 같은 기능에 필요해요.')
        .addButton((button) => button.setButtonText('다시 확인').onClick(() => this.display()))
        .addButton((button) => {
          if (officeDir) return;
          button.setButtonText('설치 안내 보기').setCta().onClick(() => {
            void this.plugin.maybeShowLibreOfficeNotice(true);
          });
        });
    }

    let skillUrl = '';
    let textInput: HTMLInputElement | null = null;
    new Setting(skillsContentEl)
      .setName('Install custom skill from GitHub')
      .setDesc(`${getProviderDescriptor(skillProvider).label}의 스킬 폴더로 받습니다. 스킬 폴더 주소(.../tree/main/skills/docx)를 넣으면 딸린 스크립트까지 받고, 저장소나 SKILL.md 주소는 그 파일 한 장만 받습니다.`)
      .addText((text) => {
        textInput = text.inputEl;
        text
          .setPlaceholder('https://github.com/username/repo')
          .onChange(async (value) => {
            skillUrl = value;
          });
      })
      .addButton((button) => {
        button.setButtonText('Install').setCta().onClick(async () => {
          if (!skillUrl) {
            new Notice('Please enter a URL');
            return;
          }

          button.setButtonText('Installing...').setDisabled(true);
          try {
            const success = await installSkillFromUrl(this.app, skillUrl, skillProvider, this.plugin);
            if (success) {
              if (textInput) textInput.value = '';
              skillUrl = '';
              this.display();
            }
          } finally {
            button.setButtonText('Install').setDisabled(false);
          }
        });
      });

    // Anthropic publishes these three at github.com/anthropics/skills; the folder
    // URL matters, because each one ships scripts/ next to its SKILL.md.
    // The chips that stood here pointed at three repositories that do not exist.
    const SKILL_SUGGESTIONS = [
      {
        label: 'Word 문서 (docx)',
        url: 'https://github.com/anthropics/skills/tree/main/skills/docx',
        icon: 'file-text',
      },
      {
        label: '슬라이드 (pptx)',
        url: 'https://github.com/anthropics/skills/tree/main/skills/pptx',
        icon: 'presentation',
      },
      {
        label: '엑셀 (xlsx)',
        url: 'https://github.com/anthropics/skills/tree/main/skills/xlsx',
        icon: 'table',
      },
    ];

    skillsContentEl.createDiv({
      cls: 'setting-item-description',
      text: 'Anthropic 공식 스킬 (github.com/anthropics/skills). 눌러서 주소를 채운 뒤 Install을 누릅니다.',
    });

    const suggestionsEl = skillsContentEl.createDiv({ cls: 'ocop-skill-suggestions' });
    for (const suggestion of SKILL_SUGGESTIONS) {
      const chipEl = suggestionsEl.createDiv({ cls: 'ocop-skill-chip' });
      const iconEl = chipEl.createSpan({ cls: 'ocop-skill-chip-icon' });
      setIcon(iconEl, suggestion.icon);
      chipEl.createSpan({ text: suggestion.label });
      chipEl.addEventListener('click', () => {
        if (textInput) {
          textInput.value = suggestion.url;
          textInput.dispatchEvent(new Event('input'));
          skillUrl = suggestion.url;
        }
      });
    }

    const installedSkills = getInstalledSkills(this.app, skillProvider);
    if (installedSkills.length > 0) {
      const installedSkillsDesc = skillsContentEl.createDiv({ cls: 'ocop-skills-installed-desc' });
      installedSkillsDesc.createEl('p', {
        text: `Installed Skills (${installedSkills.length}):`,
        cls: 'setting-item-description',
      });

      const skillsListEl = skillsContentEl.createDiv({ cls: 'ocop-skills-list' });
      for (const skill of installedSkills) {
        const skillItemEl = skillsListEl.createDiv({ cls: 'ocop-skills-item' });
        const skillInfoEl = skillItemEl.createDiv({ cls: 'ocop-skills-item-info' });
        skillInfoEl.createSpan({ cls: 'ocop-skills-item-name', text: skill.name });
        if (skill.isBuiltIn) {
          skillInfoEl.createSpan({ cls: 'ocop-skills-builtin-badge', text: 'Built-in' });
        } else if (skill.isGlobal) {
          skillInfoEl.createSpan({ cls: 'ocop-skills-builtin-badge', text: 'Global' });
        }
        skillInfoEl.createDiv({
          cls: 'ocop-skills-item-desc',
          text: skill.description.length > 100 ? `${skill.description.substring(0, 100)}...` : skill.description,
        });

        if (!skill.isBuiltIn && !skill.isGlobal) {
          const removeBtn = skillItemEl.createEl('button', {
            text: 'Remove',
            cls: 'ocop-skills-remove-btn',
          });
          removeBtn.addEventListener('click', async () => {
            const removed = await removeSkill(this.app, skill.name, skillProvider, this.plugin, skill.path);
            // A removed bundled skill is recorded now, not at the next launch.
            const autoRoot = autoSkillsRoot(skillProvider);
            if (removed && skill.path.replace(/\\/g, '/').endsWith(`/${autoRoot}/${skill.name}`)) {
              await this.plugin.storage.mergeBundledSkills(autoRoot, { [skill.name]: { version: '', state: 'removed' } });
            }
            this.display();
          });
        }
      }
    } else {
      skillsContentEl.createDiv({ cls: 'ocop-skills-empty', text: 'No skills installed. Install Obsidian context skills above or add a custom skill from GitHub.' });
    }
  }

  display(): void {
    const { containerEl } = this;
    // Stop the previous render's provider checks before dropping its rows.
    this.probes.abort();
    this.probes = new AbortController();
    containerEl.empty();
    containerEl.addClass('ocop-settings');

    new Setting(containerEl).setName('Quick Start').setHeading();
    containerEl.createDiv({
      cls: 'setting-item-description',
      text: 'Start here: choose your default model and install Obsidian context support.',
    });

    new Setting(containerEl)
      .setName('What should Obsidian AI Tutor call you?')
      .setDesc('Your name for personalized greetings (leave empty for generic greetings)')
      .addText((text) =>
        text
          .setPlaceholder('Enter your name')
          .setValue(this.plugin.settings.userName)
          .onChange(async (value) => {
            this.plugin.settings.userName = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName('AI provider').setDesc('Choose one official CLI; only the selected provider is used for requests.')
      .addDropdown((dropdown) => {
        for (const provider of PROVIDERS) dropdown.addOption(provider.id, provider.label);
        dropdown.setValue(this.plugin.settings.selectedProvider).onChange(async (value) => {
          // Locked the same way the toolbar's provider selector locks itself: switching
          // mid-request would resolve a second write-capable region against a provider
          // the write-authority counter's captured permission mode never accounted for.
          if (this.plugin.isBashExpansionInFlight()) {
            new Notice('실행 중인 작업이 끝날 때까지 provider를 바꿀 수 없습니다.');
            dropdown.setValue(this.plugin.settings.selectedProvider);
            return;
          }
          this.plugin.resetPermissionAuthority();
          this.plugin.settings.selectedProvider = value as typeof this.plugin.settings.selectedProvider;
          await this.plugin.saveSettings();
          this.plugin.agentService?.cleanup();
          // The new provider may read a different skills folder. Put the
          // bundled skills there before redrawing.
          await this.plugin.ensureBundledSkills();
          this.display();
        });
      });

    // One row per provider: what it is, whether it is connected here, and the
    // one button that fixes it. The chat popover used to ask this question
    // itself by spawning every installed CLI each time it opened — which
    // copilot could not answer at all. It now reads what these rows decided.
    for (const provider of PROVIDERS) {
      this.renderProviderConnectionRow(containerEl, provider.id);
    }

    // The rows above install one CLI and make it the default in the same click.
    // This opens the first-run chooser instead, which installs everything that
    // was ticked and asks which one should be the default only at the end — the
    // only way back to it, since it otherwise appears once, on startup, and only
    // when the selected provider has no CLI at all.
    new Setting(containerEl)
      .setName('설치 마법사')
      .setDesc('여러 AI를 한 번에 설치하고 로그인합니다. 기본으로 쓸 AI는 마지막에 고릅니다.')
      .addButton((button) => {
        button.setButtonText('열기');
        button.onClick(async () => {
          const { SetupWizardModal } = await import('../../ui/modals/SetupWizardModal');
          const modal = new SetupWizardModal(this.app, this.plugin);
          const close = modal.onClose.bind(modal);
          // Redraw, or the rows keep showing what was true before the wizard ran.
          modal.onClose = () => { close(); this.display(); };
          modal.open();
        });
      });

    this.renderDefaultModelRow(containerEl);

    // The path of whichever CLI is selected. This row said "Copilot CLI path"
    // and wrote settings.copilotCliPath whatever provider was chosen — a
    // leftover from when the plugin was Copilot-only, which left the other
    // three with no way to point at a binary outside PATH.
    const pathProvider = this.plugin.settings.selectedProvider;
    const pathDescriptor = getProviderDescriptor(pathProvider);
    const storedCliPath = getConfiguredProviderCliPath(this.plugin.settings, pathProvider);
    const cliPathSetting = new Setting(containerEl)
      .setName(`${pathDescriptor.label} 실행 경로`)
      .setDesc(`자동으로 찾으면 비워 두세요. 못 찾을 때만 "which ${pathDescriptor.command}" 결과를 붙여 넣습니다.`);

    const cliPathValidationEl = containerEl.createDiv({ cls: 'ocop-cli-path-validation' });
    cliPathValidationEl.style.color = 'var(--text-error)';
    cliPathValidationEl.style.fontSize = '0.85em';
    cliPathValidationEl.style.marginTop = '-0.5em';
    cliPathValidationEl.style.marginBottom = '0.5em';
    cliPathValidationEl.style.display = 'none';

    const validateCliPath = (value: string): string | null => {
      const trimmed = value.trim();
      // The bare command name means "find it on PATH", which is not a path to check.
      if (!trimmed || trimmed === pathDescriptor.command) return null;
      const expandedPath = expandHomePath(trimmed);
      if (!fs.existsSync(expandedPath)) return 'Path does not exist';
      return fs.statSync(expandedPath).isFile() ? null : 'Path is a directory, not a file';
    };

    cliPathSetting.addText((text) => {
      const placeholder = process.platform === 'win32'
        ? `C:\\Program Files\\${pathDescriptor.command}.exe`
        : `/usr/local/bin/${pathDescriptor.command}`;
      text
        .setPlaceholder(placeholder)
        .setValue(storedCliPath)
        .onChange(async (value) => {
          const error = validateCliPath(value);
          if (error) {
            cliPathValidationEl.setText(error);
            cliPathValidationEl.style.display = 'block';
            text.inputEl.style.borderColor = 'var(--text-error)';
          } else {
            cliPathValidationEl.style.display = 'none';
            text.inputEl.style.borderColor = '';
          }
          this.plugin.settings.providerCliPaths = {
            ...this.plugin.settings.providerCliPaths,
            [pathProvider]: value.trim(),
          };
          // The request path still reads the legacy field for copilot, so the
          // two must not drift apart.
          if (pathProvider === 'copilot') this.plugin.settings.copilotCliPath = value.trim();
          await this.plugin.saveSettings();
          this.plugin.cliResolver?.reset();
          this.plugin.agentService?.cleanup();
        });
      text.inputEl.addClass('ocop-settings-cli-path-input');
      text.inputEl.style.width = '100%';
      const initialCliError = validateCliPath(storedCliPath);
      if (initialCliError) {
        cliPathValidationEl.setText(initialCliError);
        cliPathValidationEl.style.display = 'block';
        text.inputEl.style.borderColor = 'var(--text-error)';
      }
    });

    this.renderSkillsSection(containerEl);

    // Chat Behavior — collapsible, default collapsed
    const chatWrapperEl = containerEl.createDiv({ cls: 'ocop-settings-advanced-wrapper' });
    const chatHeaderEl = chatWrapperEl.createDiv({ cls: 'ocop-settings-advanced-header' });
    chatHeaderEl.setAttribute('tabindex', '0');
    chatHeaderEl.createSpan({ cls: 'ocop-settings-advanced-title', text: 'Chat Behavior' });
    chatHeaderEl.createSpan({ cls: 'ocop-settings-advanced-toggle', text: 'Show' });
    const chatContentEl = chatWrapperEl.createDiv({ cls: 'ocop-settings-advanced-content' });
    setupCollapsible(chatWrapperEl, chatHeaderEl, chatContentEl, { isExpanded: false }, {
      initiallyExpanded: false,
      onToggle: (isExpanded) => {
        const toggleEl = chatHeaderEl.querySelector('.ocop-settings-advanced-toggle');
        if (toggleEl) toggleEl.textContent = isExpanded ? 'Hide' : 'Show';
      },
      baseAriaLabel: 'Chat Behavior settings',
    });

    chatContentEl.createDiv({
      cls: 'setting-item-description',
      text: 'Control how chat behaves day to day without touching advanced system settings.',
    });

    new Setting(chatContentEl)
      .setName('Excluded tags')
      .setDesc('Notes with these tags will not auto-load as context (one per line, without #)')
      .addTextArea((text) => {
        text
          .setPlaceholder('system\nprivate\ndraft')
          .setValue(this.plugin.settings.excludedTags.join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.excludedTags = value
              .split(/\r?\n/)
              .map((entry) => entry.trim().replace(/^#/, ''))
              .filter((entry) => entry.length > 0);
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.cols = 30;
      });

    new Setting(chatContentEl)
      .setName('Media folder')
      .setDesc('Folder containing attachments/images. Leave empty for vault root.')
      .addText((text) => {
        text
          .setPlaceholder('attachments')
          .setValue(this.plugin.settings.mediaFolder)
          .onChange(async (value) => {
            this.plugin.settings.mediaFolder = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.addClass('ocop-settings-media-input');
      });

    new Setting(chatContentEl)
      .setName('학습 기록 저장 위치')
      .setDesc('학습이 끝난 뒤 저장하는 기록 노트가 만들어질 보관함 내 폴더입니다. 저장할 때마다 위치와 내용을 보여 드리고 허락을 받으며, 폴더를 바꿔도 이미 저장된 기록은 옮기지 않습니다.')
      .addText((text) => {
        text
          .setPlaceholder(DEFAULT_LEARNING_RECORDS_FOLDER)
          .setValue(this.plugin.settings.learningRecordsFolder)
          .onChange(async (value) => {
            const folder = normalizeVaultPath(value);
            if (!folder) {
              text.inputEl.setAttribute('aria-invalid', 'true');
              return;
            }
            text.inputEl.removeAttribute('aria-invalid');
            this.plugin.settings.learningRecordsFolder = folder;
            await this.plugin.saveSettings();
          });
        text.inputEl.addClass('ocop-settings-media-input');
      });

    new Setting(chatContentEl)
      .setName('문제은행 저장 위치')
      .setDesc('보관함에서 보이는 폴더를 입력하세요. 처음 문제를 저장할 때 폴더를 만듭니다. 위치를 바꿔도 기존 문제는 옮기지 않습니다.')
      .addText((text) => {
        text
          .setPlaceholder(DEFAULT_QUESTION_BANK_FOLDER)
          .setValue(this.plugin.settings.questionBankFolder ?? DEFAULT_QUESTION_BANK_FOLDER)
          .onChange(async (value) => {
            const folder = normalizeQuestionBankFolder(value);
            if (!folder) {
              text.inputEl.setAttribute('aria-invalid', 'true');
              return;
            }
            text.inputEl.removeAttribute('aria-invalid');
            this.plugin.settings.questionBankFolder = folder;
            await this.plugin.saveSettings();
          });
        text.inputEl.addClass('ocop-settings-media-input');
      });

    new Setting(chatContentEl)
      .setName('Web search')
      .setDesc('Controls Web search for normal chat and Socratic mode. Quiz uses Web by difficulty (하/중 off, 상 on). Agy receives an instruction not to search when Web is off, but its CLI may still search; the first affected request shows a notice.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableWebSearch)
          .onChange(async (value) => {
            this.plugin.settings.enableWebSearch = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(chatContentEl)
      .setName('Auto-generate conversation titles')
      .setDesc('Automatically generate conversation titles after the first exchange.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableAutoTitleGeneration)
          .onChange(async (value) => {
            this.plugin.settings.enableAutoTitleGeneration = value;
            await this.plugin.saveSettings();
            this.display();
          })
      );

    // Copilot only. The chosen id is passed straight to the selected CLI as
    // --model, so offering a Copilot id here to a claude or codex user made
    // every title generation fail on an unrecognised model.
    if (this.plugin.settings.enableAutoTitleGeneration && this.plugin.settings.selectedProvider === 'copilot') {
      new Setting(chatContentEl)
        .setName('Title generation model')
        .setDesc('Model used for auto-generating conversation titles.')
        .addDropdown((dropdown) => {
          dropdown.addOption('', 'Auto');
          for (const model of COPILOT_MODELS) {
            dropdown.addOption(model.value, model.label);
          }
          dropdown
            .setValue(this.plugin.settings.titleGenerationModel || '')
            .onChange(async (value) => {
              this.plugin.settings.titleGenerationModel = value;
              await this.plugin.saveSettings();
            });
        });
    }

    const advancedWrapperEl = containerEl.createDiv({ cls: 'ocop-settings-advanced-wrapper' });
    const advancedHeaderEl = advancedWrapperEl.createDiv({ cls: 'ocop-settings-advanced-header' });
    advancedHeaderEl.setAttribute('tabindex', '0');
    advancedHeaderEl.createSpan({ cls: 'ocop-settings-advanced-title', text: 'Advanced & Power User' });
    advancedHeaderEl.createSpan({ cls: 'ocop-settings-advanced-toggle', text: 'Show' });
    const advancedContentEl = advancedWrapperEl.createDiv({ cls: 'ocop-settings-advanced-content' });
    setupCollapsible(advancedWrapperEl, advancedHeaderEl, advancedContentEl, { isExpanded: false }, {
      initiallyExpanded: false,
      onToggle: (isExpanded) => {
        const toggleEl = advancedHeaderEl.querySelector('.ocop-settings-advanced-toggle');
        if (toggleEl) toggleEl.textContent = isExpanded ? 'Hide' : 'Show';
      },
      baseAriaLabel: 'Advanced settings',
    });

    new Setting(advancedContentEl).setName('Workflows & Shortcuts').setHeading();
    advancedContentEl.createDiv({
      cls: 'setting-item-description',
      text: 'Configure optional workflow presets and keyboard shortcuts once you are comfortable with the basics.',
    });

    const inlineEditCommandId = 'obsidian-ai-tutor:inline-edit';
    const inlineEditHotkey = getHotkeyForCommand(this.app, inlineEditCommandId);
    new Setting(advancedContentEl)
      .setName('Inline edit hotkey')
      .setDesc(inlineEditHotkey ? `Current: ${inlineEditHotkey}` : 'No hotkey set. Click to configure.')
      .addButton((button) => button.setButtonText(inlineEditHotkey ? 'Change' : 'Set hotkey').onClick(() => openHotkeySettings(this.app)));

    const openChatCommandId = 'obsidian-ai-tutor:open-view';
    const openChatHotkey = getHotkeyForCommand(this.app, openChatCommandId);
    new Setting(advancedContentEl)
      .setName('Open chat hotkey')
      .setDesc(openChatHotkey ? `Current: ${openChatHotkey}` : 'No hotkey set. Click to configure.')
      .addButton((button) => button.setButtonText(openChatHotkey ? 'Change' : 'Set hotkey').onClick(() => openHotkeySettings(this.app)));

    new Setting(advancedContentEl).setName('Workflow Presets').setHeading();
    const slashCommandsDesc = advancedContentEl.createDiv({ cls: 'ocop-slash-settings-desc' });
    slashCommandsDesc.createEl('p', {
      text: 'Create custom prompt templates triggered by /command. Use $ARGUMENTS for all arguments, $1/$2 for positional args, @file for file content, and !`bash` for command output.',
      cls: 'setting-item-description',
    });
    const slashCommandsContainer = advancedContentEl.createDiv({ cls: 'ocop-slash-commands-container' });
    new SlashCommandSettings(slashCommandsContainer, this.plugin);

    new Setting(advancedContentEl).setName('Safety & Permissions').setHeading();
    advancedContentEl.createDiv({
      cls: 'setting-item-description',
      text: 'The toggle below is the main safety control for beginners. Detailed allow/block rules are in Advanced.',
    });

    new Setting(advancedContentEl)
      // Scope stated out loud: isCommandBlocked is only ever called from the
      // inline-bash paths (InlineEditModal, InputController). A native CLI running
      // in Agent mode decides its own commands and never passes through this
      // check, and the old wording ("Block potentially dangerous shell commands")
      // read as though it did.
      .setName('인라인 Bash 명령 차단')
      .setDesc('슬래시 명령 안의 !`명령` 실행에만 적용됩니다. '
        + 'AI가 스스로 실행하는 명령은 막지 못합니다 — AI의 권한은 Ask/Agent 토글로 조절하세요.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableBlocklist)
          .onChange(async (value) => {
            this.plugin.settings.enableBlocklist = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(advancedContentEl)
      .setName('Enable inline bash in slash commands')
      .setDesc('Allow !`command` syntax in workflow presets to execute shell commands. Disabled by default for security — enable only if you trust your slash command sources.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableInlineBash)
          .onChange(async (value) => {
            this.plugin.settings.enableInlineBash = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(advancedContentEl)
      .setName('Agy 위험 Agent 모드 허용')
      .setDesc('채팅에서 Agy를 Agent로 바꿀 때 뜨는 확인 창에서 허용하면 자동으로 켜집니다. 끄면 Agy는 Ask(읽기 전용)로만 동작합니다.')
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.allowUnsafeAgyAgent ?? false)
        .onChange(async (value) => {
          if (!value) {
            this.plugin.settings.allowUnsafeAgyAgent = false;
            if (this.plugin.settings.selectedProvider === 'agy') this.plugin.resetPermissionAuthority();
            await this.plugin.saveSettings();
            return;
          }
          toggle.setValue(false);
          const accepted = await new Promise<boolean>((resolve) => {
            new UnsafeAgyAgentConsentModal(this.app, resolve).open();
          });
          this.plugin.settings.allowUnsafeAgyAgent = accepted;
          // A chat in another window may have granted Agy Agent while this dialog was
          // open; a cancel revokes that grant the same way switching the setting off does.
          if (!accepted && this.plugin.settings.selectedProvider === 'agy') this.plugin.resetPermissionAuthority();
          toggle.setValue(accepted);
          await this.plugin.saveSettings();
        }));

    const platformKey = getCurrentPlatformKey();
    const isWindows = platformKey === 'windows';
    const platformLabel = isWindows ? 'Windows' : 'Unix';

    new Setting(advancedContentEl)
      .setName(`Blocked commands (${platformLabel})`)
      .setDesc(`Patterns to block on ${platformLabel} (one per line). Supports regex.`)
      .addTextArea((text) => {
        const placeholder = isWindows
          ? 'del /s /q\nrd /s /q\nRemove-Item -Recurse -Force'
          : 'rm -rf\nchmod 777\nmkfs';
        text
          .setPlaceholder(placeholder)
          .setValue(this.plugin.settings.blockedCommands[platformKey].join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.blockedCommands[platformKey] = value
              .split(/\r?\n/)
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0);
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 6;
        text.inputEl.cols = 40;
      });

    if (isWindows) {
      new Setting(advancedContentEl)
        .setName('Blocked commands (Unix/Git Bash)')
        .setDesc('Unix patterns also blocked on Windows because Git Bash can invoke them.')
        .addTextArea((text) => {
          text
            .setPlaceholder('rm -rf\nchmod 777\nmkfs')
            .setValue(this.plugin.settings.blockedCommands.unix.join('\n'))
            .onChange(async (value) => {
              this.plugin.settings.blockedCommands.unix = value
                .split(/\r?\n/)
                .map((entry) => entry.trim())
                .filter((entry) => entry.length > 0);
              await this.plugin.saveSettings();
            });
          text.inputEl.rows = 4;
          text.inputEl.cols = 40;
        });
    }

    new Setting(advancedContentEl)
      .setName('Allowed export paths')
      .setDesc('Guidance given to the AI for exporting files outside the vault (one per line). Not enforced by the plugin — the CLI process can write anywhere it has OS permission to. Supports ~ for home directory.')
      .addTextArea((text) => {
        const placeholder = process.platform === 'win32' ? '~/Desktop\n~/Downloads\n%TEMP%' : '~/Desktop\n~/Downloads\n/tmp';
        text
          .setPlaceholder(placeholder)
          .setValue(this.plugin.settings.allowedExportPaths.join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.allowedExportPaths = value
              .split(/\r?\n/)
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0);
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.cols = 40;
      });

    const approvedDesc = advancedContentEl.createDiv({ cls: 'ocop-approved-desc' });
    approvedDesc.createEl('p', {
      text: 'Actions that have been permanently approved (via Always Allow). These will not require approval in Safe mode.',
      cls: 'setting-item-description',
    });

    if (this.plugin.settings.permissions.length === 0) {
      advancedContentEl.createDiv({
        cls: 'ocop-approved-empty',
        text: 'No approved actions yet. When you click Always Allow in the approval dialog, actions will appear here.',
      });
    } else {
      const listEl = advancedContentEl.createDiv({ cls: 'ocop-approved-list' });
      for (const action of this.plugin.settings.permissions) {
        const itemEl = listEl.createDiv({ cls: 'ocop-approved-item' });
        const infoEl = itemEl.createDiv({ cls: 'ocop-approved-item-info' });
        infoEl.createSpan({ cls: 'ocop-approved-item-tool', text: action.toolName });
        infoEl.createDiv({ cls: 'ocop-approved-item-pattern', text: action.pattern });
        infoEl.createSpan({ cls: 'ocop-approved-item-date', text: new Date(action.approvedAt).toLocaleDateString() });
        const removeBtn = itemEl.createEl('button', { text: 'Remove', cls: 'ocop-approved-remove-btn' });
        removeBtn.addEventListener('click', async () => {
          this.plugin.settings.permissions = this.plugin.settings.permissions.filter((entry: typeof action) => entry !== action);
          await this.plugin.saveSettings();
          this.display();
        });
      }

      new Setting(advancedContentEl)
        .setName('Clear all approved actions')
        .setDesc('Remove all permanently approved actions')
        .addButton((button) =>
          button.setButtonText('Clear all').setWarning().onClick(async () => {
            this.plugin.settings.permissions = [];
            await this.plugin.saveSettings();
            this.display();
          })
        );
    }

    new Setting(advancedContentEl).setName('Authentication & Environment').setHeading();
    advancedContentEl.createDiv({
      cls: 'setting-item-description',
      text: `대부분의 학생은 그대로 두면 됩니다. ${getProviderDescriptor(this.plugin.settings.selectedProvider).label} 로그인이 이미 끝났다면 손댈 필요가 없습니다.`,
    });

    new Setting(advancedContentEl)
      .setName('GitHub token')
      .setDesc('선택 사항입니다. 입력하면 Copilot 실행 시 COPILOT_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN으로 전달됩니다. '
        + '토큰은 금고가 아니라 이 컴퓨터 안에만 저장되므로, 금고를 공유하거나 클라우드에 올려도 함께 가지 않습니다. '
        + '다른 컴퓨터에서는 다시 입력해야 합니다.')
      .addText((text) =>
        text
          .setPlaceholder('github_pat_...')
          .setValue(this.plugin.settings.githubToken)
          .onChange(async (value) => {
            this.plugin.settings.githubToken = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(advancedContentEl)
      .setName('Custom variables')
      .setDesc('선택한 provider의 CLI에 넘길 환경 변수입니다 (KEY=VALUE, 한 줄에 하나).')
      .addTextArea((text) => {
        text
          // The old placeholder suggested pasting a token here, into a field that
          // was then written to the shareable vault settings file. Both halves of
          // that are fixed — the store moved, and the example no longer invites it.
          .setPlaceholder('HTTPS_PROXY=http://proxy.school.ac.kr:8080\nLANG=ko_KR.UTF-8')
          .setValue(this.plugin.settings.environmentVariables)
          .onChange(async (value) => {
            await this.plugin.applyEnvironmentVariables(value);
          });
        text.inputEl.rows = 6;
        text.inputEl.cols = 50;
        text.inputEl.addClass('ocop-settings-env-textarea');
      });

    const envSnippetsContainer = advancedContentEl.createDiv({ cls: 'ocop-env-snippets-container' });
    new EnvSnippetManager(envSnippetsContainer, this.plugin);

    new Setting(advancedContentEl).setName('문제 기록').setHeading();
    advancedContentEl.createDiv({
      cls: 'setting-item-description',
      // The failures that matter most are on machines nobody here can reach, and
      // a student cannot be asked to open a terminal to retrieve them.
      text: `오류가 생기면 자동으로 보관함의 ${ERROR_LOG_PATH} 에 기록됩니다. `
        + '인증 토큰 같은 비밀 값은 가려서 저장합니다.',
    });

    new Setting(advancedContentEl)
      .setName('최근 오류 복사')
      .setDesc('버튼을 누르면 최근 오류 기록이 복사됩니다. 그대로 선생님께 붙여넣어 주세요.')
      .addButton((button) =>
        button.setButtonText('복사').onClick(async () => {
          await copyRecentErrors(this.plugin.storage.getAdapter(), this.plugin);
        })
      );

    new Setting(advancedContentEl).setName('Advanced & Developer').setHeading();
    advancedContentEl.createDiv({
      cls: 'setting-item-description',
      text: 'Only change these if you know why you need them. They are preserved here for power users and debugging.',
    });

    new Setting(advancedContentEl)
      .setName('Custom system prompt')
      .setDesc('선택한 provider의 기본 프롬프트 뒤에 붙는 추가 지시입니다.')
      .addTextArea((text) => {
        text
          .setPlaceholder('Add custom instructions here...')
          .setValue(this.plugin.settings.systemPrompt)
          .onChange(async (value) => {
            this.plugin.settings.systemPrompt = value;
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 6;
        text.inputEl.cols = 50;
      });

    new Setting(advancedContentEl)
      .setName('Vim-style navigation mappings')
      .setDesc('One mapping per line. Format: "map <key> <action>" (actions: scrollUp, scrollDown, focusInput).')
      .addTextArea((text) => {
        let pendingValue = buildNavMappingText(this.plugin.settings.keyboardNavigation);
        let saveTimeout: number | null = null;

        const commitValue = async (showError: boolean): Promise<void> => {
          if (saveTimeout !== null) {
            window.clearTimeout(saveTimeout);
            saveTimeout = null;
          }

          const result = parseNavMappings(pendingValue);
          if (!result.settings) {
            if (showError) {
              new Notice(`Invalid navigation mappings: ${result.error}`);
              pendingValue = buildNavMappingText(this.plugin.settings.keyboardNavigation);
              text.setValue(pendingValue);
            }
            return;
          }

          this.plugin.settings.keyboardNavigation.scrollUpKey = result.settings.scrollUp;
          this.plugin.settings.keyboardNavigation.scrollDownKey = result.settings.scrollDown;
          this.plugin.settings.keyboardNavigation.focusInputKey = result.settings.focusInput;
          await this.plugin.saveSettings();
          pendingValue = buildNavMappingText(this.plugin.settings.keyboardNavigation);
          text.setValue(pendingValue);
        };

        const scheduleSave = (): void => {
          if (saveTimeout !== null) {
            window.clearTimeout(saveTimeout);
          }
          saveTimeout = window.setTimeout(() => {
            void commitValue(false);
          }, 500);
        };

        text
          .setPlaceholder('map w scrollUp\nmap s scrollDown\nmap i focusInput')
          .setValue(pendingValue)
          .onChange((value) => {
            pendingValue = value;
            scheduleSave();
          });

        text.inputEl.rows = 3;
        text.inputEl.addEventListener('blur', async () => {
          await commitValue(true);
        });
      });

  }
}
