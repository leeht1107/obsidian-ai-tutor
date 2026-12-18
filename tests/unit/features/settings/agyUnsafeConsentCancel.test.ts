/**
 * Cancelling the settings-side Agy consent must not leave a write grant behind.
 *
 * While that consent dialog is open, a chat in another window can grant Agy Agent
 * (blanketWriteAcknowledged gains 'agy' and allowUnsafeAgyAgent becomes true). If
 * the dialog is then cancelled, allowUnsafeAgyAgent drops to false. Without a reset
 * the toolbar still resolves Agent while the bridge runs Agy as Ask, so the label
 * no longer says what the request does. Cancelling must reset like switching off.
 */
let resolveConsent: ((accepted: boolean) => void) | undefined;
jest.mock('@/ui/modals/UnsafeAgyAgentConsentModal', () => ({
  UnsafeAgyAgentConsentModal: class {
    constructor(_app: unknown, resolve: (accepted: boolean) => void) { resolveConsent = resolve; }
    open = jest.fn();
  },
}));

jest.mock('@/core/setup/providerConnection', () => ({
  ...jest.requireActual('@/core/setup/providerConnection'),
  checkProviderConnection: jest.fn().mockResolvedValue('unknown'),
}));

type Row = { name: string; onToggle?: (value: boolean) => Promise<void> };
const rows: Row[] = [];

jest.mock('obsidian', () => {
  const actual = jest.requireActual('obsidian');
  class RecordingSetting {
    private row: Row = { name: '' };
    constructor() { rows.push(this.row); }
    setName(name: string) { this.row.name = name; return this; }
    setDesc() { return this; }
    setHeading() { return this; }
    addText() { return this; }
    addTextArea() { return this; }
    addDropdown() { return this; }
    addSlider() { return this; }
    addExtraButton() { return this; }
    addButton() { return this; }
    addToggle(cb: (t: unknown) => void) {
      const toggle = {
        setValue: () => toggle,
        setDisabled: () => toggle,
        setTooltip: () => toggle,
        onChange: (fn: (value: boolean) => Promise<void>) => { this.row.onToggle = fn; return toggle; },
      };
      cb(toggle);
      return this;
    }
  }
  return { ...actual, Setting: RecordingSetting };
});

import { App } from 'obsidian';

import { resolveEffectivePermissionMode } from '@/core/providers/providerRegistry';
import { DEFAULT_SETTINGS, type PermissionMode } from '@/core/types/settings';
import { ObsidianCopilotSettingTab } from '@/features/settings/ObsidianCopilotSettings';

function makeEl(): Record<string, unknown> {
  const el: Record<string, unknown> = {};
  Object.assign(el, {
    createEl: () => makeEl(),
    createDiv: () => makeEl(),
    createSpan: () => makeEl(),
    addEventListener: () => undefined,
    appendChild: () => undefined,
    setText: () => undefined,
    addClass: () => undefined,
    removeClass: () => undefined,
    toggleClass: () => undefined,
    empty: () => undefined,
    setAttribute: () => undefined,
    style: {},
    classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
  });
  return el;
}

describe('settings-side Agy consent cancelled after a chat grant', () => {
  it('leaves no Agent grant that the bridge would silently run as Ask', async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      providerCliPaths: {},
      selectedProvider: 'agy',
      permissionMode: 'ask' as PermissionMode,
      blanketWriteAcknowledged: [] as string[],
      allowUnsafeAgyAgent: false,
    };
    const plugin = {
      settings,
      saveSettings: jest.fn().mockResolvedValue(undefined),
      providerConnections: {},
      agentService: { redactForLog: (t: string) => t },
      isBashExpansionInFlight: () => false,
      setProviderConnection: jest.fn(),
      ensureBundledSkills: jest.fn().mockResolvedValue(undefined),
      storage: { getAdapter: () => undefined },
      manifest: { version: '0.1.57' },
      // Same effect as the plugin's own reset (src/main.ts resetPermissionAuthority).
      resetPermissionAuthority: jest.fn(() => {
        settings.permissionMode = 'ask';
        settings.blanketWriteAcknowledged = [];
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    const tab = new ObsidianCopilotSettingTab(new App(), plugin);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (tab as any).containerEl = makeEl();
    tab.display();

    const row = rows.find((r) => r.name === 'Agy 위험 Agent 모드 허용');
    expect(row?.onToggle).toBeDefined();
    const pending = row!.onToggle!(true);
    expect(resolveConsent).toBeDefined();

    // A chat in another window grants Agy Agent while the settings dialog is open.
    settings.permissionMode = 'agent';
    settings.blanketWriteAcknowledged = ['agy'];
    settings.allowUnsafeAgyAgent = true;

    resolveConsent!(false);
    await pending;

    const shown = resolveEffectivePermissionMode(
      settings.permissionMode, 'agy', settings.blanketWriteAcknowledged,
    );
    const runs = settings.allowUnsafeAgyAgent ? shown : 'ask';
    expect(settings.allowUnsafeAgyAgent).toBe(false);
    expect(shown).toBe(runs);
  });
});
