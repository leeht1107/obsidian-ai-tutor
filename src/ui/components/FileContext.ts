/**
 * ObsidianCode - File context manager
 *
 * Manages current note chip and @ mention dropdown.
 */

import type { App, EventRef } from 'obsidian';
import { Notice, TFile } from 'obsidian';
import * as path from 'path';

import { DEFAULT_QUESTION_BANK_FOLDER, isQuestionBankPath } from '../../core/learning/questionBank';
import { getVaultPath, isPathWithinVault, normalizePathForFilesystem } from '../../utils/path';
import { MentionDropdownController } from './file-context/mention/MentionDropdownController';
import { FileContextState } from './file-context/state/FileContextState';
import { MarkdownFileCache } from './file-context/state/MarkdownFileCache';
import { FileChipsView } from './file-context/view/FileChipsView';

function isVaultFileCandidate(value: unknown): value is TFile {
  return !!value && typeof value === 'object' && 'path' in value;
}

/** Callbacks for file context interactions. */
export interface FileContextCallbacks {
  getExcludedTags: () => string[];
  getQuestionBankFolder?: () => string;
  onChipsChanged?: () => void;
  getExternalContexts?: () => string[];
}

/** Manages file context: current note chip and @ mention dropdown. */
export class FileContextManager {
  private app: App;
  private callbacks: FileContextCallbacks;
  private containerEl: HTMLElement;
  private inputEl: HTMLTextAreaElement;
  private state: FileContextState;
  private fileCache: MarkdownFileCache;
  private chipsView: FileChipsView;
  private mentionDropdown: MentionDropdownController;
  private deleteEventRef: EventRef | null = null;
  private renameEventRef: EventRef | null = null;

  // Current note (shown as chip)
  private currentNotePath: string | null = null;

