// XuShuxi — Precision Hardware Studio offline session / day coach briefing card.
import { Icon } from './Icons.tsx';
import type { CaseDrillConfig } from './CaseDrill.tsx';
import { drillCaseById, type DrillCaseItem } from './caseDrill.ts';
import type { SessionCasePain, SessionGrade, SessionReport } from './sessionReport.ts';
import type { ReportView } from './historyCoach.ts';
import type { HistoryPointer } from './historySummary.ts';
import type { TrendMetric } from './trends.ts';

const gradeTone: Record<SessionGrade, string> = {
  breakthrough: 'emerald',
  strong: 'emerald',
  steady: 'blue',
  volatile: 'amber',
  rough: 'signal',
};

const arcTone = (pattern: SessionReport['pacing']['arcPattern']) =>
  pattern === 'warmup' || pattern === 'consistent' ? 'emerald'
    : pattern === 'peaked' ? 'blue'
      : pattern === 'fatigue' ? 'signal' : '';

const fmtSec = (ms: number | null) => ms === null ? '—' : `${(ms / 1000).toFixed(2)}s`;
const fmtSigned = (ms: number | null) =>
  ms === null ? '—' : `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${(Math.abs(ms) / 1000).toFixed(2)}s`;
const deltaTone = (ms: number | null, thresh = 60) =>
  ms === null ? '' : ms <= -thresh ? 'is-fast-txt' : ms >= thresh ? 'is-slow-txt' : '';

function toDrillItem(pain: ReportView<SessionCasePain>): DrillCaseItem | null {
  const base = drillCaseById(pain.stage, pain.id);
  if (!base) return null;
  return {
    ...base,
    historicalAvgMs: pain.avgMs,
    historicalHtm: pain.worstHtm,
    historicalCount: pain.count,
  };
}

export type ReportScopeOption = { id: string; label: string };

