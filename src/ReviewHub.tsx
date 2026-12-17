// XuShuxi — dedicated 4th top-level Review & Coach hub: 3-question minimalist first screen + Deep Breakdown + Targeted Drill launcher.
import { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icons.tsx';
import type { CaseDrillConfig } from './CaseDrill.tsx';
import { SessionReportCard, type ReportScopeOption } from './SessionReport.tsx';
import { analyzeLongTermBottlenecks, type SlowCaseStat } from './bottleneckAnalysis.ts';
import { allDrillCases, drillCaseFromStat } from './caseDrill.ts';
import type { Slot } from './cube.ts';
import type { F2lDrillMode } from './f2lOriginDrill.ts';
import { buildReviewOverview, type ReviewWindow } from './reviewOverview.ts';
import { coachSession, originCandidates, type ReportView } from './historyCoach.ts';
import { readHistoryCoach } from './history.ts';
import type { HistoryEntry, HistoryPointer } from './historySummary.ts';
import type { Result } from './training.ts';
import { dailyTrendPoints, fullSolves, sessionTrendPoints } from './trends.ts';

function useCoachReport<T>(enabled: boolean, query: string, history: readonly HistoryEntry[]) {
  const [state, setState] = useState<{ query: string; history: readonly HistoryEntry[]; data?: T; failed?: boolean }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void readHistoryCoach<T>(Object.fromEntries(new URLSearchParams(query)), controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ query, history, data });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ query, history, failed: true });
    });
    return () => controller.abort();
  }, [enabled, history, query]);
  return enabled && state?.query === query && state.history === history ? state : undefined;
}

type SubTab = 'overview' | 'deep' | 'training';

const fmtSec = (ms: number | null | undefined) => ms == null ? '—' : `${(ms / 1000).toFixed(2)}s`;
const fmtSigned = (ms: number | null | undefined) =>
  ms == null ? '—' : `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${(Math.abs(ms) / 1000).toFixed(2)}s`;

