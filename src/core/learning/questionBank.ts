import type { App } from 'obsidian';

import type { QuizQuestionMeta } from '../types';
import { BankStore } from './questionBank/store';

export { DEFAULT_QUESTION_BANK_FOLDER, isQuestionBankPath, normalizeQuestionBankFolder } from './questionBank/folder';
export { gradedQuestion } from './questionBank/grade';

export interface BankQuestion {
  questionId: string;
  number: number;
  title: string;
  question: string;
  meta: QuizQuestionMeta;
  answer: string;
  feedback: string;
  sourcePaths: string[];
}

export interface BankItem extends BankQuestion {
  path: string;
  favorite: boolean;
}

export interface BankInventory {
  items: BankItem[];
  invalidPaths: string[];
}

export interface QuestionBank {
  list(folder: string): Promise<BankInventory>;
  save(folder: string, question: BankQuestion): Promise<BankItem>;
  setFavorite(folder: string, questionId: string, favorite: boolean): Promise<BankItem>;
}

const banks = new WeakMap<App, QuestionBank>();

/** All views of a vault share the same write queue. Files are always read afresh. */
export function questionBank(app: App): QuestionBank {
  let bank = banks.get(app);
  if (!bank) {
    bank = new BankStore(app);
    banks.set(app, bank);
  }
  return bank;
}