  constructor(
    app: App,
    containerEl: HTMLElement,
    inputEl: HTMLTextAreaElement,
    callbacks: FileContextCallbacks
  ) {
    this.app = app;
    this.containerEl = containerEl;
    this.inputEl = inputEl;
    this.callbacks = callbacks;

    this.state = new FileContextState();
    this.fileCache = new MarkdownFileCache(this.app);

    this.chipsView = new FileChipsView(this.containerEl, {
      onRemoveAttachment: (filePath) => {
        if (filePath === this.currentNotePath) {
          this.currentNotePath = null;
        }
        this.state.detachFile(filePath);
        this.refreshAllChips();
      },
      onOpenFile: async (filePath) => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) {
          new Notice(`Could not open file: ${filePath}`);
          return;
        }
        try {
          await this.app.workspace.getLeaf().openFile(file);
        } catch (error) {
          new Notice(`Failed to open file: ${error instanceof Error ? error.message : String(error)}`);
        }
      },
      onTogglePin: (filePath, shouldPin) => {
        if (shouldPin) {
          this.state.pinFile(filePath);
          new Notice(`📌 Pinned: ${filePath.split('/').pop()}`);
        } else {
          // Unpin but keep attached
          this.state.unpinFile(filePath);
          new Notice(`Unpinned: ${filePath.split('/').pop()}`);
        }
        this.refreshAllChips();
      },
    });

    this.mentionDropdown = new MentionDropdownController(
      this.containerEl,
      this.inputEl,
      {
        onAttachFile: (filePath) => {
          this.state.attachFile(filePath);
          this.refreshAllChips();
        },
        onAttachContextFile: (displayName, absolutePath) => {
          this.state.attachContextFile(displayName, absolutePath);
          this.refreshAllChips();
        },
        getExternalContexts: () => this.callbacks.getExternalContexts?.() || [],
        getCachedMarkdownFiles: () => this.fileCache.getFiles(),
        getVaultFolders: () => this.listVaultFolders(),
        // The note in front of the student, not the one already sent as
        // context — folder ranking should follow where they are looking.
        getCurrentNotePath: () => this.app.workspace.getActiveFile()?.path ?? this.getCurrentNotePath(),
        normalizePathForVault: (rawPath) => this.normalizePathForVault(rawPath),
      }
    );

    this.deleteEventRef = this.app.vault.on('delete', (file) => {
      if (file instanceof TFile) this.handleFileDeleted(file.path);
    });

    this.renameEventRef = this.app.vault.on('rename', (file, oldPath) => {
      if (file instanceof TFile) this.handleFileRenamed(oldPath, file.path);
    });
  }

  /** Returns the current note path (shown as chip). */
  /**
   * Folder paths in the vault, root excluded. Read from the already-loaded file
   * list rather than walked, so opening the @ menu costs nothing extra.
   */
  private listVaultFolders(): string[] {
    // Guarded rather than assumed: a vault API that is absent should cost the
    // dropdown its folder rows, not throw and take the whole @ menu with it.
    const loaded = this.app.vault.getAllLoadedFiles?.();
    if (!Array.isArray(loaded)) return [];
    const folders = new Set<string>();
    for (const entry of loaded) {
      // Structural, not `instanceof`: a folder is the entry with children and no
      // file stat. Checking the shape survives the class identity differing
      // between Obsidian builds.
      const candidate = entry as { path?: string; children?: unknown; stat?: unknown };
      const isFolder = Array.isArray(candidate.children) || candidate.stat === undefined;
      if (!isFolder || typeof candidate.path !== 'string') continue;
      const path = candidate.path.replace(/\\/g, '/').replace(/\/+$/, '');
      if (path && path !== '/') folders.add(path);
    }
    return [...folders];
  }

  getCurrentNotePath(): string | null {
    return this.currentNotePath;
  }

  /**
   * Whether this message carries the current note. It does, whenever there is one.
   *
   * This used to fire once per conversation, on the theory that the CLI keeps the
   * note in its session. Three of the four CLIs have no session — each turn is a
   * fresh process fed a replayed transcript — so "already sent" meant "sent to a
   * process that has since exited". Switching provider mid-conversation, or just
   * opening a different note, left the model with no idea what the student was
   * looking at while the chip above the input still said CURRENT.
   *
   * The cost of sending it every turn is one line of text.
   */
  shouldSendCurrentNote(notePath?: string | null): boolean {
    return !!(notePath ?? this.currentNotePath);
  }

  isSessionStarted(): boolean {
    return this.state.isSessionStarted();
  }

  startSession() {
    this.state.startSession();
  }

  /** Resets state for a new conversation. */
  resetForNewConversation() {
    this.currentNotePath = null;
    this.state.resetForNewConversation();
    this.refreshAllChips();
  }

  /** Resets state for loading an existing conversation. */
  resetForLoadedConversation(hasMessages: boolean) {
    this.currentNotePath = null;
    this.state.resetForLoadedConversation(hasMessages);
    this.refreshAllChips();
  }

  /** Sets current note (for restoring persisted state). */
  setCurrentNote(notePath: string | null) {
    this.currentNotePath = notePath;
    if (notePath) {
      this.state.attachFile(notePath);
    }
    this.refreshAllChips();
  }

  /** Auto-attaches the currently focused file (for new sessions). */
  autoAttachActiveFile() {
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile && !this.isBankNote(activeFile) && !this.hasExcludedTag(activeFile)) {
      const normalizedPath = this.normalizePathForVault(activeFile.path);
      if (normalizedPath) {
        this.currentNotePath = normalizedPath;
        this.state.attachFile(normalizedPath);
        this.refreshAllChips();
      }
    }
  }

  /** Attaches a file from a command (e.g., "Attach current note to chat"). */
  attachFileFromCommand(filePath: string): void {
    const normalizedPath = this.normalizePathForVault(filePath);
    if (!normalizedPath) return;

    // Skip if already attached
    if (this.state.getAttachedFiles().has(normalizedPath)) {
      return;
    }

    // Pin the file so it won't be replaced when opening other notes
    this.state.pinFile(normalizedPath);
    this.refreshAllChips();
  }

  /** Handles file open event. */
  handleFileOpen(file: TFile) {
    // Opening an answer for reference should not change the chat's material.
    if (this.isBankNote(file)) return;
    const normalizedPath = this.normalizePathForVault(file.path);
    if (!normalizedPath) return;

    // If there are pinned files, don't auto-change current note
    // User must explicitly attach new notes via command or @-mention
    if (this.state.hasPinnedFiles()) {
      return;
    }

    // Also don't change if session has started (backward compatibility)
    if (this.state.isSessionStarted()) {
      return;
    }

    // Clear non-pinned attachments and set new current note
    this.state.clearNonPinnedAttachments();
    if (!this.hasExcludedTag(file)) {
      this.currentNotePath = normalizedPath;
      this.state.attachFile(normalizedPath);
    } else {
      this.currentNotePath = null;
    }
    this.refreshAllChips();
  }

  markFilesCacheDirty() {
    this.fileCache.markDirty();
  }

  /** Handles input changes to detect @ mentions. */
  handleInputChange() {
    this.mentionDropdown.handleInputChange();
  }

  /** Handles keyboard navigation in mention dropdown. Returns true if handled. */
  handleMentionKeydown(e: KeyboardEvent): boolean {
    return this.mentionDropdown.handleKeydown(e);
  }

  isMentionDropdownVisible(): boolean {
    return this.mentionDropdown.isVisible();
  }

  hideMentionDropdown() {
    this.mentionDropdown.hide();
  }

  containsElement(el: Node): boolean {
    return this.mentionDropdown.containsElement(el);
  }

  /** Transform context file mentions (e.g., @folder/file.ts) to absolute paths. */
  transformContextMentions(text: string): string {
    return this.transformVaultMentions(this.state.transformContextMentions(text));
  }

  /** Returns only mentions that resolve uniquely through the existing Vault resolver. */
  getResolvedMentionPaths(text: string): Array<{ start: number; end: number; path: string }> {
    // `@"..."` may carry `\"` for a quote inside the name (vaultFileMentionToken).
    const pattern = /(^|[^\w])@(?:"((?:\\"|[^"])+)"|'([^']+)'|([^\s]+\.\w+))/g;
    const mentions: Array<{ start: number; end: number; path: string }> = [];
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const full = match[0];
      const prefix = match[1] ?? '';
      const rawPath = match[2] ? match[2].replace(/\\"/g, '"') : match[3] || match[4];
      // Quoted tokens come from the picker (or a careful student): exact only.
      const path = this.resolveVaultMentionPath(rawPath, match[2] !== undefined || match[3] !== undefined);
      if (path) mentions.push({ start: match.index + prefix.length, end: match.index + full.length, path });
    }
    return mentions;
  }

  private transformVaultMentions(text: string): string {
    let result = text;
    const mentions = this.getResolvedMentionPaths(text);
    for (let i = mentions.length - 1; i >= 0; i--) {
      const mention = mentions[i];
      result = result.slice(0, mention.start) + mention.path + result.slice(mention.end);
    }

    return result;
  }

  private resolveVaultMentionPath(rawPath: string, exactOnly = false): string | null {
    const normalizedRaw = rawPath.replace(/\\/g, '/');
    const exact = this.app.vault.getAbstractFileByPath(normalizedRaw);
    if (isVaultFileCandidate(exact)) {
      return exact.path;
    }
    if (exactOnly) return null;

    const allFiles = this.fileCache.getFiles();
    const needle = normalizedRaw.toLowerCase();

    const basenameMatches = allFiles.filter((file) => file.name.toLowerCase() === needle);
    if (basenameMatches.length === 1) {
      return basenameMatches[0].path;
    }

    // A token with a folder is a full path (the picker inserts those): if it
    // is gone, say so rather than guess `X/A/report.pdf` for `A/report.pdf`.
    if (needle.includes('/')) return null;
    const suffixMatches = allFiles.filter((file) => file.path.toLowerCase().endsWith(`/${needle}`));
    if (suffixMatches.length === 1) {
      return suffixMatches[0].path;
    }

    return null;
  }

  /**
   * Resolves a dropped reference to a vault path. Accepts a vault-relative path, a bare
   * note name, or an absolute path that happens to sit inside the vault; returns null when
   * nothing matches, so the caller can say so instead of dropping it on the floor.
   */
  resolveDroppedRef(rawRef: string): string | null {
    const normalized = this.normalizePathForVault(rawRef);
    for (const candidate of [normalized, rawRef]) {
      if (!candidate) continue;
      const resolved = this.resolveVaultMentionPath(candidate);
      if (resolved) return resolved;
      // A wikilink usually omits the extension.
      if (!/\.[A-Za-z0-9]{1,8}$/.test(candidate)) {
        const withExtension = this.resolveVaultMentionPath(`${candidate}.md`);
        if (withExtension) return withExtension;
      }
    }
    return null;
  }

  /** Cleans up event listeners (call on view close). */
  destroy() {
    if (this.deleteEventRef) this.app.vault.offref(this.deleteEventRef);
    if (this.renameEventRef) this.app.vault.offref(this.renameEventRef);
    this.mentionDropdown.destroy();
    this.chipsView.destroy();
  }

  /** Normalizes a file path to be vault-relative with forward slashes. */
  normalizePathForVault(rawPath: string | undefined | null): string | null {
    if (!rawPath) return null;

    const normalizedRaw = normalizePathForFilesystem(rawPath);
    const vaultPath = getVaultPath(this.app);

    if (vaultPath && isPathWithinVault(normalizedRaw, vaultPath)) {
      const absolute = path.isAbsolute(normalizedRaw)
        ? normalizedRaw
        : path.resolve(vaultPath, normalizedRaw);
      const relative = path.relative(vaultPath, absolute);
      if (relative) {
        return relative.replace(/\\/g, '/');
      }
      return null;
    }

    return normalizedRaw.replace(/\\/g, '/');
  }

  /** Refreshes all file chips (current note + attached files + pinned status). */
  private refreshAllChips(): void {
    this.chipsView.renderCurrentNote(this.currentNotePath);
    this.chipsView.setAttachedFiles(this.state.getAttachedFiles());
    this.chipsView.setPinnedFiles(this.state.getPinnedFiles());
    this.callbacks.onChipsChanged?.();
  }

  private handleFileRenamed(oldPath: string, newPath: string) {
    const normalizedOld = this.normalizePathForVault(oldPath);
    const normalizedNew = this.normalizePathForVault(newPath);
    if (!normalizedOld) return;

    let needsUpdate = false;

    // Update current note path if renamed
    if (this.currentNotePath === normalizedOld) {
      this.currentNotePath = normalizedNew;
      needsUpdate = true;
    }

    // Update attached files
    if (this.state.getAttachedFiles().has(normalizedOld)) {
      this.state.detachFile(normalizedOld);
      if (normalizedNew) {
        this.state.attachFile(normalizedNew);
      }
      needsUpdate = true;
    }

    if (needsUpdate) {
      this.refreshAllChips();
    }
  }

  private handleFileDeleted(deletedPath: string): void {
    const normalized = this.normalizePathForVault(deletedPath);
    if (!normalized) return;

    let needsUpdate = false;

    // Clear current note if deleted
    if (this.currentNotePath === normalized) {
      this.currentNotePath = null;
      needsUpdate = true;
    }

    // Remove from attached files
    if (this.state.getAttachedFiles().has(normalized)) {
      this.state.detachFile(normalized);
      needsUpdate = true;
    }

    if (needsUpdate) {
      this.refreshAllChips();
    }
  }

  /**
   * Pre-scans external context paths in the background to warm the cache.
   * Should be called when external context paths are added/changed.
   */
  preScanExternalContexts(): void {
    this.mentionDropdown.preScanExternalContexts();
  }

  private isBankNote(file: TFile): boolean {
    return isQuestionBankPath(file.path, this.callbacks.getQuestionBankFolder?.() ?? DEFAULT_QUESTION_BANK_FOLDER);
  }

  private hasExcludedTag(file: TFile): boolean {
    const excludedTags = this.callbacks.getExcludedTags();
    if (excludedTags.length === 0) return false;

    const cache = this.app.metadataCache.getFileCache(file);
    if (!cache) return false;

    const fileTags: string[] = [];

    if (cache.frontmatter?.tags) {
      const fmTags = cache.frontmatter.tags;
      if (Array.isArray(fmTags)) {
        fileTags.push(...fmTags.map((t: string) => t.replace(/^#/, '')));
      } else if (typeof fmTags === 'string') {
        fileTags.push(fmTags.replace(/^#/, ''));
      }
    }

    if (cache.tags) {
      fileTags.push(...cache.tags.map(t => t.tag.replace(/^#/, '')));
    }

    return fileTags.some(tag => excludedTags.includes(tag));
  }
}