export function ReviewHub({
  history,
  serverBacked,
  openReview,
  startPractice,
  startCaseDrill,
  startF2lOriginDrill,
}: {
  history: HistoryEntry[];
  serverBacked: boolean;
  openReview: (record: HistoryPointer) => void;
  startPractice: () => void;
  startCaseDrill: (config: CaseDrillConfig) => void;
  startF2lOriginDrill: (record: HistoryPointer, slot?: Slot, mode?: F2lDrillMode) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('overview');
  const [windowKey, setWindowKey] = useState<ReviewWindow>('last50');
  const [deepScope, setDeepScope] = useState<'session' | 'day'>('session');
  const [diagWindow, setDiagWindow] = useState(200);
  const [diagTab, setDiagTab] = useState<'bottlenecks' | 'cases'>('bottlenecks');
  const [caseStage, setCaseStage] = useState<'PLL' | 'OLL' | 'F2L'>('PLL');

  const ganFull = useMemo(() => fullSolves(history, 'gan'), [history]);
  const local = useMemo(() => history.filter((entry): entry is Result => 'moves' in entry), [history]);
  const online = serverBacked && ganFull.length > 0;
  const overviewData = useCoachReport<ReportView<ReturnType<typeof buildReviewOverview>>>(
    online && subTab !== 'deep', 'report=overview&window=' + windowKey, history);
  const overview = useMemo(
    () => serverBacked ? overviewData?.data : local.length ? buildReviewOverview(local, windowKey) : null,
    [local, overviewData, serverBacked, windowKey],
  );

  const deepScopes = useMemo<ReportScopeOption[]>(() => {
    if (subTab !== 'deep') return [];
    const latestDay = dailyTrendPoints(ganFull, 'elapsed', 1).at(-1);
    const latestSession = sessionTrendPoints(ganFull, 'elapsed', 1).at(-1);
    const out: ReportScopeOption[] = [];
    if (latestSession) out.push({ id: 'session', label: '最近一轮' });
    if (latestDay && (!latestSession || latestDay.count !== latestSession.count))
      out.push({ id: 'day', label: '最新一天' });
    return out;
  }, [ganFull, subTab]);
  const sessionData = useCoachReport<ReportView<ReturnType<typeof coachSession>>>(
    online && subTab === 'deep', 'report=session&scope=' + deepScope, history);
  const sessionReport = useMemo(() => {
    if (subTab !== 'deep') return null;
    return serverBacked ? sessionData?.data : coachSession(local, deepScope);
  }, [deepScope, local, serverBacked, sessionData, subTab]);
  const diagnosisData = useCoachReport<ReportView<ReturnType<typeof analyzeLongTermBottlenecks>>>(
    online && subTab === 'deep' && ganFull.length >= 10, 'report=diagnosis&limit=' + diagWindow, history);
  const bottleneckReport = useMemo(
    () => subTab !== 'deep' ? null : serverBacked ? diagnosisData?.data : local.length >= 10
      ? analyzeLongTermBottlenecks(local, { limit: diagWindow, source: 'gan' }) : null,
    [diagnosisData, diagWindow, local, serverBacked, subTab],
  );
  const trainingData = useCoachReport<ReportView<ReturnType<typeof originCandidates>>>(
    online && subTab === 'training', 'report=training', history);
  const recentOriginCandidates = useMemo(
    () => subTab !== 'training' ? [] : serverBacked ? trainingData?.data ?? [] : originCandidates(local),
    [local, serverBacked, subTab, trainingData],
  );
  const remoteReports = subTab === 'overview' ? [overviewData] : subTab === 'training' ? [overviewData, trainingData]
    : ganFull.length >= 10 ? [sessionData, diagnosisData] : [sessionData];
  const reportNotice = online && remoteReports.some(item => item?.failed) ? '服务器复盘计算未完成，切回此页可重试。'
    : online && remoteReports.some(item => !item) ? '正在读取复盘分析…' : '';
  const activeSlowCases: ReportView<SlowCaseStat>[] = bottleneckReport
    ? (caseStage === 'PLL' ? bottleneckReport.slowPll : caseStage === 'OLL' ? bottleneckReport.slowOll : bottleneckReport.slowF2l)
    : [];

  const launchSingleCase = (stat: ReportView<SlowCaseStat>) => {
    const item = drillCaseFromStat(stat);
    if (!item) return;
    startCaseDrill({ stage: item.stage, title: item.label, queue: [item], slot: 'FR' });
  };
  const launchTopCases = (stage: 'PLL' | 'OLL' | 'F2L', list: ReportView<SlowCaseStat>[]) => {
    const queue = list.slice(0, 5).map(drillCaseFromStat).filter((x): x is NonNullable<typeof x> => x !== null);
    if (!queue.length) return;
    startCaseDrill({ stage, title: `最慢 Top ${queue.length} ${stage}`, queue, slot: 'FR' });
  };

  return <section className="review-hub-page" aria-label="复盘与专项诊断">
    <header className="page-head">
      <h1>复盘与诊断</h1>
      <div className="trends-head-controls">
        <div className="seg sm" role="tablist" aria-label="复盘视图">
          <button type="button" role="tab" aria-selected={subTab === 'overview'} aria-pressed={subTab === 'overview'}
            onClick={() => setSubTab('overview')}>概览 · 三问</button>
          <button type="button" role="tab" aria-selected={subTab === 'deep'} aria-pressed={subTab === 'deep'}
            onClick={() => setSubTab('deep')}>深度拆解</button>
          <button type="button" role="tab" aria-selected={subTab === 'training'} aria-pressed={subTab === 'training'}
            onClick={() => setSubTab('training')}>专项训练</button>
        </div>
      </div>
    </header>

    {reportNotice && <p className="card muted" role="status">{reportNotice}</p>}
    {!ganFull.length ? <div className="card empty-state">
      <Icon name="trend" size={28} />
      <b>暂无 GAN 实体全还原记录</b>
      <button type="button" className="btn primary" onClick={startPractice}>开始练习</button>
    </div> : subTab === 'overview' && overview ? (
      <div className="rh-overview">
        <div className="rh-scope-bar">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="pill">{overview.scopeLabel}</span>
            <span className="muted" style={{ fontSize: 12 }}>
              有效样本 {overview.sampleCount} 把
              {overview.isSmallSample ? ' · 样本不足 10 把，已启用小样本护栏' : overview.speedVsFlow.hasPrev ? ` · 对比上一段同等 ${overview.prevSampleCount} 把` : ''}
            </span>
          </div>
          <div className="seg sm" role="group" aria-label="统计范围">
            {([['session', '最近一轮'], ['day', '最新一天'], ['last50', '近 50 把'], ['last100', '近 100 把']] as const).map(([k, lbl]) =>
              <button key={k} type="button" aria-pressed={windowKey === k} onClick={() => setWindowKey(k)}>{lbl}</button>)}
          </div>
        </div>

        {/* Q1 + Q2 Side-by-Side */}
        <div className="rh-q-grid">
          <section className="card rh-q-card" aria-label="问题一：最近稳不稳">
            <div className="rh-q-head">
              <span className="eyebrow">问题 1 · 最近稳不稳？</span>
              <span className="pill">实测事实</span>
            </div>
            <div className="rh-q1-kpis">
              <div className="sr-kpi">
                <span>整把中位数</span>
                <div className="sr-kpi-val">
                  <strong className="mono">{fmtSec(overview.stability.medianMs)}</strong>
                  {overview.stability.prevMedianMs !== null && (() => {
                    const d = overview.stability.medianMs - overview.stability.prevMedianMs;
                    return <b className={'mono ' + (d <= -50 ? 'is-fast-txt' : d >= 50 ? 'is-slow-txt' : '')}>{fmtSigned(d)}</b>;
                  })()}
                </div>
                <small className="muted">抗偶发崩局干扰</small>
              </div>
              <div className="sr-kpi">
                <span>慢把 P90</span>
                <div className="sr-kpi-val">
                  <strong className="mono">{fmtSec(overview.stability.p90Ms)}</strong>
                  {overview.stability.prevP90Ms !== null && (() => {
                    const d = overview.stability.p90Ms - overview.stability.prevP90Ms;
                    return <b className={'mono ' + (d <= -80 ? 'is-fast-txt' : d >= 80 ? 'is-slow-txt' : '')}>{fmtSigned(d)}</b>;
                  })()}
                </div>
                <small className="muted">最慢 10% 上界</small>
              </div>
              <div className="sr-kpi">
                <span>有效样本</span>
                <div className="sr-kpi-val">
                  <strong className="mono">{overview.sampleCount} 把</strong>
                </div>
                <small className="muted">IQR {fmtSec(overview.stability.iqrMs)}</small>
              </div>
            </div>
            <p className="rh-q-note">{overview.stability.summary}</p>
            {overview.stability.milestones.length > 0 && <div className="sr-milestones">
              {overview.stability.milestones.map((m, i) => m.record ? (
                <button key={i} type="button" className="sr-milestone-chip is-clickable" onClick={() => openReview(m.record!)}>
                  <b>{m.label}</b><span>{m.detail}</span><span aria-hidden="true">↗</span>
                </button>
              ) : <span key={i} className="sr-milestone-chip"><b>{m.label}</b><span>{m.detail}</span></span>)}
            </div>}
          </section>

          <section className="card rh-q-card" aria-label="问题二：是手慢还是接不上">
            <div className="rh-q-head">
              <span className="eyebrow">问题 2 · 是手慢，还是接不上？</span>
              <span className="pill">
                {overview.speedVsFlow.hasPrev ? `对比前 ${overview.prevSampleCount} 把` : '仅展示本段实测'}
              </span>
            </div>
            <div className="rh-metric-rows">
              {overview.speedVsFlow.metrics.map(m => (
                <div className="rh-metric-row" key={m.label} title={m.detail}>
                  <div>
                    <b>{m.label}</b>
                    <small className="muted">{m.prevValueText ? `上一段 ${m.prevValueText}` : m.detail}</small>
                  </div>
                  <div className="mono rh-metric-right">
                    <strong>{m.valueText}</strong>
                    {m.deltaText && <span className={m.improved === true ? 'is-fast-txt' : m.improved === false ? 'is-slow-txt' : 'muted'}>
                      {m.deltaText}
                    </span>}
                  </div>
                </div>
              ))}
            </div>
            <p className="rh-q-note">{overview.speedVsFlow.verdict}</p>
          </section>
        </div>

        {/* Q3: Single Priority Recommendation */}
        {overview.priority && <section className="card rh-priority-card" aria-label="问题三：下一轮练什么">
          <div className="rh-priority-head">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="pill signal">问题 3 · 下轮唯一优先项</span>
              <h2>{overview.priority.title}</h2>
              <span className="pill blue">{overview.priority.drillMode === 'transition' ? '建议：练衔接' : '建议：练手法'}</span>
            </div>
            {overview.priority.f2lDrillTarget && <button type="button" className="btn primary sm"
              onClick={() => startF2lOriginDrill(
                overview.priority!.f2lDrillTarget!.record,
                overview.priority!.f2lDrillTarget!.slot,
                overview.priority!.f2lDrillTarget!.mode,
              )}>
              按慢把原局开练 ▶
            </button>}
          </div>

          <div className="rh-fact-infer-grid">
            <div className="rh-box is-fact">
              <span className="eyebrow">实测事实</span>
              <p>{overview.priority.factText}</p>
            </div>
            <div className="rh-box is-infer">
              <span className="eyebrow">算法推断（供参考）</span>
              <p>{overview.priority.inferenceText}</p>
            </div>
          </div>

          {(overview.priority.fastExample || overview.priority.slowExample) && <div className="rh-pair-grid">
            {overview.priority.fastExample && <div className="rh-example-card">
              <div className="rh-example-top">
                <span className="pill emerald">快把对照</span>
                <strong className="mono">{fmtSec(overview.priority.fastExample.elapsedMs)}</strong>
                {overview.priority.fastExample.slot && <span className="muted mono">F2L · {overview.priority.fastExample.slot}</span>}
              </div>
              <p className="muted">{overview.priority.fastExample.metricSummary}</p>
              <div className="rh-example-actions">
                <button type="button" className="btn secondary sm"
                  onClick={() => openReview(overview.priority!.fastExample!.record)}>
                  看第 {overview.priority.fastExample.stepNumber} 步复盘 ↗
                </button>
              </div>
            </div>}
            {overview.priority.slowExample && <div className="rh-example-card is-slow">
              <div className="rh-example-top">
                <span className="pill signal">慢把对照</span>
                <strong className="mono">{fmtSec(overview.priority.slowExample.elapsedMs)}</strong>
                {overview.priority.slowExample.slot && <span className="muted mono">F2L · {overview.priority.slowExample.slot}</span>}
              </div>
              <p className="muted">{overview.priority.slowExample.metricSummary}</p>
              <div className="rh-example-actions">
                {overview.priority.f2lDrillTarget && <button type="button" className="btn primary sm"
                  onClick={() => startF2lOriginDrill(
                    overview.priority!.f2lDrillTarget!.record,
                    overview.priority!.f2lDrillTarget!.slot,
                    overview.priority!.f2lDrillTarget!.mode,
                  )}>
                  原局重练 ▶
                </button>}
                <button type="button" className="btn secondary sm"
                  onClick={() => openReview(overview.priority!.slowExample!.record)}>
                  看第 {overview.priority.slowExample.stepNumber} 步复盘 ↗
                </button>
              </div>
            </div>}
          </div>}
        </section>}
      </div>
    ) : subTab === 'deep' ? (
      <div className="rh-deep">
        {sessionReport && <SessionReportCard
          report={sessionReport}
          scopes={deepScopes}
          activeScope={deepScope}
          onScopeChange={id => setDeepScope(id as 'session' | 'day')}
          openReview={openReview}
          startDrill={startCaseDrill}
        />}

        {bottleneckReport && bottleneckReport.difficultySummary.solveCount >= 10 && <section className="card bottleneck-panel" aria-label="长期瓶颈与慢局面">
          <div className="bottleneck-head">
            <div>
              <h2>长期能力与瓶颈分析</h2>
              <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                最近 {bottleneckReport.difficultySummary.solveCount} 把 GAN 全还原 · 均速 {(bottleneckReport.difficultySummary.avgElapsedMs / 1000).toFixed(2)} s · 互斥归因不重复记账
              </p>
            </div>
            <div className="bottleneck-controls">
              <div className="seg sm" role="tablist" aria-label="深度视角">
                <button type="button" role="tab" aria-selected={diagTab === 'bottlenecks'} aria-pressed={diagTab === 'bottlenecks'}
                  onClick={() => setDiagTab('bottlenecks')}>瓶颈排行</button>
                <button type="button" role="tab" aria-selected={diagTab === 'cases'} aria-pressed={diagTab === 'cases'}
                  onClick={() => setDiagTab('cases')}>慢局面排行</button>
              </div>
              <select aria-label="诊断样本范围" value={diagWindow} onChange={e => setDiagWindow(Number(e.target.value))}>
                <option value="100">近 100 把</option>
                <option value="200">近 200 把</option>
                <option value="500">近 500 把</option>
              </select>
            </div>
          </div>

          {diagTab === 'bottlenecks' ? <>
            <div className="bn-list">
              {bottleneckReport.buckets.map((bucket, idx) => (
                <div className="bn-row" key={bucket.id}>
                  <div className="bn-row-top">
                    <div className="bn-row-title">
                      <span className={'bn-rank' + (idx === 0 ? ' is-top' : '')}>{idx + 1}</span>
                      <b>{bucket.title}</b>
                    </div>
                    <div className="bn-row-metrics">
                      <strong className="mono">{(bucket.avgLossMs / 1000).toFixed(2)} s</strong>
                      <span className="muted mono">{bucket.sharePct.toFixed(0)}%</span>
                    </div>
                  </div>
                  <div className="bn-bar" aria-hidden="true">
                    <i className={idx === 0 ? 'is-top' : ''} style={{ width: `${Math.max(4, Math.round(bucket.sharePct))}%` }} />
                  </div>
                  <div className="bn-row-foot">
                    <span className="bn-detail">{bucket.detail}</span>
                    {bucket.examples.length > 0 && <div className="bn-examples">
                      {bucket.examples.map((ex, i) => <button key={ex.record.id + '-' + i} type="button" className="bn-ex-btn"
                        title={`${ex.segmentLabel ?? ''} #${ex.step ?? ''} · ${ex.note}`}
                        onClick={() => openReview(ex.record)}>
                        +{(ex.lossMs / 1000).toFixed(2)}s ↗
                      </button>)}
                    </div>}
                  </div>
                </div>
              ))}
            </div>
            {bottleneckReport.slowBigrams.length > 0 && <div className="bn-bigrams">
              <div className="bn-subhead">最慢 / 高卡顿手系动作（已过滤常规快手法噪音）</div>
              <div className="bn-bigram-chips">
                {bottleneckReport.slowBigrams.map(bg => <div className="bn-bigram-chip" key={bg.key}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <b className="mono">{bg.key}</b>
                    <span className={'diag-tag ' + (bg.kind === '换手/换握' ? 'is-rot' : bg.kind === '找块回拨' ? 'is-hid' : '')}>{bg.kind}</span>
                  </div>
                  <span className="mono">P50 {Math.round(bg.p50Ms)}ms · P90 {Math.round(bg.p90Ms)}ms</span>
                  <small>{bg.count} 次 · 卡顿率 {bg.stallRatePct.toFixed(0)}%</small>
                </div>)}
              </div>
            </div>}
          </> : <div className="bn-cases">
            <div className="bn-cases-head">
              <div className="seg sm" role="tablist" aria-label="慢局面阶段">
                {(['PLL', 'OLL', 'F2L'] as const).map(stage => <button key={stage} type="button" role="tab"
                  aria-selected={caseStage === stage} aria-pressed={caseStage === stage}
                  onClick={() => setCaseStage(stage)}>
                  {stage === 'PLL' ? 'PLL 慢公式' : stage === 'OLL' ? 'OLL 慢公式' : 'F2L 慢局面'}
                </button>)}
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="muted" style={{ fontSize: 11.5 }}>出现 ≥ 3 次，按相对均速排序</span>
                {activeSlowCases.length > 0 && <button type="button" className="btn primary sm"
                  onClick={() => launchTopCases(caseStage, activeSlowCases)}>
                  连刷最慢 Top {Math.min(5, activeSlowCases.length)} ▶
                </button>}
              </div>
            </div>
            {activeSlowCases.length === 0 ? <p className="muted" style={{ fontSize: 12.5, padding: '12px 0' }}>
              当前窗口内出现 ≥ 3 次的 {caseStage} 局面不足，可切换更大范围（如近 500 把）。
            </p> : <div className="bn-case-table-wrap">
              <table className="bn-case-table" aria-label={`${caseStage} 慢局面排行`}>
                <thead>
                  <tr>
                    <th scope="col">局面</th><th scope="col">次数</th><th scope="col">均耗</th>
                    <th scope="col">观察 / 操作</th><th scope="col">步数 / 参考</th><th scope="col">较均速</th><th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {activeSlowCases.map(item => <tr key={item.id}>
                    <th scope="row"><b>{item.label}</b>{item.group && item.group !== item.label && <small className="muted"> · {item.group}</small>}</th>
                    <td className="mono">{item.count}</td>
                    <td className="mono"><strong>{(item.avgTotalMs / 1000).toFixed(2)}s</strong></td>
                    <td className="mono muted">{item.avgObsMs != null ? (item.avgObsMs / 1000).toFixed(2) : '—'} / {item.avgOpMs != null ? (item.avgOpMs / 1000).toFixed(2) : '—'}</td>
                    <td className="mono">{item.avgHtm.toFixed(1)}{item.refHtm != null ? ` / ${item.refHtm}` : ''}</td>
                    <td className={'mono ' + (item.deltaVsStageAvgMs >= 150 ? 'is-slow-txt' : '')}>{item.deltaVsStageAvgMs >= 0 ? '+' : ''}{(item.deltaVsStageAvgMs / 1000).toFixed(2)}s</td>
                    <td className="bn-case-actions">
                      {item.stage === 'F2L' && item.worstSegmentLabel.startsWith('F2L · ') ? (
                        <button type="button" className="btn primary sm bn-drill-btn"
                          onClick={() => startF2lOriginDrill(item.worstRecord, item.worstSegmentLabel.slice('F2L · '.length) as Slot, 'technique')}>
                          原局练 ▶
                        </button>
                      ) : (
                        <button type="button" className="btn primary sm bn-drill-btn" onClick={() => launchSingleCase(item)}>练 ▶</button>
                      )}
                      <button type="button" className="text-btn accent" onClick={() => openReview(item.worstRecord)}>最慢 ↗</button>
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>}
          </div>}
        </section>}
      </div>
    ) : (
      /* Sub-tab 3: Targeted Training Launcher */
      <div className="rh-training">
        <section className="card rh-train-section">
          <div className="review-card-head">
            <div>
              <h2>F2L 原局专项训练（练手法 / 练衔接）</h2>
              <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                直接复现近期对局里最慢的那组 F2L，GAN 控屏免起手连刷，实时对比上次原局差值
              </p>
            </div>
            {overview?.priority?.f2lDrillTarget && <button type="button" className="btn primary sm"
              onClick={() => startF2lOriginDrill(
                overview.priority!.f2lDrillTarget!.record,
                overview.priority!.f2lDrillTarget!.slot,
                overview.priority!.f2lDrillTarget!.mode,
              )}>
              直接练当前优先项 ▶
            </button>}
          </div>
          <div className="rh-origin-list">
            {recentOriginCandidates.map(c => (
              <div className="rh-origin-item" key={c.record.id + c.slot}>
                <div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="pill">F2L · {c.slot}</span>
                    <b>{c.caseLabel}</b>
                    <small className="muted">{new Date(c.record.date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
                  </div>
                  <div className="muted mono" style={{ fontSize: 12, marginTop: 4 }}>
                    总 {fmtSec(c.origTotalMs)} · 等 {fmtSec(c.origWaitMs)} · 回放 {c.replaySteps} 步 · 化简 {c.netSteps} 步
                  </div>
                </div>
                <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" className="btn secondary sm" onClick={() => startF2lOriginDrill(c.record, c.slot, 'technique')}>练手法</button>
                  <button type="button" className="btn primary sm" onClick={() => startF2lOriginDrill(c.record, c.slot, 'transition')}>练衔接 ▶</button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card rh-train-section">
          <div className="review-card-head">
            <div>
              <h2>OLL / PLL / F2L 公式连刷库</h2>
              <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>按标准白底绿前起手引导连刷指定公式或随机队列</p>
            </div>
          </div>
          <div className="rh-case-launchers">
            {(['PLL', 'OLL', 'F2L'] as const).map(stage => (
              <button key={stage} type="button" className="rh-launcher-tile"
                onClick={() => startCaseDrill({ stage, title: `${stage} 公式连刷`, queue: [allDrillCases(stage)[0]], slot: 'FR' })}>
                <b>{stage} 专项连刷</b>
                <span className="muted">共 {allDrillCases(stage).length} 态 · 自由选公式或随机 AUF</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    )}
  </section>;
}