export function SessionReportCard({
  report,
  scopes,
  activeScope,
  onScopeChange,
  onSelectStageMetric,
  openReview,
  startDrill,
}: {
  report: ReportView<SessionReport>;
  scopes: ReportScopeOption[];
  activeScope: string;
  onScopeChange: (id: string) => void;
  onSelectStageMetric?: (metric: TrendMetric) => void;
  openReview: (record: HistoryPointer) => void;
  startDrill?: (config: CaseDrillConfig) => void;
}) {
  const { overview, milestones, stageDeltas, pacing, issues, worstCases, highlights, prescriptions } = report;
  const maxIssueMs = Math.max(1, ...issues.map(i => i.avgLossMs));
  const durationText = report.durationMin !== null && report.durationMin >= 1
    ? (report.durationMin >= 60
      ? `${Math.floor(report.durationMin / 60)}h ${Math.round(report.durationMin % 60)}m`
      : `${Math.round(report.durationMin)} 分钟`)
    : null;

  const launchCaseList = (stage: 'F2L' | 'OLL' | 'PLL', ids: string[], title: string) => {
    if (!startDrill) return;
    const painMap = new Map(worstCases.filter(c => c.stage === stage).map(c => [c.id, c]));
    const queue = ids
      .map(id => {
        const pain = painMap.get(id);
        return pain ? toDrillItem(pain) : drillCaseById(stage, id);
      })
      .filter((item): item is DrillCaseItem => item !== null);
    if (!queue.length) return;
    startDrill({ stage, title, queue, slot: 'FR' });
  };

  return <section className="card session-report-card" aria-label="本轮与今日深度复盘">
    <div className="sr-head">
      <div className="sr-head-left">
        <div className="sr-title-row">
          <span className={'pill ' + gradeTone[report.grade]}>{report.gradeLabel}</span>
          <h2>{report.scopeTitle}</h2>
          <span className="muted sr-meta">
            {report.solveCount} 把{durationText ? ` · ${durationText}` : ''} · {report.scopeSubtitle}
          </span>
        </div>
        <p className="sr-headline">{report.headline}</p>
        <p className="sr-subsummary">{report.subSummary}</p>
      </div>
      <div className="sr-head-right">
        {scopes.length > 1 && <div className="seg sm" role="group" aria-label="复盘范围">
          {scopes.map(s => <button key={s.id} type="button" aria-pressed={activeScope === s.id}
            onClick={() => onScopeChange(s.id)}>{s.label}</button>)}
        </div>}
        <div className="sr-quick-jumps">
          {highlights.bestSolve && <button type="button" className="btn secondary sm"
            title={highlights.bestSolve.note}
            onClick={() => openReview(highlights.bestSolve!.record)}>
            最佳 {fmtSec(highlights.bestSolve.elapsedMs)} ↗
          </button>}
          {highlights.worstSolve && highlights.worstSolve.record.id !== highlights.bestSolve?.record.id && (
            <button type="button" className="btn secondary sm"
              title={highlights.worstSolve.note}
              onClick={() => openReview(highlights.worstSolve!.record)}>
              最重失误 {fmtSec(highlights.worstSolve.elapsedMs)} ↗
            </button>
          )}
        </div>
      </div>
    </div>

    {milestones.length > 0 && <div className="sr-milestones" aria-label="本次里程碑">
      {milestones.map((m, i) => m.record ? <button key={i} type="button" className="sr-milestone-chip is-clickable"
        onClick={() => openReview(m.record!)}>
        <Icon name="trend" size={12} /><b>{m.label}</b><span>{m.detail}</span><span aria-hidden="true">↗</span>
      </button> : <span key={i} className="sr-milestone-chip">
        <Icon name="trend" size={12} /><b>{m.label}</b><span>{m.detail}</span>
      </span>)}
    </div>}

    {/* Top 4 KPI Comparison Strip */}
    <div className="sr-kpi-grid">
      <div className="sr-kpi">
        <span>本段均速</span>
        <div className="sr-kpi-val">
          <strong className="mono">{fmtSec(overview.avgMs)}</strong>
          {overview.deltaAvgMs !== null && <b className={'mono ' + deltaTone(overview.deltaAvgMs)}>
            {fmtSigned(overview.deltaAvgMs)}
          </b>}
        </div>
        <small className="muted">
          {overview.baselineAvgMs !== null ? `基线 ${fmtSec(overview.baselineAvgMs)}` : '尚无基线'}
          {overview.bestAo5Ms !== null ? ` · Ao5 ${fmtSec(overview.bestAo5Ms)}` : ''}
        </small>
      </div>

      <div className="sr-kpi" title="逐把对比同局面/同阶段个人期望后的平均差值，剔除公式难易与签运影响，负值代表真实发挥更好">
        <span>同难度净发挥</span>
        <div className="sr-kpi-val">
          <strong className={'mono ' + deltaTone(overview.caseAdjustedDeltaMs)}>
            {fmtSigned(overview.caseAdjustedDeltaMs)}
          </strong>
        </div>
        <small className="muted">
          {overview.caseAdjustedDeltaMs === null ? '需 ≥10 把基线校准'
            : overview.caseAdjustedDeltaMs <= -100 ? '剔除签运后状态显著在线'
              : overview.caseAdjustedDeltaMs >= 100 ? '同难度下发挥略低于平时'
                : '剔除签运后发挥与近期持平'}
        </small>
      </div>

      <div className="sr-kpi" title="IQR = P75 − P25，越小越稳；大崩局为超出常规上界的明显失误局">
        <span>稳定度 (IQR)</span>
        <div className="sr-kpi-val">
          <strong className="mono">{fmtSec(pacing.iqrMs)}</strong>
          {pacing.iqrMs !== null && pacing.baselineIqrMs !== null && <b className={'mono ' + deltaTone(pacing.iqrMs - pacing.baselineIqrMs, 100)}>
            {fmtSigned(pacing.iqrMs - pacing.baselineIqrMs)}
          </b>}
        </div>
        <small className="muted">
          快局 {pacing.fastRatePct.toFixed(0)}% · 崩局 {pacing.blowupCount} 把 ({pacing.blowupRatePct.toFixed(0)}%)
        </small>
      </div>

      <div className="sr-kpi">
        <span>手速 / 步数</span>
        <div className="sr-kpi-val">
          <strong className="mono">{overview.avgTps !== null ? `${overview.avgTps.toFixed(2)} TPS` : '—'}</strong>
          {overview.avgTps !== null && overview.baselineAvgTps !== null && <b className={'mono ' + (overview.avgTps - overview.baselineAvgTps >= 0.1 ? 'is-fast-txt' : overview.avgTps - overview.baselineAvgTps <= -0.1 ? 'is-slow-txt' : '')}>
            {overview.avgTps - overview.baselineAvgTps >= 0 ? '+' : ''}{(overview.avgTps - overview.baselineAvgTps).toFixed(2)}
          </b>}
        </div>
        <small className="muted">
          {overview.avgHtm !== null ? `均 ${overview.avgHtm.toFixed(1)} 步` : '—'}
          {overview.avgRotations !== null ? ` · 转体 ${overview.avgRotations.toFixed(1)} 次` : ''}
        </small>
      </div>
    </div>

    {/* Main 2-Column Analytical Grid */}
    <div className="sr-body-grid">
      {/* Left: CFOP Stage Deltas + Pacing / Fatigue Arc */}
      <div className="sr-col">
        <div className="sr-subblock">
          <div className="sr-subhead">
            <h3>CFOP 各段涨跌</h3>
            <span className="muted">点击阶段可在下方趋势图查看走势</span>
          </div>
          <div className="sr-stage-table-wrap">
            <table className="sr-stage-table" aria-label="CFOP 各段较基线涨跌">
              <thead>
                <tr>
                  <th scope="col">阶段</th>
                  <th scope="col">本次</th>
                  <th scope="col">较基线</th>
                  <th scope="col" title="相对同局面个人期望的净差值，剔除签运影响">同态净差</th>
                  <th scope="col">TPS</th>
                </tr>
              </thead>
              <tbody>
                {stageDeltas.map(row => {
                  const clickable = onSelectStageMetric && row.stage !== 'AUF';
                  return <tr key={row.stage}>
                    <th scope="row">
                      {clickable ? <button type="button" className="text-btn"
                        onClick={() => onSelectStageMetric(row.stage as TrendMetric)}>{row.stage}</button>
                        : row.stage}
                    </th>
                    <td className="mono"><strong>{fmtSec(row.avgMs)}</strong></td>
                    <td className={'mono ' + deltaTone(row.deltaMs, 40)}
                      title={row.baselineAvgMs !== null ? `近期基线 ${fmtSec(row.baselineAvgMs)}` : undefined}>
                      {fmtSigned(row.deltaMs)}
                    </td>
                    <td className={'mono ' + deltaTone(row.caseAdjustedDeltaMs, 40)}>
                      {fmtSigned(row.caseAdjustedDeltaMs)}
                    </td>
                    <td className="mono muted">{row.avgTps !== null ? row.avgTps.toFixed(2) : '—'}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="sr-subblock">
          <div className="sr-subhead">
            <h3>状态与体能弧线</h3>
            <span className={'pill ' + arcTone(pacing.arcPattern)}>{pacing.arcLabel}</span>
          </div>
          <p className="sr-arc-summary">{pacing.arcSummary}</p>
          {pacing.blocks.length > 0 && <div className="sr-blocks" style={{ gridTemplateColumns: `repeat(${pacing.blocks.length}, minmax(0, 1fr))` }}>
            {pacing.blocks.map(block => <div className="sr-block-tile" key={block.label}>
              <span className="sr-block-label">{block.label}</span>
              <strong className="mono">{fmtSec(block.avgMs)}</strong>
              <div className="sr-block-meta mono">
                {block.caseAdjustedDeltaMs !== null && <span className={deltaTone(block.caseAdjustedDeltaMs, 80)}>
                  净差 {fmtSigned(block.caseAdjustedDeltaMs)}
                </span>}
                {block.blowupCount > 0 && <span className="is-slow-txt">崩 {block.blowupCount}</span>}
              </div>
            </div>)}
          </div>}
        </div>
      </div>

      {/* Right: Top Issues + Tonight's Worst Cases */}
      <div className="sr-col">
        <div className="sr-subblock">
          <div className="sr-subhead">
            <h3>主要失分问题（互斥归因）</h3>
            <span className="muted">对比近期基线增减</span>
          </div>
          <div className="sr-issue-list">
            {issues.slice(0, 4).map((issue, idx) => {
              const barPct = Math.max(6, Math.round((issue.avgLossMs / maxIssueMs) * 100));
              return <div className="sr-issue-row" key={issue.id}>
                <div className="sr-issue-top">
                  <b>{issue.title.replace(/\s*\([^)]*\)/g, '')}</b>
                  <div className="sr-issue-metrics mono">
                    <strong>{fmtSec(issue.avgLossMs)}/把</strong>
                    {issue.deltaMs !== null && Math.abs(issue.deltaMs) >= 20 && (
                      <span className={deltaTone(issue.deltaMs, 40)}>
                        ({fmtSigned(issue.deltaMs)})
                      </span>
                    )}
                    {issue.worstExample && <button type="button" className="bn-ex-btn"
                      title={issue.worstExample.note}
                      onClick={() => openReview(issue.worstExample!.record)}>
                      +{fmtSec(issue.worstExample.lossMs)} ↗
                    </button>}
                  </div>
                </div>
                <div className="sr-issue-bar" aria-hidden="true">
                  <i className={idx === 0 ? 'is-top' : ''} style={{ width: barPct + '%' }} />
                </div>
              </div>;
            })}
          </div>
        </div>

        <div className="sr-subblock">
          <div className="sr-subhead">
            <h3>本次最拖后腿的局面</h3>
            {startDrill && worstCases.length > 0 && (() => {
              const topStage = worstCases[0].stage;
              const stageItems = worstCases.filter(c => c.stage === topStage).slice(0, 4);
              return <button type="button" className="text-btn accent"
                onClick={() => launchCaseList(topStage, stageItems.map(c => c.id), `本次最坑 ${topStage}`)}>
                连刷这 {stageItems.length} 个 {topStage} ▶
              </button>;
            })()}
          </div>
          {worstCases.length === 0 ? <p className="muted" style={{ fontSize: 12 }}>
            本次没有明显落后于你个人同态基准的特定 F2L / OLL / PLL 局面。
          </p> : <div className="sr-case-list">
            {worstCases.map(item => <div className="sr-case-row" key={`${item.stage}|${item.id}`}>
              <div className="sr-case-main">
                <span className="pill">{item.stage}</span>
                <b>{item.label}</b>
                <small className="muted mono">×{item.count}</small>
              </div>
              <div className="sr-case-stats mono">
                <span>{fmtSec(item.avgMs)} <small className="muted">/ 均 {fmtSec(item.expectedMs)}</small></span>
                <b className="is-slow-txt">{fmtSigned(item.avgDeltaMs)}</b>
              </div>
              <div className="sr-case-actions">
                {startDrill && <button type="button" className="btn primary sm bn-drill-btn"
                  onClick={() => launchCaseList(item.stage, [item.id], item.label)}>练 ▶</button>}
                <button type="button" className="text-btn accent"
                  title={`打开最慢一把（${item.worstSegmentLabel}，用时 ${fmtSec(item.worstMs)}）`}
                  onClick={() => openReview(item.worstRecord)}>最慢 ↗</button>
              </div>
            </div>)}
          </div>}
        </div>
      </div>
    </div>

    {/* Bottom Actionable Prescriptions Strip */}
    {prescriptions.length > 0 && <div className="sr-rx-strip" aria-label="下轮训练处方">
      <div className="sr-subhead" style={{ marginBottom: 8 }}>
        <h3>下轮训练处方</h3>
        <span className="muted">基于本次实测与个人历史基准生成</span>
      </div>
      <div className="sr-rx-grid">
        {prescriptions.map((rx, i) => <div className="sr-rx-card" key={i}>
          <div className="sr-rx-top">
            <span className={'pill ' + (rx.drillCases ? 'signal' : 'blue')}>{rx.tag}</span>
            <b>{rx.title}</b>
          </div>
          <p>{rx.body}</p>
          {rx.drillCases && startDrill && <button type="button" className="btn primary sm sr-rx-btn"
            onClick={() => launchCaseList(rx.drillCases!.stage, rx.drillCases!.ids, `本轮补短 · ${rx.drillCases!.stage}`)}>
            一键连刷 {rx.drillCases.stage} ▶
          </button>}
        </div>)}
      </div>
    </div>}
  </section>;
}
