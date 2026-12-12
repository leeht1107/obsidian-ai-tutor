import { normalizeVaultPath } from './records/paths';

export interface ReviewTopic {
  topic: string;
  sourcePath: string;
}

export interface StudyReview extends ReviewTopic {
  due: string;
}

/** A calendar day in the student's timezone, even across midnight and DST. */
export function localReviewDay(now = new Date(), offset = 0): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function validSource(path: string): boolean {
  return typeof path === 'string' && /\.md$/i.test(path) && normalizeVaultPath(path) === path;
}

export function dueReviews(items: StudyReview[] | undefined, now = new Date()): StudyReview[] {
  const today = localReviewDay(now);
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && typeof item.topic === 'string' && item.topic.trim()
    && validSource(item.sourcePath) && /^\d{4}-\d\d-\d\d$/.test(item.due) && item.due <= today)
    .sort((a, b) => a.due.localeCompare(b.due));
}

export function updateReviews(
  items: StudyReview[] = [], input: ReviewTopic, action: 'tomorrow' | 'resolve', now = new Date(),
): StudyReview[] {
  const topic = input.topic.trim().normalize('NFC');
  const { sourcePath } = input;
  if (!topic || topic.length > 80 || !validSource(sourcePath)) throw new Error('Invalid review topic or source');
  const remaining = items.filter(item => item?.topic !== topic || item.sourcePath !== sourcePath);
  if (action === 'tomorrow') remaining.push({ topic, sourcePath, due: localReviewDay(now, 1) });
  return remaining;
}
