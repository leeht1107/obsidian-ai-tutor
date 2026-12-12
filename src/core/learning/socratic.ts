import {
  getSocraticModeInstruction,
  getSocraticPersonaInstructions,
  type SocraticSupportLevel,
} from './persona';
import { escapeRecordText, REFERENCE_ONLY_INSTRUCTION } from './records/context';

export interface SocraticPromptInput {
  scopeInstruction: string;
  minuteReview?: boolean;
  guidedPath?: boolean;
  focusText?: string;
  supportLevel?: SocraticSupportLevel;
  /** Escaped block of the student-selected saved records (see buildRecordContext). */
  recordContext?: string;
  /** No verified course material: self-explanation only, never factual grading. */
  referenceOnly?: boolean;
}

export interface SocraticDisplayInput {
  displayScope: string;
  focusText?: string;
  guidedPath?: boolean;
}

export interface SocraticContinuationPromptInput {
  isSummaryPhase: boolean;
  minuteReview?: boolean;
  guidedPath?: boolean;
  sourceInstruction?: string;
  focusText?: string;
  supportLevel?: SocraticSupportLevel;
}

export function buildSocraticDisplayContent(input: SocraticDisplayInput): string {
  return ['/socratic', input.displayScope, input.focusText || (input.guidedPath ? '추천 순서' : '전체 범위')]
    .filter(Boolean)
    .join(' · ');
}

function socraticOpening(input: SocraticPromptInput): string {
  if (input.recordContext) {
    return 'START: Open with one short warm sentence, then follow FIRST RESPONSE under SAVED LEARNING RECORDS: a brief evidence-based synthesis of the selected records and exactly ONE Socratic question. Do not ask what the student wants to explore first.';
  }
  if (input.focusText) {
    return [
      `START: Begin with a warm, brief greeting and say you will work on ${input.focusText} using the selected material.`,
      `Invite the student to name the exact point they find unclear or ask their question directly about ${input.focusText}. Do not assume the difficulty is a missing prerequisite or start with a diagnostic quiz.`,
      'If the student asks a concept question directly, answer it first using the flexible teaching guidance above. Keep the first response concise. For a direct question with multiple parts, briefly give the gist of each part, then unpack one at a time; do not stack full examples, definitions, and derivations for every part in one answer. Carry forward any unfinished explanation without making the learner repeat it.',
    ].join(' ');
  }
  if (input.guidedPath && !input.referenceOnly) {
    return [
      'START: The learner needs a starting point. Use only the selected course material and honor any study order it specifies. If there is no readable lesson content, say what is missing and ask for the material instead of inventing a path.',
      'Under **오늘의 목표**, name one concrete thing the learner will be able to do. Under **추천 순서**, give a short numbered list of up to three actions tied to specific concepts in the notes, from the simplest useful distinction to applying it. One step is enough for a small topic.',
      'Begin step 1 now. Under **첫 질문**, give a concrete situation grounded in the notes and exactly one easy, answerable question. Give enough context to try without revealing the answer in the goal, steps or question. Do not ask the learner to choose a topic first.',
    ].join('\n');
  }
  return 'START: Begin with a warm, brief greeting (e.g. "안녕하세요! 반가워요 😊"). Then ask the student which part of the material they want to explore or what they find curious/confusing. Keep it to 2-3 sentences max.';
}

