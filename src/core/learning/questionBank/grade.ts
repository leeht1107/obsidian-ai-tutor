import type { ChatMessage, QuizQuestionMeta, QuizSessionState } from '../../types';
import { fencedLineMask, parseQuizQuestionMeta, restoreQuizHeaderBoundaries } from '../parsing';
import type { BankQuestion } from '../questionBank';
import { feedbackPart, messageText } from '../records/draft';
import { sha256 } from '../records/paths';
import { collectQuizQuestionRefs } from '../records/snapshot';

const QUESTION = /^##\s*\d+\s*\/\s*\d+번 문제\s*$/;
const GRADE = /^###\s+정답 확인\s*$/;
const FORMAT = /^(?:\(자유 서술\)|\(복수 선택 가능\)|답안 형식:.*)$/;

export function sameMeta(a: QuizQuestionMeta, b: QuizQuestionMeta): boolean {
  return a.current === b.current && a.total === b.total && a.multiSelect === b.multiSelect
    && a.freeText === b.freeText && a.options.length === b.options.length
    && a.options.every(({ label, text }, i) => b.options[i].label === label && b.options[i].text === text);
}

/** Parse only this question. The same message can begin with the previous student's feedback. */
function questionBody(message: ChatMessage) {
  const lines = restoreQuizHeaderBoundaries(messageText(message)).split('\n');
  const fenced = fencedLineMask(lines);
  const start = lines.findIndex((line, i) => !fenced[i] && QUESTION.test(line));
  if (start < 0 || !message.quizQuestion) return null;
  const meta = parseQuizQuestionMeta(lines.slice(start).join('\n'));
  if (!meta || !sameMeta(meta, message.quizQuestion) || meta.current < 1 || meta.current > meta.total) return null;
  if (!meta.freeText && (meta.options.length < 2 || new Set(meta.options.map((o) => o.label)).size !== meta.options.length)) return null;

  const stem: string[] = [];
  let options = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!fenced[i]) {
      if (/^#{1,3}\s/.test(line)) return null;
      if (FORMAT.test(line.trim())) continue;
      if (/^[A-Z]\.\s+\S/.test(line)) {
        options = true;
        continue;
      }
    }
    if (options && line.trim()) return null;
    if (!options) stem.push(line);
  }
  const question = stem.join('\n').trim();
  const title = question.split('\n')[0].replace(/^####\s*/, '').replace(/[`*_~]/g, '').trim();
  if (!title || !question || (!meta.freeText && !options)) return null;
  return { question, title: Array.from(title).slice(0, 80).join(''), meta };
}

function gradeBody(message: ChatMessage): string | null {
  const lines = feedbackPart(restoreQuizHeaderBoundaries(messageText(message))).split('\n');
  const fenced = fencedLineMask(lines);
  const start = lines.findIndex((line, i) => !fenced[i] && GRADE.test(line));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (fenced[i]) continue;
    if (GRADE.test(lines[i]) || /^(?:####\s|[A-Z]\.\s|[-* ]*힌트\s*[:：])/.test(lines[i])) return null;
    if (/^(?:#{1,3}\s|---+\s*$)/.test(lines[i])
      || (message.quizQuestion === null && !lines[i - 1].trim() && /^(?:퀴즈|Quiz|모든 문제|수고하셨)/i.test(lines[i]))) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n').trim() ? lines.slice(start, end).join('\n').trim() : null;
}

/** Resolve one completed question/answer/reply triple in its own quiz, never the active note. */
export function gradedQuestion(
  conversationId: string, messages: ChatMessage[], feedbackMessageId: string, session?: QuizSessionState | null,
): BankQuestion | null {
  if (!conversationId || !feedbackMessageId || new Set(messages.map((m) => m.id)).size !== messages.length) return null;
  const end = messages.findIndex((m) => m.id === feedbackMessageId);
  const reply = messages[end];
  if (end < 2 || reply.role !== 'assistant' || reply.requestOutcome !== 'completed' || reply.quizHint) return null;

  // A later active quiz may have the same question numbers but entirely different sources.
  const completions = messages.filter((m) => m.learningSnapshot?.questions.some((q) => q.feedbackMessageId === feedbackMessageId));
  if (completions.length > 1) return null;
  const completion = completions[0];
  const snapshot = completion?.learningSnapshot;
  if (snapshot && (snapshot.mode !== 'quiz' || snapshot.conversationId !== conversationId
    || completion.requestOutcome !== 'completed' || completion.role !== 'assistant'
    || completion.id !== snapshot.completionMessageId || messages.indexOf(completion) < end)) return null;
  const owner = snapshot ?? session;
  if (!owner?.learningSessionId) return null;
  const start = messages.findIndex((m) => m.id === owner.learningSessionId);
  if (start < 0 || start >= end || messages[start].role !== 'user') return null;
  const scoped = messages.slice(start, end + 1);
  if (scoped.slice(0, -1).some((m) => m.learningSnapshot) || (reply.learningSnapshot && !snapshot)) return null;
  const ref = collectQuizQuestionRefs(scoped).find((r) => r.feedbackMessageId === feedbackMessageId);
  if (!ref || !ref.questionMessageId || ref.answerMessageId !== messages[end - 1].id) return null;
  if (snapshot) {
    const matches = snapshot.questions.filter((q) => q.feedbackMessageId === feedbackMessageId);
    if (matches.length !== 1 || matches[0].questionMessageId !== ref.questionMessageId
      || matches[0].answerMessageId !== ref.answerMessageId || matches[0].questionNumber !== ref.questionNumber) return null;
  }

  const original = scoped.find((m) => m.id === ref.questionMessageId);
  const body = original && questionBody(original);
  const submission = messages[end - 1];
  if (submission.socraticSynthesis || /^\/(?:quiz|socratic)\b/.test(submission.displayContent ?? '')) return null;
  // Student code may start with indentation that the learning-record preview trims.
  const answer = submission.content.replace(/\r\n/g, '\n') || messageText(submission);
  const feedback = gradeBody(reply);
  if (!body || !answer.trim() || !feedback || (owner.totalQuestions != null && body.meta.total !== owner.totalQuestions)) return null;
  return {
    questionId: sha256(JSON.stringify([conversationId, ref.questionMessageId])),
    number: ref.questionNumber, ...body, answer, feedback, sourcePaths: [...(owner.sourcePaths ?? [])],
  };
}
