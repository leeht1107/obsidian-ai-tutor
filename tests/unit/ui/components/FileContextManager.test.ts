import type { TFile } from 'obsidian';

import type { FileContextCallbacks } from '@/ui/components/FileContext';
import { FileContextManager } from '@/ui/components/FileContext';
import type { ExternalContextFile } from '@/utils/externalContextScanner';

jest.mock('obsidian', () => ({
  setIcon: jest.fn(),
  Notice: jest.fn(),
}));

function createMockTFile(path: string): TFile {
  return {
    path,
    name: path.split('/').pop() || path,
    stat: { mtime: Date.now(), ctime: Date.now(), size: 0 },
  } as TFile;
}

let mockVaultPath = '/vault';
jest.mock('@/utils/path', () => {
  const actual = jest.requireActual('@/utils/path');
  return {
    ...actual,
    getVaultPath: jest.fn(() => mockVaultPath),
    isPathWithinVault: jest.fn((candidatePath: string, vaultPath: string) => {
      if (!candidatePath) return false;
      if (!candidatePath.startsWith('/')) return true;
      return candidatePath.startsWith(vaultPath);
    }),
  };
});

const mockScanPaths = jest.fn<ExternalContextFile[], [string[]]>(() => []);
const mockScanPathsAsync = jest.fn<Promise<ExternalContextFile[]>, [string[]]>(async () => []);
const mockHasFreshCache = jest.fn<boolean, [string]>(() => true);
const mockGetCachedFiles = jest.fn<ExternalContextFile[], [string]>(() => []);
jest.mock('@/utils/externalContextScanner', () => ({
  externalContextScanner: {
    scanPaths: (paths: string[]) => mockScanPaths(paths),
    scanPathsAsync: (paths: string[]) => mockScanPathsAsync(paths),
    hasFreshCache: (path: string) => mockHasFreshCache(path),
    getCachedFiles: (path: string) => mockGetCachedFiles(path),
  },
}));

interface MockElement {
  tagName: string;
  children: MockElement[];
  style: Record<string, string>;
  addClass: (cls: string) => void;
  removeClass: (cls: string) => void;
  hasClass: (cls: string) => boolean;
  getClasses: () => string[];
  createDiv: (opts?: { cls?: string; text?: string }) => MockElement;
  createSpan: (opts?: { cls?: string; text?: string }) => MockElement;
  setText: (text: string) => void;
  setAttribute: (name: string, value: string) => void;
  addEventListener: (event: string, handler: (e: unknown) => void) => void;
  dispatchEvent: (event: { type: string; target?: unknown; stopPropagation?: () => void }) => void;
  click: () => void;
  empty: () => void;
  remove: () => void;
  scrollIntoView: () => void;
  contains: (node: Node) => boolean;
  textContent: string;
  firstChild: MockElement | null;
  insertBefore: (el: MockElement, ref: MockElement | null) => void;
}

