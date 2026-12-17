// XuShuxi — Precision Hardware Studio shell and training controller.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CubeView } from './CubeView.tsx';
import { GanInput, isScramblePoseTurn, normalizeMac, type Signal } from './device.ts';
import { Icon } from './Icons.tsx';
import {
  FullSolveWorkspace, Lab, Timeline, referenceFor, useFullStageReview,
  type CrossDrillDevice, type DrillMoveHandler,
} from './Lab.tsx';
import { InteractiveTrends } from './InteractiveTrends.tsx';
import { ReviewHub } from './ReviewHub.tsx';
import { CaseDrill, type CaseDrillConfig } from './CaseDrill.tsx';
import { F2lOriginDrill } from './F2lOriginDrill.tsx';
import { extractF2lOriginContext, type F2lDrillMode, type F2lOriginContext } from './f2lOriginDrill.ts';
import { createScrambleGuide, guideScramble, solveScramblePath } from './scrambleGuide.ts';
import { loadHistory, loadPersistedHistory, mergeHistory, persistHistory, readHistoryBaseline, readHistoryDetail,
  type HistoryWriteError } from './history.ts';
import { historyMetrics, type HistoryEntry, type HistoryPointer } from './historySummary.ts';
import { buildPersonalMoveModel } from './moveModel.ts';
import { buildPersonalStageBenchmark, hydrateStageBenchmark } from './stageBenchmark.ts';
import { ReplayShare } from './ReplayShare.tsx';
import { useRefs } from './useReferences.ts';
import {
  advance, estimatedSeconds, invalidate, lowerBoundSeconds, makeResult,
  newAttempt, questionStart, type Attempt, type Input, type Question, type Result,
} from './training.ts';
import { solveAverages, trendPoints } from './trends.ts';
import {
  apply as applyScramble, colorNames, colors, crossCount, example, faces, fromFacelets, fromGanFacelets,
  fromGanTurn, goal, hasPair, invert, isSolved, modeNames, netHtm, parseTurns, piecesFor, qtm, randomScramble,
  slotNames, slots, solved, toFacelets, toGanTurn, type Face, type Mode, type Slot, type Target, type Turn,
} from './cube.ts';
import { poseFreshMs } from './pose.ts';
import { recordPose, type PoseSample } from './solvePose.ts';

type Tab = 'train' | 'lab' | 'history' | 'trends' | 'review' | 'drill' | 'f2l-drill';
type ReturnTab = 'train' | 'history' | 'trends' | 'review';
type HistorySortKey = 'date' | 'elapsed' | 'tps' | 'steps';
type Motion = { before: Attempt['pattern']; move: Turn };
type MacRequest = { deviceName: string; canReadAdvertisements: boolean; resolve: (address: string | null) => void };
type DeviceProfile = { id: string; name: string; mac: string };
type GanConnector = typeof import('gan-web-bluetooth').connectGanCube;
const deviceProfileKey = 'cross-lab.gan-device-profile.v1';
let ganConnector: GanConnector | undefined;
const loadGanConnector = () => import('gan-web-bluetooth').then(({ connectGanCube }) => ganConnector = connectGanCube);
// Once loaded, a manual chooser opens directly from the click's user activation.
const openGanCube: GanConnector = (...args) => ganConnector ? ganConnector(...args) : loadGanConnector().then(open => open(...args));

function loadDeviceProfile(): DeviceProfile | null {
  try {
    const profile = JSON.parse(window.localStorage.getItem(deviceProfileKey) ?? 'null');
    if (!profile || typeof profile.id !== 'string' || !profile.id || typeof profile.mac !== 'string') return null;
    const mac = normalizeMac(profile.mac);
    return mac ? { id: profile.id, name: typeof profile.name === 'string' ? profile.name : '', mac } : null;
  } catch { return null; }
}

type RecordCfopSummary = NonNullable<ReturnType<typeof historyMetrics>['cfop']>;
const hasReplay = (record: HistoryEntry): record is Result => 'moves' in record;

const historyWriteMessages: Record<HistoryWriteError, string> = {
  quota: '历史写入失败，浏览器存储空间已满。',
  permission: '历史写入失败，浏览器存储权限受限。',
  unknown: '历史写入失败，浏览器未能保存完整记录。',
};

function MacHelp() {
  return <p className="muted">在独立的 Chrome 或 Edge 地址栏打开 <code>chrome://bluetooth-internals/#devices</code> 或{' '}
    <code>edge://bluetooth-internals/#devices</code>。转动白色面唤醒魔方，点击 Start Scan，复制对应设备的 Address。
    地址保存在此浏览器，用于自动重连。</p>;
}

