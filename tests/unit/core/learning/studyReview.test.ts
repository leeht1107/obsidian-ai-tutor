import { buildSocraticContinuationPrompt, buildSocraticPrompt } from '@/core/learning';
import { dueReviews, localReviewDay } from '@/core/learning/studyReview';
import { StorageService } from '@/core/storage/StorageService';

const item = { topic: '정밀도와 재현율', sourcePath: '마케팅/고객 이탈 예측.md' };
const evening = new Date(2026, 11, 31, 23, 59);
function fixture() {
  let data: any = { activeConversationId: 'one', migrationVersion: 1 };
  const restart = () => new StorageService({
    app: {},
    loadData: async () => data,
    saveData: async (state: unknown) => { data = JSON.parse(JSON.stringify(state)); },
  } as any);
  return { restart, stored: () => data };
}

describe('opt-in study review', () => {
  it('survives restart, a local year boundary and missed days, until explicitly resolved', async () => {
    const f = fixture();
    const s = f.restart();
    await s.updateStudyReview(item, 'tomorrow', evening);
    expect(f.stored().studyReviews).toEqual([{ ...item, due: '2027-01-01' }]);
    const reviews = (await f.restart().readStateStrict()).studyReviews;
    expect(dueReviews(reviews, evening)).toEqual([]);
    expect(dueReviews(reviews, new Date(2027, 0, 1, 0, 1))).toHaveLength(1);
    expect(dueReviews(reviews, new Date(2027, 0, 4))).toHaveLength(1);
    await s.updateStudyReview(item, 'tomorrow', new Date(2027, 0, 4));
    expect(f.stored().studyReviews).toEqual([{ ...item, due: '2027-01-05' }]);
    await s.updateStudyReview(item, 'resolve');
    expect(f.stored().studyReviews).toEqual([]);
    expect(localReviewDay(new Date(2028, 1, 28), 1)).toBe('2028-02-29');
  });

  it('keeps independent courses and concurrent plugin state, without duplicate reminders', async () => {
    const f = fixture();
    const s = f.restart();
    await Promise.all([
      s.updateStudyReview(item, 'tomorrow', evening),
      s.updateStudyReview({ ...item, topic: '  ' + item.topic.normalize('NFD') }, 'tomorrow', evening),
      s.updateStudyReview({ ...item, sourcePath: '통계/평가.md' }, 'tomorrow', evening),
      s.updateState({ activeConversationId: 'two' }),
    ]);
    expect(f.stored().activeConversationId).toBe('two');
    expect(f.stored().studyReviews).toHaveLength(2);
    expect(s.needsMigration(f.stored())).toBe(false);
    await s.updateStudyReview(item, 'resolve');
    expect(f.stored().studyReviews[0].sourcePath).toBe('통계/평가.md');
  });

  it('rejects invalid topics and sources without overwriting state', async () => {
    const f = fixture();
    const s = f.restart();
    await expect(s.updateStudyReview({ ...item, topic: '  ' }, 'tomorrow')).rejects.toThrow();
    await expect(s.updateStudyReview({ ...item, sourcePath: '../other.md' }, 'tomorrow')).rejects.toThrow();
    expect(f.stored().studyReviews).toBeUndefined();
    expect(dueReviews([null, {}, { ...item, due: 'bad' }] as any)).toEqual([]);
  });

  it('starts with one fresh retrieval question and ends with feedback on the reason', () => {
    const prompt = buildSocraticPrompt({ scopeInstruction: 'note', focusText: item.topic, minuteReview: true });
    expect(prompt).toContain(item.topic);
    expect(prompt).toContain('new situation');
    expect(prompt).toContain('no hints');
    expect(prompt).not.toContain('Invite the student');
    const next = buildSocraticContinuationPrompt({ isSummaryPhase: false, minuteReview: true });
    expect(next).toContain('reasoning');
    expect(next).toContain('##SOCRATIC_SUMMARY##');
  });
});