function createMockElement(tag = 'div'): MockElement {
  const children: MockElement[] = [];
  const classList = new Set<string>();
  const style: Record<string, string> = {};
  const eventListeners = new Map<string, Array<(e: any) => void>>();
  let textContent = '';

  const element = {
    tagName: tag.toUpperCase(),
    children,
    style,
    addClass: (cls: string) => {
      cls.split(/\s+/).filter(Boolean).forEach((c) => {
        classList.add(c);
      });
    },
    removeClass: (cls: string) => {
      cls.split(/\s+/).filter(Boolean).forEach((c) => {
        classList.delete(c);
      });
    },
    hasClass: (cls: string) => classList.has(cls),
    getClasses: () => Array.from(classList),
    createDiv: (opts?: { cls?: string; text?: string }) => {
      const child = createMockElement('div');
      if (opts?.cls) child.addClass(opts.cls);
      if (opts?.text) child.setText(opts.text);
      children.push(child);
      return child;
    },
    createSpan: (opts?: { cls?: string; text?: string }) => {
      const child = createMockElement('span');
      if (opts?.cls) child.addClass(opts.cls);
      if (opts?.text) child.setText(opts.text);
      children.push(child);
      return child;
    },
    setText: (text: string) => {
      textContent = text;
    },
    setAttribute: (_name: string, _value: string) => {},
    addEventListener: (event: string, handler: (e: any) => void) => {
      if (!eventListeners.has(event)) {
        eventListeners.set(event, []);
      }
      eventListeners.get(event)!.push(handler);
    },
    dispatchEvent: (event: { type: string; target?: any; stopPropagation?: () => void }) => {
      const handlers = eventListeners.get(event.type) || [];
      handlers.forEach((handler) => {
        handler(event);
      });
    },
    click: () => {
      element.dispatchEvent({
        type: 'click',
        target: element,
        stopPropagation: jest.fn(),
      });
    },
    empty: () => {
      children.length = 0;
    },
    remove: () => {},
    scrollIntoView: () => {},
    contains: (node: Node) => {
      if (node === (element as unknown as Node)) return true;
      return children.some(child => (child as any).contains?.(node));
    },
    get textContent() {
      return textContent;
    },
    set textContent(value: string) {
      textContent = value;
    },
    get firstChild() {
      return children[0] || null;
    },
    insertBefore: (el: MockElement, _ref: MockElement | null) => {
      children.unshift(el);
    },
  };

  return element;
}

function findByClass(root: MockElement, className: string): MockElement | undefined {
  if (root.hasClass(className)) return root;
  for (const child of root.children) {
    const found = findByClass(child, className);
    if (found) return found;
  }
  return undefined;
}

function findAllByClass(root: MockElement, className: string): MockElement[] {
  const results: MockElement[] = [];
  const walk = (node: MockElement) => {
    if (node.hasClass(className)) {
      results.push(node);
    }
    node.children.forEach(walk);
  };
  walk(root);
  return results;
}

function createMockApp(options: {
  files?: string[];
  activeFilePath?: string | null;
  fileCacheByPath?: Map<string, any>;
} = {}) {
  const { files = [], activeFilePath = null, fileCacheByPath = new Map() } = options;
  const fileMap = new Map<string, TFile>();
  files.forEach((filePath) => {
    fileMap.set(filePath, createMockTFile(filePath));
  });

  // Every ancestor folder of the given files, which is what a real vault reports.
  const folders = Array.from(new Set(
    files.flatMap((filePath) => {
      const segments = filePath.split('/').slice(0, -1);
      return segments.map((_, index) => segments.slice(0, index + 1).join('/'));
    })
  ));

  return {
    vault: {
      on: jest.fn(() => ({ id: 'event-ref' })),
      offref: jest.fn(),
      getAbstractFileByPath: jest.fn((filePath: string) => fileMap.get(filePath) || null),
      getMarkdownFiles: jest.fn(() => Array.from(fileMap.values()).filter((f) => f.path.endsWith('.md'))),
      getFiles: jest.fn(() => Array.from(fileMap.values())),
      // Obsidian returns files and folders together; folders are the non-TFile
      // entries, which is how the @ menu learns which folders exist.
      getAllLoadedFiles: jest.fn(() => [
        ...Array.from(fileMap.values()),
        ...folders.map((path) => ({ path })),
      ]),
    },
    workspace: {
      getActiveFile: jest.fn(() => {
        if (!activeFilePath) return null;
        return fileMap.get(activeFilePath) || createMockTFile(activeFilePath);
      }),
      getLeaf: jest.fn(() => ({
        openFile: jest.fn().mockResolvedValue(undefined),
      })),
    },
    metadataCache: {
      getFileCache: jest.fn((file: TFile) => fileCacheByPath.get(file.path) || null),
    },
  } as any;
}

function createMockCallbacks(options: {
  externalContexts?: string[];
  excludedTags?: string[];
} = {}): FileContextCallbacks {
  const { externalContexts = [], excludedTags = [] } = options;
  return {
    getExcludedTags: jest.fn(() => excludedTags),
    getExternalContexts: jest.fn(() => externalContexts),
  };
}