function MacDialog({ request, finish }: { request: MacRequest; finish: (address: string | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [address, setAddress] = useState('');
  const normalized = normalizeMac(address);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="studio-dialog mac-modal" aria-labelledby="mac-title" onCancel={event => {
    event.preventDefault();
    finish(null);
  }}>
    <div className="dialog-head">
      <h2 id="mac-title">输入蓝牙地址</h2>
      <button type="button" className="icon-btn sm" aria-label="取消" onClick={() => finish(null)}>
        <Icon name="x" size={14} />
      </button>
    </div>
    <p className="muted">已选中 {request.deviceName}。{request.canReadAdvertisements
      ? '这次未从蓝牙广播中读到 MAC。'
      : '当前浏览器未开放蓝牙广播读取。'}</p>
    {!request.canReadAdvertisements && <p className="muted" style={{ marginTop: 6 }}>要启用自动读取，请在独立的 Chrome 地址栏打开{' '}
      <code>chrome://flags/#enable-experimental-web-platform-features</code>，设为 Enabled 后重启 Chrome，再连接。</p>}
    <div style={{ marginTop: 8 }}><MacHelp /></div>
    <form onSubmit={event => {
      event.preventDefault();
      if (normalized) finish(normalized);
    }}>
      <label>蓝牙地址 <input type="password" autoFocus value={address} onChange={event => setAddress(event.target.value)}
        placeholder="AA:BB:CC:DD:EE:FF" autoComplete="off" spellCheck={false} /></label>
      {address && !normalized && <p className="error-text">请输入 12 位十六进制数字，可带冒号或短横线。</p>}
      <div className="actions">
        <button type="button" className="btn secondary" onClick={() => finish(null)}>取消</button>
        <button className="btn primary" disabled={!normalized}>继续连接</button>
      </div>
    </form>
  </dialog>;
}

const defaults: Omit<Question, 'scramble'> = { number: 1, mode: 'Full', target: 'auto', observation: 15 };
const timeLabel = (ms: number | null) => ms === null ? '—' : (ms / 1000).toFixed(2) + ' 秒';
function elapsedLabel(result: HistoryEntry) {
  if (result.elapsedMs !== null) return timeLabel(result.elapsedMs);
  const { elapsedMs, lowerBoundMs: bound } = historyMetrics(result);
  if (elapsedMs !== null) return estimatedSeconds(elapsedMs) + ' 秒';
  return bound === null ? '缺测' : lowerBoundSeconds(bound) + ' 秒';
}
const phaseLabel = {
  idle: '已重置', scrambling: '手动打乱', capturing: '读取实体状态',
  ready: '观察中', running: '计时中', confirming: '校验中', done: '已完成', fault: '本题已中断',
};
const phasePillTone: Record<keyof typeof phaseLabel, string> = {
  idle: '',
  scrambling: 'signal',
  capturing: 'signal',
  ready: 'amber',
  running: 'blue',
  confirming: 'emerald',
  done: 'emerald',
  fault: 'danger',
};
const deviceLabels = {
  off: 'GAN i4 未连接', connecting: '正在连接', syncing: '读取实体状态',
  connected: 'GAN 已连接', fault: 'GAN 连接中断',
};
const returnLabels: Record<ReturnTab, string> = {
  train: '返回练习',
  history: '返回记录列表',
  trends: '返回趋势分析',
  review: '返回复盘',
};

function QuestionSolutions({ question, search, optimal }:
  { question: Question; search: ReturnType<typeof useRefs>; optimal: number | null }) {
  const start = useMemo(() => questionStart(question), [question]);
  const ref = search.ref;
  const xc = ref?.xc;
  const target = question.target === 'auto'
    ? slots.reduce((best, slot) => (xc?.[slot]?.routes[0]?.moves.length ?? Infinity) <
      (xc?.[best]?.routes[0]?.moves.length ?? Infinity) ? slot : best)
    : question.target;
  const slot = question.mode === 'XC' ? target : undefined;
  const group = slot ? xc?.[slot] : ref?.cross;
  const route = group?.routes[0];
  const pieces = piecesFor(slot);
  const label = slot ? 'XCross · ' + slot : 'Cross';
  const title = route?.moves.length === optimal ? label + ' 最短解' : label + ' 参考解';

  return <div className="question-solutions">
    {route ? <Timeline key={label + ':' + route.key} title={title} moves={route.moves}
      start={start} pieces={pieces} active={pieces} orientation={{ pose: route.ergonomic?.startPose }}
      stepPoses={route.ergonomic?.stepPoses} gripSummary={route.ergonomic?.gripSummary}
      displayMoves={route.ergonomic?.steps.map(s => s.displayMove)} stepPlans={route.ergonomic?.steps} compact /> : <>
      <p className="muted" aria-live="polite">{search.busy ? '正在搜索本题的路线…' :
        search.error || (group?.state === 'timeout' ? '搜索超时。' : '本次搜索未找到通过验证的解法。')}</p>
      {!search.busy && <button className="btn secondary sm" style={{ marginTop: 10 }} onClick={search.retry}>重新求解</button>}
    </>}
  </div>;
}

export default function App() {
  const [tab, setTab] = useState<Tab>('train');
  const [returnTab, setReturnTab] = useState<ReturnTab>('history');
  const [drillConfig, setDrillConfig] = useState<CaseDrillConfig | null>(null);
  const [f2lDrillState, setF2lDrillState] = useState<{ record: Result; ctx: F2lOriginContext; mode: F2lDrillMode; from: ReturnTab } | null>(null);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [source, setSource] = useState<Input>('gan');
  const input = useRef<Input>('gan');
  const autoWatchAllowed = useRef(true);
  const preferSimulation = useRef(false);
  const [attempt, showAttempt] = useState<Attempt>(() => {
    const suggestedScramble = randomScramble();
    const target = applyScramble(suggestedScramble);
    return {
      ...newAttempt({ ...defaults, scramble: [], suggestedScramble }, performance.now()),
      phase: 'scrambling',
      scrambleTarget: { pattern: target, facelets: toFacelets(target) },
    };
  });
  const current = useRef(attempt);
  const capturedPose = useRef<PoseSample[]>([]);
  const nextGesture = useRef<{ move: Turn; at: number } | null>(null);
  const drillMoveListener = useRef<DrillMoveHandler | null>(null);
  const [motion, setMotion] = useState<Motion>();
  const [replanning, setReplanning] = useState(false);
  const replanSeq = useRef(0);
  const solvingScramble = useRef(false);
  const triedScrambles = useRef(new Map<string, Turn[] | null>());
  const mounted = useRef(false);
  const [clock, setClock] = useState(performance.now());
  const [history, setHistory] = useState(loadHistory);
  const initialHistory = useRef(history);
  const historyEdited = useRef(false);
  const unchangedFileSnapshot = useRef<HistoryEntry[] | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState<false | 'file' | 'browser'>(false);
  const [fileBacked, setFileBacked] = useState(false);
  const [historyMode, setHistoryMode] = useState<'all' | Mode>('all');
  const [historySource, setHistorySource] = useState<'all' | Input>('all');
  const [historySortKey, setHistorySortKey] = useState<HistorySortKey>('date');
  const [historySortDir, setHistorySortDir] = useState<'desc' | 'asc'>('desc');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(25);
  const [deletedUndo, setDeletedUndo] = useState<{ record: HistoryEntry; index: number } | null>(null);
  const [writeError, setWriteError] = useState<HistoryWriteError | null>(null);
  const writeMessage = writeError && historyWriteMessages[writeError];
  const [resultId, setResultId] = useState<string>();
  const [review, setReview] = useState<Result>();
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const [historyNotice, setHistoryNotice] = useState('');
  const [remoteBaseline, setRemoteBaseline] = useState<{
    history: HistoryEntry[]; exclude: string;
    model: ReturnType<typeof buildPersonalMoveModel>; benchmark: ReturnType<typeof buildPersonalStageBenchmark>;
  }>();
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const [showTargets, setShowTargets] = useState(false);
  const [camera, resetCamera] = useState(0);
  const [angledView, setAngledView] = useState(true);
  const [initialProfile] = useState(loadDeviceProfile);
  const rememberedProfile = useRef(initialProfile);
  const [mac, setMac] = useState(initialProfile?.mac ?? '');
  const [macRequest, setMacRequest] = useState<MacRequest | null>(null);
  const [help, setHelp] = useState('');
  const [, changed] = useState(0);
  const result = resultId ? history.find((r): r is Result => r.id === resultId && hasReplay(r)) : undefined;
  const q = attempt.question;
  const physicalFull = source === 'gan' && q.mode === 'Full';
  const quickAlignment = q.mode === 'Full' ? 'whiteTop' : undefined;
  const quickAlignmentLabel = quickAlignment ? '白顶绿前' : '白底绿前';
  const fullResult = q.mode === 'Full' ? result : undefined;
  const activeReviewTarget = tab === 'lab'
    ? (review?.question.mode === 'Full' && review.source === 'gan' ? review : undefined)
    : tab === 'train'
      ? (fullResult?.source === 'gan' ? fullResult : undefined)
      : undefined;
  const refQuestion = review?.question ?? q;
  const needCrossRef = !!review || (!physicalFull || !!q.facelets) && attempt.phase !== 'idle';
  const needCrossModel = needCrossRef && refQuestion.mode !== 'Full';
  const exclude = activeReviewTarget?.id ?? '';
  const baselineNeeded = !!activeReviewTarget || needCrossModel;
  useEffect(() => {
    if (!baselineNeeded || !fileBacked) return;
    const controller = new AbortController();
    void readHistoryBaseline(exclude, controller.signal).then(({ model, benchmark }) => {
      if (!controller.signal.aborted) setRemoteBaseline({
        history, exclude, model: { ...model, buckets: new Map(model.buckets) },
        benchmark: hydrateStageBenchmark(benchmark),
      });
    }).catch(() => {});
    return () => controller.abort();
  }, [baselineNeeded, exclude, fileBacked, history]);
  const localBaseline = useMemo(() => {
    if (!baselineNeeded || fileBacked) return;
    const details = history.filter(hasReplay);
    return { model: buildPersonalMoveModel(details, { excludeId: exclude }),
      benchmark: activeReviewTarget ? buildPersonalStageBenchmark(details, { excludeId: exclude }) : undefined };
  }, [activeReviewTarget, baselineNeeded, exclude, fileBacked, history]);
  const baseline = fileBacked && remoteBaseline?.exclude === exclude && remoteBaseline.history === history
    ? remoteBaseline : localBaseline;
  const activeMoveModel = activeReviewTarget ? baseline?.model : undefined;
  const activeStageBenchmark = activeReviewTarget ? baseline?.benchmark : undefined;
  const crossMoveModel = needCrossModel ? baseline?.model : undefined;
  const fullReview = useFullStageReview(
    fullResult,
    fullResult && fullResult === activeReviewTarget ? activeMoveModel : undefined,
    fullResult && fullResult === activeReviewTarget ? activeStageBenchmark : undefined,
  );
  const search = useRefs(refQuestion, needCrossRef, crossMoveModel);
  const receiver = useRef<(signal: Signal) => void>(() => {});
  const [device] = useState(() => {
    const instance = new GanInput(signal => receiver.current(signal), () => changed(n => n + 1), initialProfile?.id);
    instance.armScrambleAlignment(true);
    return instance;
  });
  const deviceStatus = device.status;
  const verifiedId = device.rememberedId;
  const verifiedMac = device.rememberedMac;
  const verifiedName = device.rememberedName;
  const macForDevice = (id: string) => rememberedProfile.current?.id === id ? rememberedProfile.current.mac : '';

  function commit(a: Attempt) {
    current.current = a;
    showAttempt(a);
  }
  function editHistory(update: (items: HistoryEntry[]) => HistoryEntry[]) {
    historyEdited.current = true;
    setHistory(update);
  }
  function cancelReplan() {
    replanSeq.current++;
    setReplanning(false);
  }
  function resetAttemptView() {
    device.cancelVerification();
    cancelReplan();
    triedScrambles.current.clear();
    capturedPose.current = [];
    nextGesture.current = null;
    setResultId(undefined);
    setMotion(undefined);
    setClock(performance.now());
  }
  function readPhysicalPattern() {
    return device.status === 'connected' && device.physical
      ? fromFacelets(fromGanFacelets(toFacelets(device.physical))) : null;
  }
  function pendingScramble(question: Question) {
    // Keep the assigned scramble separate from the route shown to the player.
    const suggestedScramble = question.suggestedScramble ?? randomScramble();
    const target = applyScramble(suggestedScramble);
    return { ...newAttempt({ ...question, facelets: undefined, scramble: [], suggestedScramble }, performance.now()),
      scrambleTarget: { pattern: target, facelets: toFacelets(target) } };
  }
  function syncScramble(a: Attempt, pattern: Attempt['pattern'], firstMove?: Turn): Attempt {
    const facelets = toFacelets(pattern);
    const prior = firstMove ? pattern.applyMove(invert([firstMove])[0]) : pattern;
    const previousGuide = a.scrambleGuide;
    let guide = previousGuide ?? createScrambleGuide(a.question.suggestedScramble ?? [], prior);
    if (firstMove && (!previousGuide || toFacelets(a.pattern) === toFacelets(prior))) {
      guide = guideScramble(guide, facelets, firstMove);
    } else if (previousGuide && toFacelets(a.pattern) !== facelets) {
      // A snapshot that skipped turns can establish a checkpoint, but can't recover an undo path.
      guide = { ...guide, checkpoint: guide.checkpoints.get(facelets), correction: [] };
    }
    if (firstMove && (!guide.checkpoint || guide.correction.length)) device.discardInitialScrambleVote();
    return { ...a, pattern, scrambleGuide: guide, phase: 'scrambling', scrambleStart: undefined, error: '' };
  }
  function verifyScrambleStart(a: Attempt, intent: 'target' | 'custom') {
    cancelReplan();
    commit({ ...a, error: '', phase: 'capturing', scrambleStart: intent });
    device.verifyState(performance.now(), 'start');
  }
  function continueScramble(a: Attempt) {
    const guide = a.scrambleGuide;
    if (device.ready && guide?.checkpoint && guide.checkpoint.step === guide.formula.length &&
        !guide.correction.length && a.scrambleTarget?.facelets === toFacelets(a.pattern)) {
      verifyScrambleStart(a, 'target');
      return;
    }
    commit(a);
    maybeReplanScramble();
  }
  function replanReason(a: Attempt) {
    if (a.phase !== 'scrambling' || !a.scrambleTarget || !a.scrambleGuide) return;
    if (!a.scrambleGuide.checkpoint) return 'unmatched';
    if (a.scrambleGuide.correction.length > 3) return 'deviation';
  }
  function applyScramblePlan(start: Attempt['pattern'], moves: Turn[]) {
    const a = current.current;
    const reason = replanReason(a);
    if (!reason || !a.scrambleGuide) return;
    const plan = createScrambleGuide(moves, a.pattern, start);
    if (!plan.checkpoint || plan.targetFacelets !== a.scrambleTarget?.facelets) return;
    const oldRemaining = a.scrambleGuide.correction.length +
      (a.scrambleGuide.formula.length - (a.scrambleGuide.checkpoint?.step ?? 0));
    const remaining = moves.length - plan.checkpoint.step - Number(plan.checkpoint.otherDone !== undefined);
    if (reason === 'deviation' && remaining >= oldRemaining) return;
    continueScramble({ ...a, scrambleGuide: plan });
  }
  function maybeReplanScramble() {
    const a = current.current;
    const target = a.scrambleTarget;
    if (input.current !== 'gan' || device.status !== 'connected' || !target || !replanReason(a)) {
      setReplanning(false);
      return;
    }
    const start = a.pattern;
    const key = target.facelets + ':' + toFacelets(start);
    const cached = triedScrambles.current.get(key);
    if (cached !== undefined) {
      setReplanning(false);
      if (cached) applyScramblePlan(start, cached);
      return;
    }
    setReplanning(true);
    if (solvingScramble.current) return;
    solvingScramble.current = true;
    const seq = ++replanSeq.current;
    // Serialize solver calls. After a turn, reuse this route only at a matching checkpoint.
    void solveScramblePath(start, target.pattern).catch(() => null).then(moves => {
      if (!mounted.current || seq !== replanSeq.current || current.current.scrambleTarget !== target ||
          input.current !== 'gan' || device.status !== 'connected' || current.current.phase !== 'scrambling') return;
      triedScrambles.current.set(key, moves);
      const actual = readPhysicalPattern();
      if (actual && toFacelets(current.current.pattern) !== toFacelets(actual)) {
        const refreshed = syncScramble(current.current, actual);
        if (!moves || !replanReason(refreshed)) {
          continueScramble(refreshed);
          return;
        }
        commit(refreshed);
      }
      if (moves) applyScramblePlan(start, moves);
    }).finally(() => {
      solvingScramble.current = false;
      // If the cube left the candidate path, try only the latest eligible state.
      if (mounted.current) maybeReplanScramble();
    });
  }
  function restart(question = current.current.question, ready?: Extract<Signal, { type: 'ready' }>) {
    const fullPhysical = input.current === 'gan' && question.mode === 'Full';
    const active = current.current;
    const pattern = fullPhysical ? readPhysicalPattern() : null;
    if (ready && pattern && active.scrambleTarget && !question.facelets) {
      // Becoming ready must preserve the current route and the initial alignment vote.
      if (active.phase !== 'capturing')
        continueScramble(syncScramble(active, pattern, ready.scrambleMove && fromGanTurn(ready.scrambleMove)));
      return;
    }
    resetAttemptView();
    if (!ready) device.armScrambleAlignment(fullPhysical);
    if (fullPhysical) {
      const pending = pendingScramble(question);
      if (device.ready) {
        commit({ ...pending, phase: 'capturing', pattern: pattern ?? pending.pattern });
        device.verifyState(performance.now(), 'prepare');
      } else if (pattern) {
        continueScramble(syncScramble(pending, pattern));
      } else {
        commit({ ...pending, phase: 'scrambling' });
      }
      return;
    }
    commit(newAttempt({ ...question, facelets: undefined, suggestedScramble: undefined, scramble: question.scramble.length
      ? question.scramble : randomScramble() }, performance.now()));
  }
  function activateGanInput() {
    input.current = 'gan';
    setSource('gan');
    restart();
  }
  function resetState() {
    resetAttemptView();
    device.armScrambleAlignment(physicalFull);
    if (physicalFull) {
      commit({ ...pendingScramble(q), pattern: current.current.pattern, phase: 'capturing' });
      device.verifyState(performance.now(), 'reset');
    } else {
      commit({ ...newAttempt(q, performance.now()), pattern: solved, phase: 'idle' });
    }
  }
  function captureStart() {
    const before = current.current;
    if (!device.ready || before.phase !== 'scrambling') return;
    verifyScrambleStart(before, 'custom');
  }
  function beginPhysicalAttempt(question: Question, facelets: string, at: number) {
    device.finalizeScramblePose(at);
    device.armScrambleAlignment(false);
    const read = newAttempt({ ...question, facelets }, at);
    capturedPose.current = [];
    const poseAge = at - device.pose.lastAt;
    if (device.pose.aligned && poseAge >= 0 && poseAge <= 200)
      recordPose(capturedPose.current, device.pose.lastAt, device.pose.basis, device.pose.orientation);
    setMotion(undefined);
    setClock(at);
    commit(read);
  }
  function finish(src: Input) {
    const completed = current.current;
    const r = makeResult(completed, src, crypto.randomUUID(), Date.now());
    if (!r) return;
    if (src === 'gan' && r.question.mode === 'Full') {
      // Store browser clock offsets on the same timeline as MoveEntry.at.
      r.poseSamples = capturedPose.current.filter(sample => sample[0] <= completed.lastAt!)
        .map(([at, ...sample]) => [Math.round(at - completed.firstAt!), ...sample]);
      capturedPose.current = [];
    }
    editHistory(items => [{ ...r, reference: referenceFor(review ? null : search.ref, r) }, ...items]);
    setResultId(r.id);
    commit({ ...current.current, phase: 'done' });
  }
  function turn(move: Turn, at: number, src: Input, cubeAt?: number | null, recovered = false) {
    if (input.current !== src) return;
    const before = current.current;
    // Only fresh physical turns after completion can request the next question.
    if (before.phase === 'done' && src === 'gan' && device.ready) {
      const first = nextGesture.current;
      nextGesture.current = recovered ? null : { move, at };
      if (!recovered && first && at >= first.at && at - first.at <= 1200 &&
          !first.move.endsWith('2') && invert([first.move])[0] === move) nextQuestion();
      return;
    }
    if (src === 'gan' && (before.phase === 'scrambling' || before.phase === 'capturing')) {
      const pattern = before.pattern.applyMove(move);
      const facelets = toFacelets(pattern);
      const guide = before.scrambleGuide && guideScramble(before.scrambleGuide, facelets, move);
      if (before.phase === 'scrambling' && !recovered && isScramblePoseTurn(move) &&
          before.scrambleGuide?.checkpoint && !before.scrambleGuide.correction.length && guide?.checkpoint && !guide.correction.length) {
        device.voteScramblePose(move, at);
      } else device.discardInitialScrambleVote();
      setMotion({ before: before.pattern, move });
      const updated = { ...before, error: '', pattern, scrambleGuide: guide };
      if (before.phase === 'scrambling') continueScramble(updated);
      else commit(updated);
      return;
    }
    if (src === 'gan' && !recovered && at < Math.floor(before.readyAt)) return;
    const next = advance(before, move, Math.max(before.lastAt ?? 0, at), cubeAt, recovered);
    if (next === before) return;
    setClock(performance.now());
    setMotion({ before: before.pattern, move });
    commit(next);
    if (next.phase === 'confirming') {
      if (src === 'sim') finish(src);
      else device.verifyState(performance.now(), 'finish');
    }
  }
  receiver.current = event => {
    if (event.type === 'move' && drillMoveListener.current) {
      nextGesture.current = null;
      if (!event.recovered && !device.pose.aligned) device.align(event.at);
      drillMoveListener.current(fromGanTurn(event.move), event.at, event.cubeAt, event.recovered);
      return;
    }
    if (input.current !== 'gan') return;
    if (event.type === 'pose') {
      const { question, phase, readyAt } = current.current;
      if (question.mode === 'Full' && (phase === 'ready' || phase === 'running') && event.at >= Math.floor(readyAt))
        recordPose(capturedPose.current, event.at, event.basis, event.orientation);
      return;
    }
    if (event.type === 'lost') {
      cancelReplan();
      device.armScrambleAlignment(current.current.question.mode === 'Full');
      commit(invalidate(current.current, event.reason));
      return;
    }
    if (event.type === 'ready') {
      restart(current.current.question, event);
      setHelp('');
      return;
    }
    if (event.type === 'move') turn(fromGanTurn(event.move), event.at, 'gan', event.cubeAt, event.recovered);
    if (event.type === 'verified') {
      if (event.purpose === 'finish') return finish('gan');
      const before = current.current;
      if (before.phase !== 'capturing') return;
      const facelets = fromGanFacelets(event.facelets);
      const pattern = fromFacelets(facelets);
      if (event.purpose === 'start') {
        const custom = before.scrambleStart === 'custom';
        if (custom ? !isSolved(pattern) : facelets === before.scrambleTarget?.facelets) {
          beginPhysicalAttempt(before.question, facelets, performance.now());
          return;
        }
        const error = custom ? '请先手动打乱实体魔方。' : '核对时局面已变化，请继续打乱。';
        setMotion(undefined);
        continueScramble({ ...syncScramble(before, pattern), error });
        return;
      }
      setMotion(undefined);
      continueScramble(syncScramble(before, pattern));
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; replanSeq.current++; };
  }, []);
  useEffect(() => {
    const a = current.current;
    if (input.current !== 'gan' || !a.scrambleTarget || a.question.facelets ||
        (a.phase !== 'scrambling' && a.phase !== 'fault')) return;
    // FACELETS arrives before readiness. Prepare the route from that snapshot
    // even while the cube is waiting for alignment or its first proven turn.
    if (device.ready && a.scrambleGuide) return;
    const pattern = readPhysicalPattern();
    if (pattern && (a.phase === 'fault' || !a.scrambleGuide || toFacelets(pattern) !== toFacelets(a.pattern)))
      continueScramble(syncScramble(a, pattern));
  }, [device, deviceStatus, device.physical]);
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = performance.now();
      device.tick(now);
      setClock(now);
    }, 180);
    return () => window.clearInterval(id);
  }, [device]);
  useEffect(() => {
    let mounted = true;
    void loadGanConnector().then(open => {
      if (mounted && autoWatchAllowed.current && device.hasLastDevice) device.startAutoWatch(open, macForDevice);
    }).catch(() => {});
    return () => { mounted = false; device.stopAutoWatch(); };
  }, [device]);
  useEffect(() => {
    if (deviceStatus !== 'connected' || device.status !== 'connected') return;
    if (verifiedId && verifiedMac) {
      const previous = rememberedProfile.current;
      const profile = { id: verifiedId, name: verifiedName, mac: verifiedMac };
      if (previous?.id !== profile.id || previous.mac !== profile.mac || previous.name !== profile.name) {
        rememberedProfile.current = profile;
        setMac(profile.mac);
        try { window.localStorage.setItem(deviceProfileKey, JSON.stringify(profile)); } catch { /* In-tab reconnect is still available. */ }
      }
    }
    if (autoWatchAllowed.current) device.startAutoWatch(openGanCube, macForDevice);
    const active = current.current;
    // A background connection can take over an untouched question only.
    if (!preferSimulation.current && input.current === 'sim' && tab === 'train' && active.firstAt === null &&
        (active.phase === 'ready' || active.phase === 'idle')) activateGanInput();
  }, [device, deviceStatus, verifiedId, verifiedMac, verifiedName]);
  useEffect(() => {
    let cancelled = false;
    const fallback = initialHistory.current;
    void loadPersistedHistory(fallback).then(({ records: restored, fileBacked, shouldSeedFile }) => {
      if (cancelled) return;
      if (restored !== null) {
        if (fileBacked && !shouldSeedFile) unchangedFileSnapshot.current = restored;
        setHistory(items => {
          if (items === fallback) return restored;
          const currentIds = new Set(items.map(record => record.id));
          const initialById = new Map(fallback.map(record => [record.id, record]));
          const retained = restored.filter(record => !initialById.has(record.id) || currentIds.has(record.id));
          const retainedIds = new Set(retained.map(record => record.id));
          const edits = fileBacked ? items.filter(record => !initialById.has(record.id) ||
            (retainedIds.has(record.id) && initialById.get(record.id) !== record)) : items;
          return mergeHistory(edits, retained);
        });
        setReview(open => restored.find((record): record is Result => record.id === open?.id && hasReplay(record)) ?? open);
        setDeletedUndo(undo => {
          const stored = restored.find(record => record.id === undo?.record.id);
          return undo && stored ? { ...undo, record: mergeHistory([undo.record], [stored])[0] } : undo;
        });
      }
      setFileBacked(fileBacked);
      setHistoryLoaded(fileBacked ? 'file' : 'browser');
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!historyLoaded || (historyLoaded === 'browser' && !history.length && !historyEdited.current)) return;
    let stale = false;
    const reportFailure = historyEdited.current;
    const writeFile = history !== unchangedFileSnapshot.current;
    // Hold the original row on disk during the undo window, even when only its summary is loaded.
    const snapshot = deletedUndo ? mergeHistory(history, [deletedUndo.record]) : history;
    unchangedFileSnapshot.current = null;
    const isInitial = history === initialHistory.current;
    let timer = 0;
    const raf = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        if (stale) return;
        void persistHistory(snapshot, isInitial, writeFile).then(saved => {
          if (stale) return;
          if (saved.fileBacked !== undefined) setFileBacked(saved.fileBacked);
          if (reportFailure) setWriteError(saved.ok ? null : saved.reason);
        });
      }, 0);
    });
    return () => {
      stale = true;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [deletedUndo, history, historyLoaded]);
  useEffect(() => {
    if (!deletedUndo) return;
    const id = window.setTimeout(() => setDeletedUndo(null), 6000);
    return () => window.clearTimeout(id);
  }, [deletedUndo]);
  useEffect(() => {
    const currentResult = review ?? result;
    const ref = search.ref;
    if (!currentResult || !ref) return;
    const updated = referenceFor(ref, currentResult);
    setHistory(items => {
      const saved = items.find(item => item.id === currentResult.id);
      if (!saved || JSON.stringify(saved.reference) === JSON.stringify(updated)) return items;
      return items.map(item => item.id === saved.id ? { ...currentResult, reference: updated } : item);
    });
  }, [result, review, search.ref]);

  useEffect(() => {
    if (!deviceOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setDeviceOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deviceOpen]);

  function chooseTab(next: Tab) {
    detailRequest.current?.abort();
    setHistoryNotice('');
    if (next !== 'lab') setReview(undefined);
    setTab(next);
  }
  function connect(preferLast = true) {
    if (device.status === 'connecting' || device.status === 'syncing') return;
    let address = mac;
    if (!preferLast) {
      if (normalizeMac(address) === rememberedProfile.current?.mac) address = '';
      device.forgetDevice();
      rememberedProfile.current = null;
      setMac(address);
      try { window.localStorage.removeItem(deviceProfileKey); } catch { /* Storage can be unavailable. */ }
      if (device.status === 'connected') void device.disconnect();
    }
    preferSimulation.current = false;
    autoWatchAllowed.current = true;
    if (device.status === 'connected') {
      device.startAutoWatch(openGanCube, macForDevice);
      if (input.current === 'sim') {
        activateGanInput();
        chooseTab('train');
        setDeviceOpen(false);
      } else setDeviceOpen(true);
      return;
    }
    device.stopAutoWatch();
    activateGanInput();
    commit(invalidate(current.current, '等待 GAN 输入验证和姿态对齐。'));
    setHelp('');
    void device.connect(address, openGanCube, (deviceName, canReadAdvertisements) =>
      new Promise(resolve => setMacRequest({ deviceName, canReadAdvertisements, resolve })), preferLast ? 'preferred' : 'picker');
  }
  function disconnect() {
    autoWatchAllowed.current = false;
    void device.disconnect();
  }
  function simulate() {
    preferSimulation.current = true;
    if (input.current === 'sim') return;
    input.current = 'sim';
    setSource('sim');
    setHelp('');
    restart();
  }
  function nextQuestion() {
    detailRequest.current?.abort();
    setHistoryNotice('');
    setReview(undefined);
    const question = current.current.question;
    restart({ ...question, number: question.number + 1, suggestedScramble: undefined, scramble: question.mode === 'Full' && input.current === 'gan'
      ? [] : randomScramble() });
  }
  async function withReplay(pointer: HistoryPointer, use: (record: Result) => void) {
    detailRequest.current?.abort();
    const cached = history.find((record): record is Result => record.id === pointer.id && hasReplay(record));
    const local = 'moves' in pointer ? pointer as Result : cached;
    if (local) { setHistoryNotice(''); use(local); return; }
    const controller = new AbortController();
    detailRequest.current = controller;
    setHistoryNotice('正在读取这把的回放…');
    try {
      const record = await readHistoryDetail(pointer, controller.signal);
      if (!controller.signal.aborted) { setHistoryNotice(''); use(record); }
    } catch {
      if (!controller.signal.aborted) setHistoryNotice('这把回放暂时读不到，请重试。');
    }
  }
  function showLab(record: HistoryPointer, from: ReturnTab = 'history') {
    void withReplay(record, replay => {
      setReturnTab(from);
      setReview(replay);
      setTab('lab');
    });
  }
  function openF2lOriginDrill(record: HistoryPointer, slot?: Slot, mode: F2lDrillMode = 'transition', from: ReturnTab = 'review') {
    void withReplay(record, replay => {
      const ctx = extractF2lOriginContext(replay, slot);
      if (!ctx) return;
      setF2lDrillState({ record: replay, ctx, mode, from });
      setTab('f2l-drill');
    });
  }
  function deleteRecord(record: HistoryEntry) {
    const index = history.findIndex(item => item.id === record.id);
    if (index < 0) return;
    editHistory(items => items.filter(item => item.id !== record.id));
    if (resultId === record.id) setResultId(undefined);
    if (review?.id === record.id) setReview(undefined);
    setDeletedUndo({ record, index });
  }
  function undoDelete() {
    if (!deletedUndo) return;
    editHistory(items => {
      const next = [...items];
      next.splice(Math.min(deletedUndo.index, next.length), 0, deletedUndo.record);
      return next;
    });
    setDeletedUndo(null);
  }

  const simMove = (m: Turn) => turn(m, performance.now(), 'sim');
  useEffect(() => {
    if (tab !== 'train' || source !== 'sim' || deviceOpen) return;
    const keydown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey ||
        (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName))) return;
      const f = e.key.toUpperCase();
      if (!faces.includes(f as Face)) return;
      e.preventDefault();
      simMove((f + (e.shiftKey ? "'" : '')) as Turn);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  const poseLabel = device.poseLabel(clock);
  const checkpoint = attempt.scrambleGuide?.checkpoint;
  const correction = attempt.scrambleGuide?.correction ?? [];
  const scrambleFormula = attempt.scrambleGuide?.formula ?? q.suggestedScramble ?? [];
  const totalScrambleSteps = scrambleFormula.length;
  const showScrambleGuidance = device.ready || attempt.phase === 'capturing' || replanning;
  const checkedSteps = checkpoint ? checkpoint.step + Number(checkpoint.otherDone !== undefined) : 0;
  const scramblePct = totalScrambleSteps > 0 ? Math.min(100, Math.round((checkedSteps / totalScrambleSteps) * 100)) : 0;

  const livePhysicalPattern = useMemo(() => device.status === 'connected' && device.physical
    ? fromFacelets(fromGanFacelets(toFacelets(device.physical))) : null, [device.status, device.physical]);
  const devicePattern = physicalFull ? livePhysicalPattern : null;
  const awaitingPhysical = physicalFull && (!devicePattern || (attempt.phase === 'capturing' && !attempt.scrambleGuide));
  const aligned = source === 'gan' && device.pose.aligned;
  const orientation = useMemo(() => aligned ? { pose: device.pose.orientation, angledView } : undefined,
    [aligned, device.pose.orientation, angledView]);
  const [drillSubscribed, setDrillSubscribed] = useState(false);
  const canAlign = device.status === 'connected' && !!device.pose.latest && clock - device.pose.lastAt <= poseFreshMs;
  const drillCalibration = useMemo(() => device.status === 'connected' ? {
    canStart: canAlign,
    start: () => device.armScrambleAlignment(false),
    confirm: (displayed: Parameters<GanInput['align']>[1]) => device.align(performance.now(), displayed),
  } : undefined, [device, device.status, canAlign]);
  const crossDrillDevice = useMemo<CrossDrillDevice>(() => ({
    connected: device.status === 'connected' || device.ready,
    pose: device.pose.aligned ? device.pose.orientation : undefined,
    poseAligned: device.pose.aligned,
    poseLabel,
    pattern: livePhysicalPattern ?? undefined,
    canAlign,
    calibration: drillCalibration,
    alignWhiteBottom: (at = performance.now()) => device.align(at),
    connect: () => connect(),
    subscribe: handler => {
      drillMoveListener.current = handler;
      setDrillSubscribed(!!handler);
      if (handler) {
        nextGesture.current = null;
        device.armScrambleAlignment(false);
      }
    },
  }), [device, device.status, device.ready, device.pose.aligned, device.pose.orientation, poseLabel, livePhysicalPattern, canAlign, drillCalibration]);

  // Auto-calibrate live GAN pose to white-bottom green-front whenever a drill screen is active.
  useEffect(() => {
    if (!drillSubscribed || device.status !== 'connected' || device.pose.aligned || !canAlign) return;
    device.align(performance.now());
  }, [drillSubscribed, device, device.status, device.pose.aligned, canAlign]);
  const allowed = source === 'sim' || device.ready;
  const timer = attempt.phase === 'done' ? (result ? elapsedLabel(result) : '—') :
    attempt.phase === 'ready' ? timeLabel(Math.max(0, q.observation * 1000 - (clock - attempt.readyAt))) :
    attempt.phase === 'running' ? timeLabel(Math.max(0, clock - (attempt.firstAt ?? clock))) :
    attempt.phase === 'confirming' ? timeLabel((attempt.lastAt ?? 0) - (attempt.firstAt ?? 0)) : '—';
  const count = crossCount(attempt.pattern);
  const accomplished = slots.filter(slot => hasPair(attempt.pattern, slot));
  const highlights = useMemo(() => showTargets && q.mode !== 'Full'
    ? piecesFor(q.mode === 'Cross' ? undefined : q.target === 'auto' ? 'FR' : q.target) : [],
    [showTargets, q.mode, q.target]);

  const filteredHistory = useMemo(() => history.filter(r =>
    (historyMode === 'all' || r.question.mode === historyMode) &&
    (historySource === 'all' || r.source === historySource),
  ), [history, historyMode, historySource]);

  const recordsSummary = useMemo(() => {
    if (tab !== 'history') {
      return {
        pbId: null as string | null,
        pbLabel: '—',
        ao5Label: '—',
        avgTpsLabel: '—',
        cfopMap: new Map<string, RecordCfopSummary>(),
      };
    }
    const fullRecords = history.filter(r => r.question.mode === 'Full' && r.achieved === 'Full')
      .sort((a, b) => a.date - b.date);
    let pbId: string | null = null;
    let pbMs = Infinity;
    let tpsSum = 0;
    let tpsCount = 0;
    const cfopMap = new Map<string, RecordCfopSummary>();

    for (const r of fullRecords) {
      if (r.elapsedMs !== null && r.elapsedMs < pbMs) {
        pbMs = r.elapsedMs;
        pbId = r.id;
      }
      const summary = historyMetrics(r).cfop;
      if (!summary) continue;
      if (summary.tps !== null) {
        tpsSum += summary.tps;
        tpsCount++;
      }
      cfopMap.set(r.id, summary);
    }
    const pts = trendPoints(fullRecords, 'elapsed', 30);
    const latestAo5 = pts.at(-1)?.ao5 ?? null;
    return {
      pbId,
      pbLabel: pbId ? (pbMs / 1000).toFixed(2) + ' 秒' : '—',
      ao5Label: latestAo5 !== null ? latestAo5.toFixed(2) + ' 秒' : '—',
      avgTpsLabel: tpsCount ? (tpsSum / tpsCount).toFixed(2) : '—',
      cfopMap,
    };
  }, [history, tab]);

  const sortedHistory = useMemo(() => {
    if (tab !== 'history') return [];
    const dir = historySortDir === 'asc' ? 1 : -1;
    const valOf = (r: HistoryEntry): number | null => {
      if (historySortKey === 'date') return r.date;
      const metrics = historyMetrics(r);
      if (historySortKey === 'elapsed') return metrics.elapsedMs;
      const cfop = recordsSummary.cfopMap.get(r.id);
      if (historySortKey === 'tps') {
        if (cfop?.tps != null) return cfop.tps;
        const ms = metrics.elapsedMs;
        return ms != null && ms > 0 ? (metrics.rawSteps * 1000) / ms : null;
      }
      return cfop?.steps ?? metrics.htm;
    };
    return [...filteredHistory].sort((a, b) => {
      const av = valOf(a), bv = valOf(b);
      if (av === null && bv === null) return b.date - a.date;
      if (av === null) return 1;
      if (bv === null) return -1;
      return (av - bv) * dir || (b.date - a.date);
    });
  }, [tab, filteredHistory, historySortKey, historySortDir, recordsSummary.cfopMap]);

  const totalHistoryPages = Math.max(1, Math.ceil(sortedHistory.length / historyPageSize));
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);
  const pagedHistory = useMemo(
    () => sortedHistory.slice((safeHistoryPage - 1) * historyPageSize, safeHistoryPage * historyPageSize),
    [sortedHistory, safeHistoryPage, historyPageSize],
  );

  function toggleHistorySort(key: HistorySortKey) {
    if (historySortKey === key) {
      setHistorySortDir(d => d === 'desc' ? 'asc' : 'desc');
    } else {
      setHistorySortKey(key);
      setHistorySortDir(key === 'elapsed' || key === 'steps' ? 'asc' : 'desc');
    }
    setHistoryPage(1);
  }

  const fullReviewAverages = useMemo(() => fullReview ? solveAverages(history, fullReview.result) : undefined, [history, fullReview]);
  const labAverages = useMemo(() => review ? solveAverages(history, review) : undefined, [history, review]);

  const statusText = allowed ? phaseLabel[attempt.phase] : device.status === 'fault' ? '本题已中断' : '等待设备就绪';
  const statusPill = allowed ? phasePillTone[attempt.phase] : device.status === 'fault' ? 'danger' : 'amber';
  const connectionLabel = device.autoReconnecting ? '正在自动重连' : device.autoWatching ? '等待魔方唤醒' : deviceLabels[deviceStatus];
  const deviceName = verifiedName || rememberedProfile.current?.name || device.name;
  const dotClass = deviceStatus === 'connected' ? 'dot on' : (device.status === 'connecting' || device.status === 'syncing') ? 'dot busy'
    : device.status === 'fault' ? 'dot fault' : 'dot';

  const isScrambleCockpit = !result && physicalFull && !q.facelets &&
    (attempt.phase === 'scrambling' || attempt.phase === 'capturing' || (attempt.phase === 'fault' && !attempt.moves.length));
  const isZen = tab === 'train' && !result && attempt.phase === 'running';

  const calibrationProp = source === 'gan' && device.status === 'connected' ? {
    canStart: canAlign,
    start: () => device.armScrambleAlignment(false),
    confirm: (displayed: Parameters<GanInput['align']>[1]) => device.align(performance.now(), displayed),
  } : undefined;

  return <div className={'app-shell' + (isZen ? ' is-zen' : '')}>
    {macRequest && <MacDialog request={macRequest} finish={address => {
      macRequest.resolve(address);
      setMacRequest(null);
    }} />}

    <header className="studio-header">
      <button className="brand" onClick={() => chooseTab('train')}>
        <span className="brand-mark"><Icon name="cube" size={17} /></span>
        <span><b>Cross Lab</b><small>十字研习室</small></span>
      </button>

      <nav className="nav-rail" aria-label="主导航">
        {([['train', '练习'], ['history', '记录'], ['trends', '趋势'], ['review', '复盘']] as const).map(([id, name]) => {
          const isActive = tab === id
            || (tab === 'lab' && id === returnTab)
            || ((tab === 'drill' || tab === 'f2l-drill') && id === 'review');
          return <button key={id} className={isActive ? 'nav-active' : ''}
            aria-current={tab === id ? 'page' : undefined} onClick={() => chooseTab(id)}>{name}</button>;
        })}
      </nav>

      <div className="header-right">
        <button className="device-pill-btn" onClick={() => setDeviceOpen(true)} aria-expanded={deviceOpen}
          title="打开 GAN i4 设备连接与诊断抽屉">
          <i className={dotClass} />
          <span>{connectionLabel}</span>
          {deviceStatus === 'connected' && deviceName && <span title={deviceName}
            style={{ maxWidth: 76, overflow: 'hidden', textOverflow: 'ellipsis' }}>{deviceName}</span>}
          {device.status === 'connected' && device.battery != null &&
            <span className="battery-tag">{device.battery}%</span>}
        </button>
      </div>
    </header>

    <main>
      {tab === 'train' && <>
        <div className="utility-strip">
          <div className="utility-left">
            <span className="question-tag">#{q.number}</span>
            <div className="seg" role="group" aria-label="训练模式">
              {(Object.keys(modeNames) as Mode[]).map(mode => <button key={mode} aria-pressed={q.mode === mode}
                onClick={() => q.mode !== mode && restart({ ...q, mode, scramble: mode === 'Full' && source === 'gan'
                  ? [] : randomScramble() })}>
                {modeNames[mode]}</button>)}
            </div>
            {q.mode === 'XC' && <select aria-label="目标槽位" value={q.target}
              onChange={e => restart({ ...q, target: e.target.value as Target })}>
              <option value="auto">任一槽位</option>
              {slots.map(slot => <option key={slot} value={slot}>{slot} · {slotNames[slot]}</option>)}
            </select>}
            <div className="seg sm" role="group" aria-label="输入方式">
              <button aria-pressed={source === 'sim'} onClick={simulate}>模拟</button>
              <button aria-pressed={source === 'gan'} disabled={device.status === 'connecting' || device.status === 'syncing'}
                onClick={() => { if (source === 'sim' || device.status !== 'connected') connect(); }}>GAN 实体</button>
            </div>
          </div>

          <div className="utility-right">
            <button className="icon-btn sm" aria-label="题目与观察设置" title="题目与观察设置"
              onClick={() => settingsDialog.current?.showModal()}><Icon name="sliders" size={14} /></button>
            <button className="btn ghost sm" disabled={physicalFull && (!device.ready || attempt.phase === 'capturing')}
              onClick={resetState}>重置状态</button>
            {!physicalFull && <button className="btn ghost sm" onClick={() => restart()}>
              <Icon name="reset" size={14} />重试本题
            </button>}
            {!result && <button className="btn primary sm" disabled={attempt.phase === 'confirming'} onClick={nextQuestion}>
              {physicalFull ? '重新打乱' : '下一题'} <Icon name="arrow" size={14} />
            </button>}
          </div>
        </div>

        {/* ==================== STATE 3: Instant Full Solve Review ==================== */}
        {fullReview ? <FullSolveWorkspace key={fullReview.result.id} review={fullReview}
          averages={fullReviewAverages} drillDevice={crossDrillDevice}
          onStartF2lOriginDrill={(rec, slot, mode) => openF2lOriginDrill(rec, slot, mode, 'train')}
          actions={<>
            <ReplayShare id={fullReview.result.id} />
            <button className="btn secondary sm" onClick={() => showLab(fullReview.result, 'train')}>
              <Icon name="expand" size={13} />全屏复盘
            </button>
            <button className="btn signal sm" onClick={nextQuestion}>
              {physicalFull ? '重新打乱' : '下一题'} <Icon name="arrow" size={14} />
            </button>
          </>}
          gestureHint={fileBacked ? <span className="pill"><Icon name="harddrive" size={12} />SQLite 历史</span> : undefined} />

        /* ==================== STATE 3b: Instant Cross / XCross Review ==================== */
        : result ? <div className="review-workspace">
          <header className="card result-banner">
            <div className="result-banner-top">
              <div className="result-hero-left">
                <span className="result-big-time" data-testid="timer">{elapsedLabel(result)}</span>
                <div className="result-kpis">
                  <div className="result-kpi">
                    <span>达成目标</span>
                    <strong className="emerald">{result.achieved === 'Cross' ? 'Cross' : 'XCross · ' + result.achieved}</strong>
                  </div>
                  <div className="result-kpi">
                    <span>实际 / 最优 (HTM)</span>
                    <strong>{netHtm(result.moves.map(m => m.move))} / {result.reference?.target ?? '—'}</strong>
                  </div>
                  <div className="result-kpi">
                    <span>步差</span>
                    <strong className={result.reference?.delta === 0 ? 'emerald' : 'accent'}>
                      {result.reference?.delta == null ? '—' : result.reference.delta === 0 ? '持平最优'
                        : (result.reference.delta > 0 ? '+' : '') + result.reference.delta + ' 步'}
                    </strong>
                  </div>
                  <div className="result-kpi">
                    <span>观察</span>
                    <strong>{timeLabel(result.observationMs)}</strong>
                  </div>
                </div>
              </div>
              <div className="result-actions">
                <ReplayShare id={result.id} />
                <button className="btn secondary sm" onClick={() => showLab(result, 'train')}>
                  <Icon name="layers" size={14} />打开路线教室
                </button>
                <button className="btn signal sm" onClick={nextQuestion}>
                  下一题 <Icon name="arrow" size={14} />
                </button>
              </div>
            </div>
          </header>

          <div className="review-split">
            <section className="card review-card">
              <div className="review-card-head">
                <h2>实际执行</h2>
                <span className="pill">{result.qtm} QTM</span>
              </div>
              <div className="focus-scramble" style={{ maxWidth: 'none', textAlign: 'left', marginBottom: 14 }}>
                <span className="eyebrow">本题打乱</span>
                <code>{q.scramble.join(' ')}</code>
              </div>
              <div className="live-moves-box" style={{ maxWidth: 'none' }}>
                <span className="eyebrow">实际转动</span>
                <code>{result.moves.map(move => move.move).join(' ')}</code>
              </div>
              <dl className="step-delta-grid" aria-label="步数对比（HTM）">
                <div><dt>实际 HTM</dt><dd>{netHtm(result.moves.map(move => move.move))}</dd></div>
                <div><dt>最优 HTM</dt><dd>{result.reference?.target ?? '—'}</dd></div>
                <div className={result.reference?.delta === 0 ? 'is-highlight' : ''}>
                  <dt>步差</dt>
                  <dd>{result.reference?.delta == null ? '—' : result.reference.delta === 0 ? '0'
                    : (result.reference.delta > 0 ? '+' : '') + result.reference.delta}</dd>
                </div>
              </dl>
              {result.reference?.target == null && <p className="muted">
                {search.busy ? '正在确认最优步数…' : '本次搜索未能确认最优步数。'}
              </p>}
            </section>

            <section className="card review-card">
              <div className="review-card-head">
                <h2>参考解法</h2>
                <span className="pill"><Icon name="layers" size={12} />最短路线</span>
              </div>
              <QuestionSolutions question={q} search={search} optimal={result.reference?.target ?? null} />
            </section>
          </div>
        </div>

        /* ==================== STATE 1: Physical Full Solve Scrambling Cockpit ==================== */
        : isScrambleCockpit ? <section className="scramble-workspace" aria-label="实体打乱工作台">
          <div className="card scramble-ribbon">
            <div className="scramble-ribbon-meta">
              <span className="eyebrow">打乱公式 · 白顶绿前握持</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className="pill">进度 {checkedSteps} / {totalScrambleSteps}</span>
                <span className={'pill ' + (poseLabel === '实时姿态' ? 'emerald' : '')}>
                  <i className={poseLabel === '实时姿态' && aligned ? 'dot on' : 'dot'} />{poseLabel}
                </span>
              </div>
            </div>

            <code className="scramble-formula" title="白顶绿前" aria-label="本轮随机打乱公式">
              {scrambleFormula.map((move, index) => {
                const done = checkpoint && (index < checkpoint.step || index === checkpoint.otherDone);
                const isTarget = index === checkpoint?.step;
                const active = isTarget && !correction.length;
                const paused = isTarget && correction.length > 0;
                const cls = 'scramble-tok' + (done ? ' scramble-done' : active ? ' scramble-current' : paused ? ' scramble-paused' : '');
                return <span key={index} className={cls} aria-current={active ? 'step' : undefined}>{toGanTurn(move)}</span>;
              })}
            </code>

            <div className={'guidance-callout' + (correction.length && !replanning ? ' is-correction' : '') + (!showScrambleGuidance ? ' is-hidden' : '')}
              aria-live="polite" aria-label="打乱进度" aria-hidden={!showScrambleGuidance}>
              {attempt.phase === 'capturing' ? '读取实体状态…'
                : replanning ? '正在按当前局面计算打乱…'
                : correction.length ? <><Icon name="alert" size={15} />回退 <code>{correction.map(toGanTurn).join(' ')}</code></>
                : checkpoint?.next ? <>{checkpoint.partial ? '还差一转' : '下一步'} <code>{toGanTurn(checkpoint.next)}</code></>
                : checkpoint ? '局面已匹配'
                : '当前局面未匹配'}
            </div>

            {totalScrambleSteps > 0 && <div className="scramble-progress-line" aria-hidden="true">
              <i className={correction.length ? 'is-error' : ''} style={{ width: scramblePct + '%' }} />
            </div>}
          </div>

          <div className="scramble-cube-wrap">
            {awaitingPhysical ? <div className="cube-canvas cube-waiting">
              <Icon name="bluetooth" size={28} />
              <span>{device.status === 'connected' ? '正在读取手上的魔方…' : '等待 GAN i4 实体魔方连接'}</span>
              {device.status !== 'connected' && <button className="btn primary sm" onClick={() => connect()}>
                <Icon name="bluetooth" size={14} />连接 GAN i4
              </button>}
            </div> : <CubeView label="实体状态三维魔方"
              pattern={!device.ready ? devicePattern! : attempt.pattern} highlights={highlights} motion={motion}
              pose={orientation?.pose} cameraReset={camera} angledView={angledView}
              frontCentered defaultWhiteTop calibration={calibrationProp} />}

            <div className="floating-dock">
              <button className="dock-btn" onClick={() => setAngledView(!angledView)}>
                <Icon name="eye" size={14} />{angledView ? '切换正视' : '切换立体视角'}
              </button>
              <span className="dock-sep" aria-hidden="true" />
              <button className="dock-btn" disabled={!device.ready || attempt.phase !== 'scrambling'} onClick={captureStart}>
                使用自定义局面
              </button>
              {device.scrambleAlignment === 'missed' && <>
                <span className="dock-sep" aria-hidden="true" />
                <button className="dock-btn accent" disabled={!canAlign}
                  onClick={() => device.align(performance.now(), 'whiteTop')}>
                  <Icon name="compass" size={14} />白顶绿前重新对齐
                </button>
              </>}
              {!device.ready && <>
                <span className="dock-sep" aria-hidden="true" />
                <button className="dock-btn accent" onClick={() => setDeviceOpen(true)}>
                  <Icon name="bluetooth" size={14} />设备连接与诊断
                </button>
              </>}
            </div>

            {(device.error || (device.ready && attempt.error)) && <p className="error-text" role="alert">{device.error || attempt.error}</p>}
          </div>
        </section>

        /* ==================== STATE 2: Focus / Solving Workspace ==================== */
        : <section className="focus-workspace" aria-label="练习区域">
          <div className="focus-stage">
            {!physicalFull && <div className="focus-scramble">
              <span className="eyebrow">{attempt.phase === 'idle' ? '状态已重置' : '本题打乱'}</span>
              <code>{attempt.phase === 'idle' ? '魔方已复原，点击上方重试本题或下一题。' : q.scramble.join(' ')}</code>
            </div>}

            {awaitingPhysical ? <div className="cube-canvas cube-waiting">
              <Icon name="bluetooth" size={28} />
              <span>{device.status === 'connected' ? '正在读取手上的魔方…' : '等待实体魔方连接'}</span>
            </div> : <CubeView label={physicalFull ? '实体状态三维魔方' : '虚拟训练三维魔方'}
              pattern={physicalFull && !device.ready ? devicePattern! : attempt.pattern} highlights={highlights} motion={motion}
              pose={orientation?.pose} cameraReset={camera} angledView={angledView}
              frontCentered={physicalFull} defaultWhiteTop={physicalFull} calibration={calibrationProp} />}

            <div className="floating-dock">
              {source === 'gan' && <>
                <span className={'pill ' + (poseLabel === '实时姿态' ? 'emerald' : '')}>
                  <i className={poseLabel === '实时姿态' && aligned ? 'dot on' : 'dot'} />{poseLabel}
                </span>
                <span className="dock-sep" aria-hidden="true" />
              </>}
              <button className="dock-btn" onClick={() => setAngledView(!angledView)}>
                <Icon name="eye" size={14} />{angledView ? '正视' : '立体视角'}
              </button>
              {source === 'sim' && <button className="dock-btn" onClick={() => resetCamera(camera + 1)}>
                <Icon name="grip" size={14} />重置视角
              </button>}
              {q.mode !== 'Full' && <>
                <span className="dock-sep" aria-hidden="true" />
                <button className={'dock-btn' + (showTargets ? ' accent' : '')} onClick={() => setShowTargets(!showTargets)}>
                  {showTargets ? '隐藏目标块' : '高亮目标块'}
                </button>
              </>}
            </div>

            {source === 'sim' && <div className="face-pad" aria-label="模拟面转">
              {faces.map(f => <div className="face-buttons" key={f}><i style={{ background: colors[f] }} title={colorNames[f]} />
                {([f, f + "'", f + '2'] as Turn[]).map(m => <button key={m} aria-label={'模拟 ' + m}
                  onClick={() => simMove(m)} disabled={attempt.phase === 'done' || attempt.phase === 'idle'}>{m}</button>)}</div>)}
            </div>}
          </div>

          <div className="focus-telemetry">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={'pill ' + statusPill} role="status">{statusText}</span>
              <span className="pill">{modeNames[q.mode]}{q.mode === 'XC' && q.target !== 'auto' ? ' · ' + q.target : ''}</span>
            </div>

            <div className="hero-timer-block">
              <strong className={'hero-timer phase-' + attempt.phase + (timer === '—' ? ' is-empty' : '')} data-testid="timer">{timer}</strong>
              {attempt.phase === 'confirming' && <span className="hero-timer-sub">校验中…</span>}
            </div>

            <div className="hero-submetrics">
              <div className="submetric">
                <span>步数 · QTM</span>
                <strong data-testid="qtm">{qtm(attempt.moves.map(m => m.move))}</strong>
              </div>
              {q.mode !== 'Full' && <div className="submetric">
                <span>白棱归位 ({count}/4)</span>
                <div className="cross-dots" aria-label={`白棱 ${count} / 4`}>
                  {[0, 1, 2, 3].map(i => <i key={i} className={i < count ? 'on' : ''} />)}
                </div>
              </div>}
              {q.mode === 'XC' && <div className="submetric">
                <span>归位槽位</span>
                <strong>{accomplished.join(' / ') || '—'}</strong>
              </div>}
            </div>

            {source === 'gan' && !device.ready && <div className="setup-callout">
              <div className="setup-callout-head">
                <b>{poseLabel}</b>
                <span className="eyebrow">GAN 校准</span>
              </div>
              <p>{physicalFull ? '白顶绿前握持，从复原态开始打乱会自动对齐。请轻晃魔方以接收姿态。'
                : `转任意一面验证输入，可拖动校准，或按${quickAlignmentLabel}快速对齐。`}</p>
              <div className="actions">
                <button className="btn primary sm" disabled={!canAlign}
                  onClick={() => { if (!device.align(performance.now(), quickAlignment)) setHelp('请轻晃魔方，再对齐。'); }}>
                  <Icon name="compass" size={14} />快速对齐
                </button>
                <button className="btn secondary sm" onClick={() => setDeviceOpen(true)}>打开设备面板</button>
              </div>
              {device.error && <p className="error-text">{device.error}</p>}
            </div>}

            {attempt.moves.length > 0 && <div className="live-moves-box">
              <span className="eyebrow">实际转动</span>
              <code>{attempt.moves.map(move => move.move).join(' ')}</code>
            </div>}

            {attempt.error && <p className="error-text" role="alert">{attempt.error}</p>}
          </div>
        </section>}

        <dialog className="studio-dialog" aria-label="题目与观察设置" ref={settingsDialog}>
          <div className="dialog-head">
            <h2>题目与观察设置</h2>
            <button className="icon-btn sm" aria-label="关闭" onClick={() => settingsDialog.current?.close()}>
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="dialog-body">
            <div className="dialog-row">
              <label>观察秒数 <input type="number" min="0" max="120" value={q.observation}
                onChange={e => restart({ ...q, observation: Math.min(120, Math.max(0, Number(e.target.value))) })} /></label>
              {!physicalFull && <button className="btn secondary sm" onClick={() => {
                restart({ ...q, scramble: example });
                settingsDialog.current?.close();
              }}>载入示例题</button>}
            </div>
            {!physicalFull && <form onSubmit={e => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                const scramble = parseTurns(String(form.get('scramble') ?? '').replaceAll('’', "'"));
                if (!scramble.length || scramble.length > 80) throw new Error('请输入 1–80 步打乱。');
                if (goal(applyScramble(scramble), q.mode, q.target)) throw new Error('这个打乱已达成练习目标，请换一个局面。');
                restart({ ...q, scramble });
                setHelp('');
                settingsDialog.current?.close();
              } catch (error) { setHelp((error as Error).message); }
            }}>
              <input name="scramble" aria-label="自定义打乱" placeholder="输入六面打乱，如 R U F2" />
              <button className="btn primary sm">载入</button>
            </form>}
            {help && <p role="alert" className="error-text">{help}</p>}
          </div>
        </dialog>

        {writeMessage && <p role="alert" className="error-text" style={{ marginTop: 12 }}>{writeMessage}</p>}
      </>}

      {historyNotice && <p className="card muted" role="status">{historyNotice}</p>}
      {tab === 'lab' && review && <Lab key={review.id} question={review.question}
        results={search.ref} busy={search.busy} error={search.error} result={review}
        averages={labAverages}
        moveModel={review === activeReviewTarget ? activeMoveModel : undefined}
        stageBenchmark={review === activeReviewTarget ? activeStageBenchmark : undefined}
        retry={search.retry}
        drillDevice={crossDrillDevice}
        onStartF2lOriginDrill={(rec, slot, mode) => openF2lOriginDrill(rec, slot, mode, returnTab)}
        backLabel={returnLabels[returnTab]} onBack={() => chooseTab(returnTab)}
        onPractice={() => chooseTab('train')} />}

      {tab === 'trends' && <InteractiveTrends
        history={history}
        openReview={record => showLab(record, 'trends')}
        startPractice={() => {
          if (q.mode !== 'Full') restart({ ...q, mode: 'Full', scramble: [] });
          chooseTab('train');
        }}
        startF2lOriginDrill={(rec, slot, mode) => openF2lOriginDrill(rec, slot, mode, 'trends')}
      />}

      {tab === 'review' && <ReviewHub
        history={history}
        serverBacked={fileBacked}
        openReview={record => showLab(record, 'review')}
        startPractice={() => {
          if (q.mode !== 'Full') restart({ ...q, mode: 'Full', scramble: [] });
          chooseTab('train');
        }}
        startCaseDrill={cfg => {
          setDrillConfig(cfg);
          chooseTab('drill');
        }}
        startF2lOriginDrill={(rec, slot, mode) => openF2lOriginDrill(rec, slot, mode, 'review')}
      />}

      {tab === 'drill' && drillConfig && <CaseDrill
        key={drillConfig.stage + ':' + drillConfig.queue.map(i => i.id).join(',')}
        config={drillConfig}
        drillDevice={crossDrillDevice}
        onBack={() => chooseTab('review')} />}

      {tab === 'f2l-drill' && f2lDrillState && <F2lOriginDrill
        key={f2lDrillState.ctx.recordId + ':' + f2lDrillState.ctx.slot + ':' + f2lDrillState.mode}
        initialContext={f2lDrillState.ctx}
        initialMode={f2lDrillState.mode}
        drillDevice={crossDrillDevice}
        backLabel={returnLabels[f2lDrillState.from]}
        onBack={() => chooseTab(f2lDrillState.from)}
        onOpenFullReplay={() => showLab(f2lDrillState.record, f2lDrillState.from)}
      />}

      {tab === 'history' && <section className="records-page" aria-label="练习记录">
        <header className="page-head">
          <h1>练习记录</h1>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {history.length > 0 && <span className="pill records-head-count">{filteredHistory.length} / {history.length} 条</span>}
            <span className={'pill records-storage-pill ' + (fileBacked ? 'emerald' : '')}>
              <Icon name="harddrive" size={13} />
              {fileBacked ? 'SQLite 历史' : '浏览器存储'}
            </span>
          </div>
        </header>

        {history.length > 0 && <dl className="kpi-strip">
          <div className="card kpi-card"><dt>总练习次数</dt><dd>{history.length}</dd></div>
          <div className="card kpi-card"><dt>全还原最佳 PB</dt><dd>{recordsSummary.pbLabel}</dd></div>
          <div className="card kpi-card"><dt>最近 Ao5</dt><dd>{recordsSummary.ao5Label}</dd></div>
          <div className="card kpi-card"><dt>全还原平均 TPS</dt><dd>{recordsSummary.avgTpsLabel}</dd></div>
        </dl>}

        {history.length > 0 && <div className="records-toolbar">
          <div className="records-filters">
            <div className="seg sm" role="group" aria-label="按模式筛选">
              {([['all', '全部模式'], ['Full', '全还原'], ['XC', 'XCross'], ['Cross', 'Cross']] as const).map(([val, label]) =>
                <button key={val} aria-pressed={historyMode === val} onClick={() => { setHistoryMode(val); setHistoryPage(1); }}>{label}</button>)}
            </div>
            <div className="seg sm" role="group" aria-label="按来源筛选">
              {([['all', '全部来源'], ['gan', 'GAN 实体'], ['sim', '模拟']] as const).map(([val, label]) =>
                <button key={val} aria-pressed={historySource === val} onClick={() => { setHistorySource(val); setHistoryPage(1); }}>{label}</button>)}
            </div>
            <div className="seg sm" role="group" aria-label="排序字段">
              {([['date', '日期'], ['elapsed', '时间'], ['tps', 'TPS'], ['steps', '步数']] as const).map(([k, label]) => {
                const active = historySortKey === k;
                return <button key={k} type="button" aria-pressed={active} onClick={() => toggleHistorySort(k)}>
                  {label}{active ? (historySortDir === 'desc' ? ' ↓' : ' ↑') : ''}
                </button>;
              })}
            </div>
          </div>
          <div className="records-page-ctrl">
            <select aria-label="每页条数" value={historyPageSize}
              onChange={e => { setHistoryPageSize(Number(e.target.value)); setHistoryPage(1); }}>
              <option value="25">25 条/页</option>
              <option value="50">50 条/页</option>
            </select>
            <span className="pill records-toolbar-count">{sortedHistory.length} / {history.length} 条</span>
          </div>
        </div>}

        {!history.length ? <div className="card empty-state">
          <Icon name="clock" size={28} />
          <b>暂无练习记录</b>
          <button className="btn primary" onClick={() => chooseTab('train')}>开始练习</button>
        </div> : !sortedHistory.length ? <div className="card empty-state">
          <Icon name="clock" size={24} />
          <b>当前筛选条件下没有记录</b>
          <button className="btn secondary" onClick={() => { setHistoryMode('all'); setHistorySource('all'); setHistoryPage(1); }}>清除筛选</button>
        </div> : <>
          <div className="records-list">{pagedHistory.map(r => {
            const cfop = recordsSummary.cfopMap.get(r.id);
            const isPb = r.id === recordsSummary.pbId;
            return <div className="record-row" key={r.id}>
              <button className="record-item" onClick={() => showLab(r, 'history')}>
                <div>
                  <div className="record-tags">
                    <span className={'pill ' + (r.question.mode === 'Full' ? 'signal' : r.question.mode === 'XC' ? 'blue' : 'emerald')}>
                      {modeNames[r.question.mode]}{r.question.mode === 'XC' ? ' · ' + r.achieved : ''}
                    </span>
                    <span className={'pill ' + (r.source === 'gan' ? 'emerald' : '')}>
                      {r.source === 'gan' ? 'GAN' : '模拟'}
                    </span>
                    {isPb && <span className="pill signal">PB</span>}
                  </div>
                  <span className="record-date">{new Date(r.date).toLocaleString('zh-CN')}</span>
                </div>

                <div className="record-metric-col">
                  <span className="record-time">{elapsedLabel(r)}</span>
                  <span className="record-sub">
                    {cfop ? `${cfop.steps} 步${cfop.tps !== null ? ` · ${cfop.tps.toFixed(2)} TPS` : ''}`
                      : `${r.qtm} QTM · 观察 ${timeLabel(r.observationMs)}`}
                  </span>
                </div>

                <div className="record-cfop-col">
                  {cfop && cfop.buckets.length > 0 ? <>
                    <div className="mini-cfop-bar" aria-hidden="true">
                      {cfop.buckets.map(b => <span key={b.label} style={{ width: b.pct + '%', background: b.color }} />)}
                    </div>
                    <div className="mini-cfop-meta">
                      {cfop.buckets.slice(0, 4).map(b => `${b.label} ${(b.ms / 1000).toFixed(1)}s`).join(' · ')}
                    </div>
                  </> : <div className="mini-cfop-meta">
                    {r.question.mode === 'Full' ? 'CFOP 分段复盘' : `最短参考 ${r.reference?.target ?? '—'} 步`}
                  </div>}
                </div>

                <Icon name="arrow" size={16} />
              </button>
              <button type="button" className="record-delete" aria-label="删除这条记录" title="删除记录"
                onClick={() => deleteRecord(r)}>
                <Icon name="trash" size={15} />
              </button>
            </div>;
          })}</div>

          {totalHistoryPages > 1 && <div className="records-pagination" aria-label="记录分页">
            <span className="muted mono" style={{ fontSize: 12 }}>
              第 {safeHistoryPage} / {totalHistoryPages} 页 · 显示第 {(safeHistoryPage - 1) * historyPageSize + 1}–{Math.min(sortedHistory.length, safeHistoryPage * historyPageSize)} 条（共 {sortedHistory.length} 条）
            </span>
            <div style={{ display: 'inline-flex', gap: 6 }}>
              <button type="button" className="btn secondary sm" disabled={safeHistoryPage <= 1} onClick={() => setHistoryPage(1)}>首页</button>
              <button type="button" className="btn secondary sm" disabled={safeHistoryPage <= 1} onClick={() => setHistoryPage(p => Math.max(1, p - 1))}>上一页</button>
              <button type="button" className="btn secondary sm" disabled={safeHistoryPage >= totalHistoryPages} onClick={() => setHistoryPage(p => Math.min(totalHistoryPages, p + 1))}>下一页</button>
              <button type="button" className="btn secondary sm" disabled={safeHistoryPage >= totalHistoryPages} onClick={() => setHistoryPage(totalHistoryPages)}>末页</button>
            </div>
          </div>}
        </>}
      </section>}
    </main>

    {/* ==================== Slide-Over Device Drawer ==================== */}
    {deviceOpen && <div className="drawer-backdrop" onClick={e => { if (e.target === e.currentTarget) setDeviceOpen(false); }}>
      <aside className="device-drawer" role="dialog" aria-modal="true" aria-label="GAN i4 设备连接与诊断">
        <div className="drawer-head">
          <h2 style={{ fontSize: 19 }}>GAN i4 设备</h2>
          <button className="icon-btn sm" aria-label="关闭设备面板" onClick={() => setDeviceOpen(false)}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="stepper-row" aria-label="连接准备步骤">
          <div className={'stepper-pill' + (device.status === 'connected' ? ' done' : '')}>1 · 蓝牙连接</div>
          <div className={'stepper-pill' + (canAlign ? ' done' : '')}>2 · 姿态信号</div>
          <div className={'stepper-pill' + (device.moveProven ? ' done' : '')}>3 · 面转校验</div>
          <div className={'stepper-pill' + (device.ready ? ' done' : '')}>4 · 已就绪</div>
        </div>

        <div className="drawer-actions">
          <button className="btn primary sm" onClick={() => connect()}
            disabled={device.status === 'connecting' || device.status === 'syncing' || (device.status === 'connected' && source === 'gan')}>
            <Icon name="bluetooth" size={14} />
            {device.status === 'connected' ? '切换至 GAN 输入' : device.preferPickerNext ? '重新扫描连接'
              : device.wasAttempted || device.hasLastDevice ? '重新连接' : '连接 GAN i4'}
          </button>
          {(device.hasLastDevice || device.autoWatchPaused) && (device.status === 'off' || device.status === 'fault') &&
            <button className="btn secondary sm" onClick={() => connect(false)}>选择其他设备</button>}
          <button className="btn secondary sm" disabled={!device.autoWatching && device.status !== 'connected' && device.status !== 'syncing'}
            onClick={disconnect}>断开</button>
          <button className="btn secondary sm" disabled={device.status !== 'connected'}
            onClick={() => void device.requestState()}>读取状态</button>
          <button className="btn secondary sm" disabled={!canAlign}
            onClick={() => device.align(performance.now(), quickAlignment)}>
            <Icon name="compass" size={14} />{quickAlignmentLabel}对齐
          </button>
        </div>

        {device.error && <p className="error-text" role="alert">{device.error}</p>}

        <div className="diag-grid">
          <div>
            <span>连接状态</span>
            <b>{connectionLabel}</b>
            <small>{deviceName || '—'} {device.firmware}</small>
          </div>
          <div>
            <span>面转验证</span>
            <b>{device.moveProven ? '已验证有效面转' : '请转动任意一面'}</b>
            <small>转动序号 {device.serial ?? '—'}</small>
          </div>
          <div>
            <span>空间姿态</span>
            <b>{poseLabel}</b>
            {poseLabel === '姿态可用 · 待对齐' && <small>{device.poseAlignmentHint}</small>}
            <small>{device.pose.latest?.toArray().map(v => v.toFixed(3)).join(' / ') ?? (device.gyroSupported === false ? '驱动未识别陀螺仪' : '—')}</small>
          </div>
          <div>
            <span>电池电量</span>
            <b>{device.battery == null ? '—' : device.battery + '%'}</b>
            <small>GAN Web Bluetooth</small>
          </div>
        </div>

        <details className="mac-card" open={!!mac || undefined}>
          <summary>手动输入设备 MAC 地址</summary>
          <MacHelp />
          <label>蓝牙地址 <input type="password" value={mac} onChange={e => setMac(e.target.value)}
            placeholder="AA:BB:CC:DD:EE:FF" autoComplete="off" spellCheck={false} /></label>
        </details>

        <div className="state-dump">
          <h3>设备真实块状态</h3>
          <div><b>设备快照 #{device.snapshotSerial ?? '—'}</b><code>{device.snapshot || '—'}</code></div>
          <div><b>转动推演 #{device.serial ?? '—'}</b><code>{device.physical ? toFacelets(device.physical) : '—'}</code></div>
        </div>

        <div>
          <h3>连接与转动记录</h3>
          <ol className="event-log">{device.log.length ? device.log.map((entry, i) =>
            <li key={i}><time>{(entry.at / 1000).toFixed(3)} s</time>{entry.text}</li>) : <li>暂无设备事件。</li>}</ol>
        </div>
      </aside>
    </div>}

    {deletedUndo && <div className="undo-toast" role="status">
      <span>已删除一条练习记录</span>
      <button type="button" onClick={undoDelete}>撤销</button>
      <button type="button" aria-label="关闭提示" onClick={() => setDeletedUndo(null)}>关闭</button>
    </div>}
  </div>;
}