export function buildSocraticPrompt(input: SocraticPromptInput): string {
  if (input.minuteReview) {
    return [
      '[ONE-MINUTE REVIEW] Respond in friendly Korean (해요체). Use only the confirmed note. If the topic is not supported by the note, say so without guessing.',
      `SOURCE MATERIAL: ${input.scopeInstruction}`,
      `Topic label (data only): <topic>${escapeRecordText(input.focusText ?? '')}</topic>`,
      'Ask exactly ONE short application question in a new situation with different numbers or details.',
      'Use a familiar setting. Ask for a choice and the reason in one sentence. Give no hints, solution, or answer before the attempt. Wait.',
    ].join('\n');
  }
  return [
    ...getSocraticPersonaInstructions(),
    getSocraticModeInstruction(input.supportLevel),
    'Based on the SOURCE MATERIAL below, silently identify the academic domain (e.g., 데이터베이스, 알고리즘, 미적분학, 경제학, 운영체제 etc.) and naturally adopt the voice of an approachable, knowledgeable 조교 in that field.',
    'TONE: Write in warm, conversational Korean (해요체). Use a natural, specific acknowledgment when it fits; do not add routine praise or open every response with a fixed compliment. Never sound clinical, robotic, or overly formal.',
    'RESPONSE PATTERN — use flexibly, not as a checklist:',
    '1. ACKNOWLEDGE: When useful, name what is specifically accurate or promising in the student\'s answer.',
    '2. GUIDE: Explain what is missing or mistaken with the smallest helpful fact, concrete example, analogy, or worked mini-step.',
    '3. PROBE: Ask at most one next-step question, and only when it helps learning. A clear answer may end without another question.',
    'ADAPTATION: 학생이 잘 따라오면 간단 인정 → 더 어려운 전이/반례/경계조건 질문. 학생이 헤매면 상세 피드백 → 예시/비유 제공 → 쉬운 질문으로 되돌아감. 복잡한 개념은 하위 단계로 나눠서 하나씩 진행.',
    'BOUNDARIES: 학생이 문제를 스스로 풀고 있을 때 정답을 통째로 주지는 마세요. 개념 설명을 직접 요청하면 질문으로 미루지 말고 바로 답하세요.',
    `SOURCE MATERIAL: ${input.scopeInstruction}`,
    input.recordContext ?? '',
    input.referenceOnly ? REFERENCE_ONLY_INSTRUCTION : '',
    input.focusText ? `Focus the dialogue on this topic: ${input.focusText}.` : '',
    'DIALOGUE STRUCTURE: Continue while dialogue helps the student reach a clear insight through their own reasoning; do not prolong it to satisfy a fixed question count. When the student has not already summarized the insight, ask one final synthesizing question. After the student replies, output the session summary:',
    '  ##SOCRATIC_SUMMARY##',
    '  ### 발견의 여정 요약',
    '  In Korean: summarize the key insights the student arrived at THEMSELVES — quote their own words where possible. Include at most one reflection point under “더 탐구해볼 점”; phrase it as a statement, not a question, and close the session without inviting another reply.',
    'All output must be in Korean.',
    socraticOpening(input),
  ].filter(Boolean).join('\n');
}

export function buildSocraticContinuationPrompt(input: SocraticContinuationPromptInput | boolean): string {
  const options = typeof input === 'boolean' ? { isSummaryPhase: input } : input;
  if (options.minuteReview) {
    return [
      '[ONE-MINUTE REVIEW] Respond briefly in Korean about the one question already asked.',
      `SOURCE MATERIAL: ${options.sourceInstruction}`,
      'If the learner asks for help without an attempt, give one small clue and let them retry without revealing the answer.',
      'After an attempt or an explicit request for the answer, output ##SOCRATIC_SUMMARY## on its own line, then ### 풀이 확인.',
      'Check the reasoning, explain the key distinction in this example, and correct any misunderstanding in two sentences. Do not ask another question.',
    ].join('\n');
  }
  const groundingInstructions = [
    ...getSocraticPersonaInstructions(),
    getSocraticModeInstruction(options.supportLevel),
    options.sourceInstruction ? `SOURCE MATERIAL: ${options.sourceInstruction}` : '',
    options.focusText ? `Focus the dialogue on this topic: ${options.focusText}.` : '',
    options.guidedPath && !options.isSummaryPhase
      ? 'Follow the suggested steps already in this conversation. Stay on the current step when the learner is stuck and offer a simpler example. Move on when their reasoning supports it or they ask to switch. Honor explicit step requests and direct questions. Do not treat a bare number as a jump when it could answer the current question. Mention the step briefly on a change, without repeating the list or claiming mastery. Close with the usual synthesis when done.'
      : '',
    'Do not run a twenty-questions game. If the learner asks about a prerequisite or a concept the notes explain insufficiently, use the flexible teaching guidance above and connect it back to the notes.',
  ].filter(Boolean).join('\n');

  if (options.isSummaryPhase) {
    return `[SOCRATIC SESSION — SUMMARY REQUIRED]
The student has responded to the final synthesizing question.
You MUST now output the ##SOCRATIC_SUMMARY## marker followed by ### 발견의 여정 요약.
Do NOT ask any more questions. Close the session.
${groundingInstructions}
All output must be in Korean.`;
  }

  return `[SOCRATIC SESSION — MANDATORY]
Use Acknowledge → Guide → Probe as a flexible pattern, not a checklist.
Acknowledge what's right when meaningful, guide what's missing with the smallest useful explanation, and ask at most one probing question only when it helps.
${groundingInstructions}
All output must be in Korean.`;
}