describe('FileContextManager', () => {
  let containerEl: MockElement;
  let inputEl: HTMLTextAreaElement;

  beforeEach(() => {
    jest.clearAllMocks();
    mockVaultPath = '/vault';
    mockScanPaths.mockReturnValue([]);
    mockScanPathsAsync.mockResolvedValue([]);
    mockHasFreshCache.mockReturnValue(true);
    mockGetCachedFiles.mockReturnValue([]);
    containerEl = createMockElement();
    inputEl = {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      focus: jest.fn(),
    } as unknown as HTMLTextAreaElement;
  });

  // These three tests used to assert the opposite: that the note is sent once and
  // never again. That contract assumed the CLI holds the conversation, and three
  // of the four CLIs do not — each turn is a fresh process. "Already sent" meant
  // "sent to a process that has since exited", which is how a student ended up
  // asking claude about the note on screen and being told there was none.
  it('sends the current note on every message, not once per conversation', () => {
    const app = createMockApp();
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks()
    );

    manager.setCurrentNote('notes/alpha.md');
    expect(manager.shouldSendCurrentNote()).toBe(true);
    // A second and third turn on the same note still carry it.
    expect(manager.shouldSendCurrentNote()).toBe(true);
    expect(manager.shouldSendCurrentNote()).toBe(true);

    manager.destroy();
  });

  it('follows the student to a different note', () => {
    const app = createMockApp();
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks()
    );

    manager.setCurrentNote('notes/alpha.md');
    expect(manager.shouldSendCurrentNote()).toBe(true);
    manager.setCurrentNote('notes/beta.md');
    expect(manager.shouldSendCurrentNote('notes/beta.md')).toBe(true);

    manager.destroy();
  });

  it('sends the current note again after an existing conversation is reopened', () => {
    const app = createMockApp();
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks()
    );

    // Reopening a conversation starts a new CLI process, so the note it was
    // told about in the previous run is gone with it.
    manager.resetForLoadedConversation(true);
    manager.setCurrentNote('notes/restored.md');
    expect(manager.shouldSendCurrentNote()).toBe(true);

    manager.destroy();
  });

  it('renders current note chip and removes on click', () => {
    const app = createMockApp();
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks()
    );

    manager.setCurrentNote('notes/chip.md');

    const indicator = findByClass(containerEl, 'ocop-file-indicator');
    expect(indicator).toBeDefined();
    expect(indicator?.style.display).toBe('flex');

    const removeEl = findByClass(containerEl, 'ocop-file-chip-remove');
    expect(removeEl).toBeDefined();

    removeEl!.click();

    expect(manager.getCurrentNotePath()).toBeNull();
    expect(indicator?.style.display).toBe('none');

    manager.destroy();
  });

  it('does not enroll an opened bank note in a new chat or replace the current material', () => {
    const path = '수업/복습/배열/문제.md';
    const app = createMockApp({ activeFilePath: path });
    const callbacks = { ...createMockCallbacks(), getQuestionBankFolder: () => '수업/복습' };
    const manager = new FileContextManager(app, containerEl as any, inputEl, callbacks);
    manager.autoAttachActiveFile();
    expect(manager.getCurrentNotePath()).toBeNull();
    manager.handleFileOpen(createMockTFile('수업/개념.md'));
    manager.handleFileOpen(createMockTFile(path));
    expect(manager.getCurrentNotePath()).toBe('수업/개념.md');
    manager.destroy();
  });

  it('auto-attaches active file unless excluded by tag', () => {
    const fileCacheByPath = new Map<string, any>([
      ['notes/private.md', { frontmatter: { tags: ['private'] } }],
    ]);
    const app = createMockApp({
      files: ['notes/private.md', 'notes/public.md'],
      activeFilePath: 'notes/private.md',
      fileCacheByPath,
    });

    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks({ excludedTags: ['private'] })
    );

    manager.autoAttachActiveFile();
    expect(manager.getCurrentNotePath()).toBeNull();

    app.workspace.getActiveFile = jest.fn(() => createMockTFile('notes/public.md'));
    manager.autoAttachActiveFile();
    expect(manager.getCurrentNotePath()).toBe('notes/public.md');

    manager.destroy();
  });

  it('shows the file name over its folders in the @ dropdown and inserts the full path on selection (plan §3)', () => {
    const app = createMockApp({
      files: ['clipping/file.md'],
    });
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks()
    );

    inputEl.value = '@file';
    inputEl.selectionStart = 5;
    inputEl.selectionEnd = 5;
    manager.handleInputChange();

    // File name and folders are separate lines now: one ellipsised path line hid the
    // name once the sidebar narrowed, which is the part being searched for.
    const pathEl = findByClass(containerEl, 'ocop-mention-path');
    expect(pathEl?.textContent).toBe('file.md');
    const folderEl = findByClass(containerEl, 'ocop-mention-folder');
    expect(folderEl?.textContent).toBe('clipping');

    manager.handleMentionKeydown({ key: 'Enter', preventDefault: jest.fn() } as any);

    expect(inputEl.value).toBe('@clipping/file.md ');
    const attached = (manager as any).state.getAttachedFiles();
    expect(attached.has('clipping/file.md')).toBe(true);

    manager.destroy();
  });


  describe('@ for any vault file (doc skills)', () => {
    const pick = (files: string[], typed: string) => {
      const app = createMockApp({ files });
      const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());
      inputEl.value = typed;
      inputEl.selectionStart = inputEl.selectionEnd = typed.length;
      manager.handleInputChange();
      manager.handleMentionKeydown({ key: 'Enter', preventDefault: jest.fn() } as any);
      const attached = Array.from((manager as any).state.getAttachedFiles() as Set<string>);
      const resolved = manager.getResolvedMentionPaths(inputEl.value).map((m) => m.path);
      manager.destroy();
      return { value: inputEl.value, attached, resolved };
    };

    it('lists and inserts a pdf, and the prompt resolves to that file', () => {
      const { value, attached, resolved } = pick(['notes/a.md', 'week1/slides.pdf'], '@slides');
      expect(value).toBe('@week1/slides.pdf ');
      expect(attached).toEqual(['week1/slides.pdf']);
      expect(resolved).toEqual(['week1/slides.pdf']);
    });

    it('uses the full path when two files share a name, so the prompt names the chosen one', () => {
      const { value, attached, resolved } = pick(['A/report.pdf', 'B/report.pdf'], '@report');
      expect(attached).toHaveLength(1);
      expect(value).toBe(`@${attached[0]} `);
      expect(resolved).toEqual(attached);
    });

    it('quotes a path with spaces so it survives as one mention', () => {
      const { value, resolved } = pick(['1주차/Lecture 1.docx'], '@Lecture');
      expect(value).toBe('@"1주차/Lecture 1.docx" ');
      expect(resolved).toEqual(['1주차/Lecture 1.docx']);
    });

    it('quotes the full path of a file with no extension so it resolves (evaluator #7)', () => {
      const { value, resolved } = pick(['A/README'], '@READ');
      expect(value).toBe('@"A/README" ');
      expect(resolved).toEqual(['A/README']);
    });

    it('inserts the full path even for a unique name, so a later file of that name cannot take it', () => {
      const { value, resolved } = pick(['clipping/file.md', 'clipping/data.xlsx'], '@file');
      expect(value).toBe('@clipping/file.md ');
      expect(resolved).toEqual(['clipping/file.md']);
    });

    it('does not guess another file for a full path that is gone (evaluator cycle 6 #2)', () => {
      const app = createMockApp({ files: ['X/A/report.pdf'] });
      const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());
      expect(manager.getResolvedMentionPaths('@A/report.pdf')).toEqual([]);
      manager.destroy();
    });

    it('quotes a picked root file so it cannot later name another file of that name (evaluator cycle 7 #2)', () => {
      const { value, resolved } = pick(['report.pdf', 'A/other.pdf'], '@report');
      expect(value).toBe('@"report.pdf" ');
      expect(resolved).toEqual(['report.pdf']);
      const app = createMockApp({ files: ['A/report.pdf'] });
      const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());
      expect(manager.getResolvedMentionPaths('@"report.pdf"')).toEqual([]);
      expect(manager.getResolvedMentionPaths('@report.pdf').map((m) => m.path)).toEqual(['A/report.pdf']); // hand-typed: as in 0.1.51
      manager.destroy();
    });

    it('round-trips a name with both quote marks and a space', () => {
      const file = `A/both'" names.pdf`;
      const { value, resolved } = pick([file], '@both');
      expect(value).toBe(String.raw`@"A/both'\" names.pdf" `);
      expect(resolved).toEqual([file]);
    });
  });

  it('keeps folders out of the plain @ menu so note names stay at the top', () => {
    // Mixing folders in pushed the note names down and made the common case
    // worse; folders live behind @/ instead.
    const app = createMockApp({ files: ['clipping/file.md', 'clipping/notes/deep.md'] });
    const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());

    inputEl.value = '@clipping';
    inputEl.selectionStart = 9;
    inputEl.selectionEnd = 9;
    manager.handleInputChange();

    const rendered = findAllByClass(containerEl, 'ocop-mention-path').map((el) => el.textContent);
    expect(rendered).not.toContain('clipping');
    expect(rendered).toContain('file.md');
    manager.destroy();
  });

  it('orders @/ folders around the note currently open', () => {
    const app = createMockApp({
      files: ['01. Projects/DB_26/week01/a.md', '01. Projects/ML_26/b.md', 'Archive/c.md'],
      activeFilePath: '01. Projects/DB_26/week01/a.md',
    });
    const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());

    inputEl.value = '@/';
    inputEl.selectionStart = 2;
    inputEl.selectionEnd = 2;
    manager.handleInputChange();

    // Rows show the folder name, with its parent path on the line beneath.
    const rendered = findAllByClass(containerEl, 'ocop-mention-path').map((el) => el.textContent);
    // The folder holding the open note comes first; a stranger sorts last.
    expect(rendered[0]).toBe('week01');
    expect(rendered.indexOf('ML_26')).toBeLessThan(rendered.indexOf('Archive'));
    manager.destroy();
  });

  it('narrows the @ menu to folders only when the query starts with a slash', () => {
    // A folder and a note can share a name; this is the way out of that.
    const app = createMockApp({ files: ['database/database.md'] });
    const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());

    inputEl.value = '@/database';
    inputEl.selectionStart = 10;
    inputEl.selectionEnd = 10;
    manager.handleInputChange();

    const rendered = findAllByClass(containerEl, 'ocop-mention-path').map((el) => el.textContent);
    expect(rendered).toContain('database');
    expect(rendered).not.toContain('database.md');

    manager.handleMentionKeydown({ key: 'Enter', preventDefault: jest.fn() } as any);

    // Quoted so a folder name containing spaces survives, and nothing is read:
    // the CLI already has the vault as its working directory.
    expect(inputEl.value).toBe('@"database/" ');
    manager.destroy();
  });

  it('shows enough of the path to tell identical folder names apart', () => {
    // The real vault has several lecture-* projects that all end lecture/WeekNN,
    // so a fixed two segments rendered every one of them the same.
    const app = createMockApp({
      files: [
        '01. Projects/lecture-financial-data-analysis/lecture/Week01/a.md',
        '01. Projects/lecture-data-mining-analysis/lecture/Week01/b.md',
      ],
      activeFilePath: '01. Projects/lecture-financial-data-analysis/lecture/Week01/a.md',
    });
    const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());

    inputEl.value = '@/Week01';
    inputEl.selectionStart = 8;
    inputEl.selectionEnd = 8;
    manager.handleInputChange();

    const labels = findAllByClass(containerEl, 'ocop-mention-folder').map((el) => el.textContent);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.every((label) => label?.includes('lecture'))).toBe(true);
    manager.destroy();
  });

  it('names the subject even when every visible row is from that one subject', () => {
    // Filtering to one project used to make its folders unique among themselves,
    // so the label collapsed to `…/Week01` while five other subjects in the vault
    // looked exactly the same.
    const app = createMockApp({
      files: [
        '01. Projects/lecture-financial-data-analysis/lecture/Week01/notes/a.md',
        '01. Projects/lecture-financial-data-analysis/lecture/Week01/deck/b.md',
        '01. Projects/lecture-data-mining-analysis/lecture/Week01/notes/c.md',
      ],
      activeFilePath: '01. Projects/lecture-financial-data-analysis/lecture/Week01/notes/a.md',
    });
    const manager = new FileContextManager(app, containerEl as any, inputEl, createMockCallbacks());

    inputEl.value = '@/deck';
    inputEl.selectionStart = 6;
    inputEl.selectionEnd = 6;
    manager.handleInputChange();

    const labels = findAllByClass(containerEl, 'ocop-mention-folder').map((el) => el.textContent);
    expect(labels[0]).toContain('lecture-financial-data-analysis');
    // Whole path, so the subject is always in it.
    expect(labels[0]).toContain('Week01');
    manager.destroy();
  });

  it('transforms manually typed basename @mentions to unique vault-relative paths', () => {
    const app = createMockApp({
      files: ['folder/teachers.md'],
    });
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks()
    );

    const transformed = manager.transformContextMentions('Please inspect @teachers.md now');
    expect(transformed).toBe('Please inspect folder/teachers.md now');
    expect(manager.getResolvedMentionPaths('@teachers.md /quiz')).toEqual([
      { start: 0, end: 12, path: 'folder/teachers.md' },
    ]);

    manager.destroy();
  });

  it('filters context files and attaches absolute path', () => {
    const app = createMockApp();
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks({ externalContexts: ['/external'] })
    );

    const contextFiles: ExternalContextFile[] = [
      {
        path: '/external/src/app.md',
        name: 'app.md',
        relativePath: 'src/app.md',
        contextRoot: '/external',
        mtime: 1000,
      },
    ];
    mockGetCachedFiles.mockReturnValue(contextFiles);

    inputEl.value = '@external/app';
    inputEl.selectionStart = 13;
    inputEl.selectionEnd = 13;
    manager.handleInputChange();

    const nameEls = findAllByClass(containerEl, 'ocop-mention-name-context');
    expect(nameEls[0]?.textContent).toBe('src/app.md');

    manager.handleMentionKeydown({ key: 'Enter', preventDefault: jest.fn() } as any);

    // Display shows friendly name, but state stores mapping to absolute path
    expect(inputEl.value).toBe('@external/src/app.md ');
    const attached = (manager as any).state.getAttachedFiles();
    expect(attached.has('/external/src/app.md')).toBe(true);
    // Check transformation works
    const transformed = (manager as any).state.transformContextMentions('@external/src/app.md');
    expect(transformed).toBe('/external/src/app.md');

    manager.destroy();
  });

  it('shows loading state and refreshes context files asynchronously when cache is cold', async () => {
    const app = createMockApp();
    const manager = new FileContextManager(
      app,
      containerEl as any,
      inputEl,
      createMockCallbacks({ externalContexts: ['/external'] })
    );

    const contextFiles: ExternalContextFile[] = [
      {
        path: '/external/src/app.md',
        name: 'app.md',
        relativePath: 'src/app.md',
        contextRoot: '/external',
        mtime: 1000,
      },
    ];

    mockHasFreshCache.mockReturnValueOnce(false).mockReturnValue(true);
    mockScanPathsAsync.mockResolvedValue(contextFiles);
    mockGetCachedFiles.mockReturnValue(contextFiles);

    inputEl.value = '@external/app';
    inputEl.selectionStart = 13;
    inputEl.selectionEnd = 13;
    manager.handleInputChange();

    const emptyEl = findByClass(containerEl, 'ocop-mention-empty');
    expect(emptyEl?.textContent).toBe('Scanning external context...');

    await Promise.resolve();
    await Promise.resolve();

    const nameEls = findAllByClass(containerEl, 'ocop-mention-name-context');
    expect(nameEls[0]?.textContent).toBe('src/app.md');

    manager.destroy();
  });
});
