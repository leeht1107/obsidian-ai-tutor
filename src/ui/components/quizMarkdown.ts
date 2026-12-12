// The quiz prompt produces headings, explanations, lists and code. Build those
// elements directly: a saved note must not run Obsidian postprocessors or fetch embeds.
const emphasis = {
  '**': 'strong', '__': 'strong', '*': 'em', '~~': 'del',
} as const;

// Links and media are labels only. Never look up a note or assign an href or src.
function appendProse(parent: HTMLElement, text: string): void {
  if (!text) return;
  const labels = text
    .replace(/!?\[\[([^[\]|\n]+)(?:\|([^[\]\n]+))?\]\]/g, (_, name, alias) => alias || name)
    .replace(/!?\[([^[\]\n]*)\]\([^()\n]*\)/g, '$1');
  parent.createSpan({ text: labels });
}

export function renderQuizInline(parent: HTMLElement, text: string): void {
  const tokens = /`([^`\n]+)`|(\*\*|__|~~|\*)(\S(?:[^\n]*?\S)?)\2/g;
  let start = 0;
  for (const match of text.matchAll(tokens)) {
    const index = match.index!;
    appendProse(parent, text.slice(start, index));
    const [, code, marker, content] = match;
    if (code !== undefined) parent.createEl('code', { text: code });
    else appendProse(parent.createEl(emphasis[marker as keyof typeof emphasis]), content);
    start = index + match[0].length;
  }
  appendProse(parent, text.slice(start));
}

/** Render the Markdown emitted for quiz questions and feedback, keeping code literal. */
export function renderQuizMarkdown(parent: HTMLElement, markdown: string): void {
  const body = parent.createDiv({ cls: 'ocop-bank-text ocop-bank-markdown' });
  const lines = markdown.split(/\r?\n/);
  let list: { type: 'ol' | 'ul'; el: HTMLElement } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const bullet = /^ {0,3}([-+*]|\d+[.)])\s+(.+)$/.exec(line);
    if (bullet) {
      const type = bullet[1].length === 1 ? 'ul' : 'ol';
      if (list?.type !== type) list = { type, el: body.createEl(type) };
      renderQuizInline(list.el.createEl('li'), bullet[2]);
      continue;
    }
    list = undefined;
    if (!line.trim()) continue;
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const start = i + 1;
      for (i = start; i < lines.length; i++) {
        const end = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
        if (end?.[1].startsWith(fence[1])) break;
      }
      body.createEl('pre').createEl('code', { text: lines.slice(start, i).join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const levels = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
      renderQuizInline(body.createEl(levels[heading[1].length - 1]), heading[2]);
    } else {
      renderQuizInline(body.createEl('p'), line);
    }
  }
}
