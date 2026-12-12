import { fencedLineMask } from '../parsing';
import type { BankItem, BankQuestion } from '../questionBank';
import { normalizeVaultPath } from '../records/paths';

const TYPE = 'ai-tutor-question';
const CALLOUT = '> [!answer]- 이전 답안과 피드백';
const FEEDBACK = '> **피드백**';
const FAVORITE = /^(favorite:[ \t]*)(true|false)(?=[ \t]*(?:#.*)?\r?$)/m;

function quote(text: string): string {
  return text.split('\n').map((line) => '> ' + line).join('\n');
}

export function bankMarkdown(item: BankQuestion): string {
  const { meta } = item;
  const format = meta.freeText ? 'written' : meta.multiSelect ? 'multi' : 'single';
  return [
    '---', 'type: ' + TYPE, 'version: 1', 'questionId: ' + item.questionId, 'favorite: true',
    'format: ' + format, 'savedAt: ' + JSON.stringify(new Date().toISOString()),
    'number: ' + item.number, 'total: ' + meta.total, '---', '',
    '# ' + item.title, '', '## 출처', '',
    ...item.sourcePaths.map((path) => '- [[' + path.replace(/\.md$/, '') + ']]'),
    '', '## 문제', '', item.question, '',
    ...(meta.freeText ? [] : ['### 보기', '', ...meta.options.map((o) => o.label + '. ' + o.text), '']),
    CALLOUT, '> **내 답안**', quote(item.answer), '>', FEEDBACK, quote(item.feedback),
    '', '## 나의 메모', '',
  ].join('\n');
}

/** Only called on a validated note with one top-level favorite field. Keep every other byte. */
export function withFavorite(text: string, favorite: boolean): string {
  return text.replace(FAVORITE, '$1' + String(favorite));
}

function unquote(lines: string[]): string {
  if (lines.some((line) => line !== '>' && !line.startsWith('> '))) return '';
  return lines.map((line) => line.slice(2)).join('\n');
}

function readBody(body: string, written: boolean) {
  const lines = body.split('\n');
  const fenced = fencedLineMask(lines);
  const find = (marker: string, after = -1) =>
    lines.findIndex((line, i) => i > after && !fenced[i] && line === marker);
  const title = /^# (.+)$/m.exec(body)?.[1].trim();
  const source = find('## 출처');
  const stem = find('## 문제');
  const choices = find('### 보기');
  const callout = find(CALLOUT);
  const divider = find(FEEDBACK, callout);
  const memo = find('## 나의 메모', divider);
  if (!title || source < 0 || stem <= source || callout <= stem || divider <= callout || memo <= divider
    || lines[callout + 1] !== '> **내 답안**' || lines[divider - 1] !== '>'
    || (written ? choices >= 0 && choices < callout : choices <= stem || choices >= callout)) return null;

  const sourcePaths: string[] = [];
  for (const line of lines.slice(source + 1, stem).filter(Boolean)) {
    const target = /^- \[\[([^\][|#]+)\]\]$/.exec(line)?.[1];
    if (!target || normalizeVaultPath(target) !== target) return null;
    sourcePaths.push(target + '.md');
  }
  const options = [];
  if (!written) {
    for (const line of lines.slice(choices + 1, callout).filter(Boolean)) {
      const match = /^([A-Z])\. (.+)$/.exec(line);
      if (!match || !match[2].trim()) return null;
      options.push({ label: match[1], text: match[2] });
    }
    if (options.length < 2 || new Set(options.map((o) => o.label)).size !== options.length) return null;
  }
  const question = lines.slice(stem + 1, written ? callout : choices).join('\n').trim();
  const answer = unquote(lines.slice(callout + 2, divider - 1));
  const feedback = unquote(lines.slice(divider + 1, memo).filter(Boolean));
  if (!question || !answer.trim() || !feedback.trim()) return null;
  return { title, sourcePaths, options, question, answer, feedback };
}

/** Undefined is an ordinary note. A broken bank note still reserves its id against duplicate saves. */
export function parseBankNote(path: string, text: string): { ids: string[]; item?: BankItem } | undefined {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return;
  const end = normalized.indexOf('\n---\n', 4);
  const header = normalized.slice(4, end < 0 ? undefined : end);
  if (!/^type:\s*["']?ai-tutor-question\b/m.test(header)) return;
  const ids = Array.from(header.matchAll(/^questionId:[ \t]*["']?([\w-]+)/gm), (match) => match[1]);
  const invalid = { ids };
  const fields = new Map<string, string>();
  for (const line of header.split('\n')) {
    const match = /^["']?(\w+)["']?[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!match) continue;
    if (fields.has(match[1])) return invalid;
    fields.set(match[1], match[2].replace(/\s+#.*$/, '').trim());
  }
  const number = Number(fields.get('number'));
  const total = Number(fields.get('total'));
  const format = fields.get('format');
  const favorite = FAVORITE.exec(header)?.[2];
  const savedAt = fields.get('savedAt')?.replace(/^"(.*)"$/, '$1');
  if (end < 0 || fields.get('type') !== TYPE || fields.get('version') !== '1'
    || ids.length !== 1 || fields.get('questionId') !== ids[0] || !favorite
    || !Number.isSafeInteger(number) || !Number.isSafeInteger(total) || number < 1 || number > total
    || !savedAt || !Number.isFinite(Date.parse(savedAt))
    || (format !== 'single' && format !== 'multi' && format !== 'written')) return invalid;
  const body = readBody(normalized.slice(end + 5), format === 'written');
  if (!body) return invalid;
  const { options, ...content } = body;
  const meta = { options, current: number, total, multiSelect: format === 'multi', freeText: format === 'written' };
  return { ids, item: { ...content, path, questionId: ids[0], favorite: favorite === 'true', number, meta } };
}
