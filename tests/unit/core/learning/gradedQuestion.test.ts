import { parseQuizQuestionMeta } from '@/core/learning/parsing';
import { gradedQuestion } from '@/core/learning/questionBank';
import { buildQuizSnapshot } from '@/core/learning/records';
import type { ChatMessage } from '@/core/types';

import { msg } from './records/helpers';

const sourcePaths = ['파이썬/03 배열.md'];
const session = {
  learningSessionId: 'start', conversationId: 'chat', totalQuestions: 5,
  currentQuestion: 3, scopeLabel: '/quiz', sourcePaths,
};
const stem = '#### 배열의 마지막 인덱스는?\n\n```python\na = [12,8,5,7]\n```';
const choices = 'A. 0\nB. 1\nC. 2\nD. 3';
const grade = '### 정답 확인\n- 정답: D\n- 해설: 0부터 셉니다.';
const next = '## 3/5번 문제\n#### 다음 질문\n(자유 서술)';
function done(id: string, text: string): ChatMessage {
  return msg(id, 'assistant', text, { requestOutcome: 'completed', quizQuestion: parseQuizQuestionMeta(text) });
}

function transcript() {
  const q = done('q', '### 정답 확인\n- 이전 해설\n---\n## 2/5번 문제\n\n' + stem + '\n\n' + choices);
  q.content = '';
  return [
    msg('start', 'user', '/quiz'), q, msg('ask', 'user', '힌트 주세요', { quizHint: true }),
    done('hint', '### 정답 확인\n힌트'), msg('answer', 'user', 'C', { currentNote: 'wrong.md' }),
    done('f', grade + '\n\n---\n' + next),
  ];
}

describe('gradedQuestion', () => {
  it('isolates the actual grade between two questions, excluding hint turns, tools and private thinking', () => {
    const messages = transcript();
    messages[5].contentBlocks = [
      { type: 'thinking', content: 'private' }, { type: 'text', content: grade },
      { type: 'tool_use', toolId: 'x' }, { type: 'text', content: next },
    ];
    const item = gradedQuestion('chat', messages, 'f', session);
    expect(item).toMatchObject({
      number: 2, title: '배열의 마지막 인덱스는?', question: stem, sourcePaths, answer: 'C', feedback: grade,
      meta: { current: 2, total: 5, freeText: false, multiSelect: false, options: [{ label: 'A', text: '0' },
        { label: 'B', text: '1' }, { label: 'C', text: '2' }, { label: 'D', text: '3' }] },
    });
    expect(gradedQuestion('chat', messages, 'hint', session)).toBeNull();
    expect(gradedQuestion('chat', messages, 'q', session)).toBeNull();
    expect(gradedQuestion('chat', messages, 'f')).toBeNull();
    expect(gradedQuestion('other', messages, 'f', session)?.questionId).not.toBe(item?.questionId);
  });

  it('uses only the matching snapshot after a new session starts, including a final free response', () => {
    const messages = transcript();
    const final = done('last', '### 정답 확인\n- 해설: 좋아요.\n\n퀴즈가 끝났습니다.\n\n### 학습 요약 (AI 초안)\n- 요약');
    final.quizQuestion = null;
    final.contentBlocks = undefined;
    const lastQuestion = done('q5', grade + '\n\n## 5/5번 문제\n#### 마지막 질문\n(자유 서술)');
    messages.push(msg('a3', 'user', '서술'), done('q4', grade + '\n\n## 4/5번 문제\n#### 문항\n' + choices),
      msg('a4', 'user', 'C'), lastQuestion, msg('written', 'user', '한 줄\n  두 줄'), final);
    const id = gradedQuestion('chat', messages, 'f', session)?.questionId;
    final.learningSnapshot = buildQuizSnapshot({ session, messages, completionMessageId: 'last', now: 1 });
    messages.push(msg('new', 'user', '/quiz'));
    const newer = { ...session, learningSessionId: 'new', sourcePaths: ['other.md'] };
    expect(gradedQuestion('chat', messages, 'f', newer)).toMatchObject({ questionId: id, sourcePaths });
    expect(gradedQuestion('chat', messages, 'last', newer)).toMatchObject({
      sourcePaths, meta: { current: 5, freeText: true }, question: '#### 마지막 질문', answer: '한 줄\n  두 줄',
      feedback: '### 정답 확인\n- 해설: 좋아요.',
    });
    expect(gradedQuestion('other', messages, 'f', newer)).toBeNull();
    final.learningSnapshot.questions[0].answerMessageId = 'written';
    expect(gradedQuestion('chat', messages, 'f', newer)).toBeNull();
    delete final.learningSnapshot;
    expect(gradedQuestion('chat', messages, 'f', newer)).toBeNull();
  });

  it('does not turn an ungraded response or a malformed next question into feedback', () => {
    const messages = transcript();
    messages[5] = done('f', '### 정답 확인\n- 힌트: 다시 생각해 보세요.');
    expect(gradedQuestion('chat', messages, 'f', session)).toBeNull();
    messages[5] = done('f', grade + '\n\n#### 다음 질문\nA. 새 보기\nB. 다른 보기');
    expect(gradedQuestion('chat', messages, 'f', session)).toBeNull();
  });

  it('keeps whitespace in a submitted answer and does not accidentally save a second quiz setup', () => {
    const messages = transcript();
    messages[4].content = '    print(0)\n    print(1)  ';
    expect(gradedQuestion('chat', messages, 'f', session)?.answer).toBe('    print(0)\n    print(1)  ');
    messages[4].displayContent = '/quiz · 새 자료 · 5문제 · 중';
    expect(gradedQuestion('chat', messages, 'f', session)).toBeNull();
  });

  it('preserves fenced markers and response order when parsing a multi-select question', () => {
    const messages = transcript();
    const code = '#### `x`의 값은?\n~~~\nA. code\n## 1/5번 문제\n~~~';
    messages[1] = done('q', '## 2/5번 문제\n' + code + '\n(복수 선택 가능)\n' + choices);
    messages[4].content = 'D, A';
    expect(gradedQuestion('chat', messages, 'f', session)).toMatchObject({
      question: code, title: 'x의 값은?', meta: { multiSelect: true }, answer: 'D, A',
    });
  });

  it.each(['failed', 'interrupted', undefined] as const)('refuses incomplete questions or feedback (%s)', (outcome) => {
    for (const index of [1, 5]) {
      const messages = transcript();
      messages[index].requestOutcome = outcome;
      expect(gradedQuestion('chat', messages, 'f', session)).toBeNull();
    }
  });

  it.each(['### 정답 확인\n\n' + next, '### 학습 요약 (AI 초안)\n- 끝', next, grade + '\n' + grade])(
    'refuses missing or ambiguous evidence %s', (text) => {
      const messages = transcript();
      messages[5] = done('f', text);
      expect(gradedQuestion('chat', messages, 'f', session)).toBeNull();
    });

  it('rejects mismatched options, duplicate ids and an unknown session boundary', () => {
    const messages = transcript();
    expect(gradedQuestion('chat', messages, 'f', { ...session, learningSessionId: 'absent' })).toBeNull();
    expect(gradedQuestion('chat', [...messages, messages[1]], 'f', session)).toBeNull();
    messages[1].quizQuestion!.options[1].text = '바뀐 보기';
    expect(gradedQuestion('chat', messages, 'f', session)).toBeNull();
  });
});
