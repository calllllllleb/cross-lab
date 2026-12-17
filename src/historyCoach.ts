// XuShuxi — server analytics expose values and record IDs, with full replay fetched separately.
import { analyzeLongTermBottlenecks } from './bottleneckAnalysis.ts';
import { extractF2lOriginContext } from './f2lOriginDrill.ts';
import type { HistoryPointer } from './historySummary.ts';
import { buildPersonalMoveModel } from './moveModel.ts';
import { buildReviewOverview } from './reviewOverview.ts';
import { buildSessionReport } from './sessionReport.ts';
import { buildPersonalStageBenchmark } from './stageBenchmark.ts';
import type { Result } from './training.ts';
import { dailyTrendPoints, fullSolves, sessionTrendPoints } from './trends.ts';

export type ReportView<T> = T extends Result ? HistoryPointer
  : T extends readonly (infer Item)[] ? ReportView<Item>[]
  : T extends object ? { [K in keyof T]: ReportView<T[K]> } : T;

export function originCandidates(history: readonly Result[]) {
  const candidates = fullSolves(history, 'gan').slice(-18).reverse().flatMap(record => {
    const ctx = extractF2lOriginContext(record);
    if (!ctx) return [];
    const { slot, caseLabel, origTotalMs, origWaitMs, replaySteps, netSteps } = ctx;
    return [{ record, slot, caseLabel, origTotalMs, origWaitMs, replaySteps, netSteps }];
  });
  return candidates.slice(0, 6);
}

export function coachSession(history: Result[], scope: 'session' | 'day') {
  const gan = fullSolves(history, 'gan');
  const latestDay = dailyTrendPoints(gan, 'elapsed', 1).at(-1);
  const latestSession = sessionTrendPoints(gan, 'elapsed', 1).at(-1);
  if (scope === 'day' && latestDay)
    return buildSessionReport(history, latestDay.records, { scopeTitle: '今日复盘 · ' + latestDay.day });
  return latestSession
    ? buildSessionReport(history, latestSession.records, { scopeTitle: '本轮复盘 · 第 ' + latestSession.number + ' 轮' })
    : null;
}

export function historyCoach(history: Result[], query: URLSearchParams) {
  switch (query.get('report')) {
    case 'overview': {
      const window = query.get('window');
      return window === 'session' || window === 'day' || window === 'last50' || window === 'last100'
        ? buildReviewOverview(history, window) : null;
    }
    case 'session': return coachSession(history, query.get('scope') === 'day' ? 'day' : 'session');
    case 'diagnosis': {
      const limit = Number(query.get('limit'));
      return [100, 200, 500].includes(limit)
        ? analyzeLongTermBottlenecks(history, { limit, source: 'gan' }) : null;
    }
    case 'training': return originCandidates(history);
    default: return null;
  }
}

export function historyBaseline(history: Result[], excludeId?: string) {
  const { buckets, ...model } = buildPersonalMoveModel(history, { excludeId });
  const { evaluate: _evaluate, ...benchmark } = buildPersonalStageBenchmark(history, { excludeId });
  return { model: { ...model, buckets: [...buckets] }, benchmark };
}

export function withoutReplay(_key: string, value: unknown) {
  if (value && typeof value === 'object' && 'id' in value && 'date' in value && 'question' in value && 'moves' in value)
    return { id: value.id, date: value.date };
  return value;
}
