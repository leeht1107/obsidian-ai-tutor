/**
 * Chat and conversation type definitions.
 */

import type { CompletedLearningSnapshot } from '../learning/records/types';
import type { SubagentInfo, SubagentMode, ToolCallInfo } from './tools';

/** View type identifier for Obsidian. */
export const VIEW_TYPE_OBSIDIAN_COPILOT = 'obsidian-ai-tutor-view';

/** Supported image media types for attachments. */
export type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

/** Image attachment metadata. */
export interface ImageAttachment {
  id: string;
  name: string;
  mediaType: ImageMediaType;
  data?: string;
  cachePath?: string;
  filePath?: string;
  width?: number;
  height?: number;
  size: number;
  source: 'file' | 'paste' | 'drop';
}

/** Content block for preserving streaming order in messages. */
export type ContentBlock =
  | { type: 'text'; content: string }
  | { type: 'tool_use'; toolId: string }
  | { type: 'thinking'; content: string; durationSeconds?: number }
  | { type: 'subagent'; subagentId: string; mode?: SubagentMode };

export interface QuizQuestionOption {
  label: string;
  text: string;
}

export interface QuizQuestionMeta {
  current: number;
  total: number;
  multiSelect: boolean;
  freeText: boolean;
  options: QuizQuestionOption[];
}

export interface QuizSessionState {
  totalQuestions: number;
  currentQuestion: number;
  scopeLabel: string;
  focusText?: string;
  difficulty?: '하' | '중' | '상';
  enableWebSearch?: boolean;
  questionStyle?: 'material' | 'application';
  sourceInstruction?: string;
  /** Typed paths of the approved course materials; never parsed from prompt prose. */
  sourcePaths?: string[];
  sourceFingerprints?: Record<string, string>;
  learningSessionId?: string;
}

export interface SocraticSessionState {
  /** This conversation started with a suggested order from the selected notes. */
  guidedPath?: boolean;
  minuteReview?: boolean;
  maxDepth: number;
  currentDepth: number;
  scopeLabel: string;
  focusText?: string;
  sourceInstruction?: string;
  enableWebSearch?: boolean;
  supportLevel?: 0 | 1 | 2 | 3;
  isSummaryPhase: boolean;
  /** A Quiz review reads only that Quiz's source, never the note open in the editor. */
  quizReview?: boolean;
  /** Started from saved records (or an explicit fresh start): isolated like a Quiz review. */
  recordEntry?: 'new' | 'review' | 'continue';
  /** Typed paths of the approved course materials; never parsed from prompt prose. */
  sourcePaths?: string[];
  sourceFingerprints?: Record<string, string>;
  /** Identity of this learning session: the id of its first user message. */
  learningSessionId?: string;
}

export interface SocraticTurnMeta {
  isSummary: boolean;
}

/** One changed block of an Agent-mode edit proposal, in 0-based original-line coordinates. */
export interface ReviewHunk {
  id: string;
  /** First original line this hunk replaces (for a pure insert: the line it goes before). */
  oldStart: number;
  oldLines: string[];
  newLines: string[];
}

/** Agent-mode edit review attached to the assistant turn that proposed it. */
export interface EditReviewState {
  notePath: string;
  /** The exact note text the CLI was given; apply refuses when the note no longer matches. */
  base: string;
  /** The student's request, re-sent as a new turn when the note changed before apply. */
  request: string;
  hunks: ReviewHunk[];
  decisions: Record<string, 'accepted' | 'rejected'>;
  /** awaiting: answer not read yet; pending: student is reviewing. */
  status: 'awaiting' | 'answered' | 'pending' | 'applied' | 'malformed' | 'too_large';
  appliedIds?: string[];
}

/** Chat message with content, tool calls, and attachments. */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Display-only content (e.g., "/tests" when content is the expanded prompt). */
  displayContent?: string;
  timestamp: number;
  toolCalls?: ToolCallInfo[];
  subagents?: SubagentInfo[];
  contentBlocks?: ContentBlock[];
  currentNote?: string;
  images?: ImageAttachment[];
  /**
   * Legacy: internal messages saved by older versions are flagged so they stay out of the
   * UI when an old conversation is loaded. Nothing sets this any more.
   */
  hidden?: boolean;
  /** `null` suppresses question recovery for partial output from a failed Quiz request. */
  quizQuestion?: QuizQuestionMeta | null;
  /** Final Quiz turn offers an optional Socratic review action. */
  quizReviewAvailable?: boolean;
  quizReviewSourceInstruction?: string;
  quizReviewEnableWebSearch?: boolean;
  socraticTurn?: SocraticTurnMeta;
  /** Quiz hint turn: the user message and its reply are not an answer or feedback. */
  quizHint?: boolean;
  /** Set on the student reply that answered the final synthesizing question. */
  socraticSynthesis?: boolean;
  /** True completion evidence for a finished Quiz/Socratic session; absent on legacy messages. */
  learningSnapshot?: CompletedLearningSnapshot;
  /** Whether this assistant turn finished; failed or interrupted partials are not replayed as answers. */
  requestOutcome?: 'completed' | 'failed' | 'interrupted';
  /** Agent-mode edit proposal for the current note; absent when the turn proposed no edit. */
  editReview?: EditReviewState;
}

/** Persisted conversation with messages and session state. */
export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Timestamp when the last agent response completed. */
  lastResponseAt?: number;
  sessionId: string | null;
  messages: ChatMessage[];
  currentNote?: string;
  /** Session-specific external paths provided as reference/read context. Resets on new session. */
  externalContextPaths?: string[];
  /** Context window usage information. */
  usage?: UsageInfo;
  /** Status of AI title generation. */
  titleGenerationStatus?: 'pending' | 'success' | 'failed';
  quizSession?: QuizSessionState;
  socraticSession?: SocraticSessionState;
  /** Local goal association; folder authorization remains machine-local. */
  studyGoalId?: string;
}

/** Lightweight conversation metadata for the history dropdown. */
export interface ConversationMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Timestamp when the last agent response completed. */
  lastResponseAt?: number;
  messageCount: number;
  preview: string;
  /** Status of AI title generation. */
  titleGenerationStatus?: 'pending' | 'success' | 'failed';
}

/** Normalized stream chunk from the Claude Agent SDK. */
export type StreamChunk =
  | { type: 'text'; content: string; parentToolUseId?: string | null }
  | { type: 'thinking'; content: string; parentToolUseId?: string | null }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; parentToolUseId?: string | null }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean; parentToolUseId?: string | null; toolName?: string | null }
  | { type: 'error'; content: string }
  | { type: 'blocked'; content: string }
  | { type: 'done' }
  | { type: 'usage'; usage: UsageInfo; sessionId?: string | null };

/** Context window usage information. */
export interface UsageInfo {
  model?: string;
  inputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  contextWindow: number;
  contextTokens: number;
  percentage: number;
  premiumRequests?: number;
}
