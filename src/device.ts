// XuShuxi — physical integrity checks and Web Bluetooth transport, separate from the puzzle.
import type { connectGanCube, GanCubeConnection, GanCubeEvent } from 'gan-web-bluetooth';
import type { Subscription } from 'rxjs';
import type { Quaternion } from 'three';
import { fromFacelets, isSolved, isTurn, toFacelets, type Turn } from './cube.ts';
import type { KPattern } from 'cubing/kpuzzle';
import { electMajorityPose, Pose, poseFreshMs } from './pose.ts';

type Note = { at: number; text: string };
export type DeviceStatus = 'off' | 'connecting' | 'syncing' | 'connected' | 'fault';
type Verification = 'start' | 'finish' | 'reset' | 'prepare';
type DeviceInfoCommand = 'REQUEST_HARDWARE' | 'REQUEST_BATTERY';
type OpenDevice = 'preferred' | 'picker' | 'automatic' | 'background';
type GrantedDevice = NonNullable<Parameters<typeof connectGanCube>[1]>;
type AutoWatch = {
  open: typeof connectGanCube;
  getMac: (id: string) => string;
  granted: GrantedDevice | null;
  scan?: AbortController;
  scanUnavailable?: boolean;
  poll?: ReturnType<typeof setInterval>;
  waitingLogged?: boolean;
  failures: number;
  retryAfter: number;
};
export type Signal =
  | { type: 'move'; move: Turn; at: number; cubeAt: number | null; recovered: boolean }
  | { type: 'pose'; at: number; basis: number; orientation: Quaternion }
  | { type: 'ready'; scrambleMove?: Turn }
  | { type: 'verified'; purpose: Verification; facelets: string }
  | { type: 'lost'; reason: string };

export const normalizeMac = (input: string) => {
  const plain = input.trim().replace(/[:\s-]/g, '').toUpperCase();
  return /^[A-F0-9]{12}$/.test(plain) ? plain.match(/../g)!.join(':') : null;
};
export const isScramblePoseTurn = (move: Turn) => move[0] === 'L' || move[0] === 'R';
const delta = (a: number, b: number) => (a - b) & 255;
const serialOk = (serial: number) => Number.isInteger(serial) && serial >= 0 && serial <= 65535;
const historyRetryMs = 600;
const historyTimeoutMs = 2500;
const verificationTimeoutMs = 4000;
const reconnectDelayMs = 350;
const wakePollMs = 4500;
const wakeRetryMs = 1200;
const gattSettleMs = 180;
const serviceRetryMs = 650;
const maxBackgroundFailures = 3;
const deviceInfoGapMs = 500;
const deviceInfoRetryMs = 2500;
const batteryReplyMs = 1800;
const scramblePoseFutureToleranceMs = 500;
const maxBatteryRequests = 4; // Initial request plus up to three retries.
const maxHardwareRequests = 2;
const lastDeviceKey = 'cross-lab.gan-device-id';
function commandState() {
  return {
    stateWrites: 0, lastStateWriteAt: -Infinity, deferredState: false,
    infoWriting: false, infoQuietUntil: -Infinity,
    hardwareRequests: 0, lastHardwareAt: -Infinity,
    batteryRequests: 0, lastBatteryAt: -Infinity, batteryReplyBy: null as number | null, refreshBattery: false,
  };
}
function rememberedDeviceId() {
  try { return window.localStorage.getItem(lastDeviceKey); }
  catch { return null; }
}
function errorDetail(error: unknown, includeName = false) {
  const raw = error instanceof Error || error instanceof DOMException
    ? (includeName ? `${error.name}: ${error.message}` : error.message) : String(error);
  return raw.replace(/\b(?:(?:[a-f0-9]{2}[:-\s]){5}[a-f0-9]{2}|(?:0x)?[a-f0-9]{12})\b/gi, '[地址已隐藏]');
}
function errorText(error: unknown) {
  const raw = errorDetail(error);
  if (/MAC address/i.test(raw)) return '无法取得蓝牙地址，请在设备页手动填写 MAC 后重连。';
  if (/GATT Server is disconnected|GATT operation failed|Connection failed/i.test(raw))
    return '蓝牙连接在读取服务时中断。转动白色面唤醒魔方，退出魔方星球等可能占用连接的应用，再点重新连接。';
  if (/unsupported cube|target BLE services/i.test(raw)) return '设备未提供上游驱动支持的 GAN GATT 服务。';
  return raw;
}

function connectionFailureStage(stage: string, error: unknown) {
  if (stage !== '建链/读取服务') return stage;
  const detail = errorDetail(error);
  if (/MAC address/i.test(detail)) return '获取设备地址';
  if (/retrieve characteristics/i.test(detail)) return '读取特征';
  if (/retrieve services|target BLE services/i.test(detail)) return '读取服务';
  return stage;
}

function isNetworkError(error: unknown) {
  return (error instanceof Error || error instanceof DOMException) && error.name === 'NetworkError';
}

export class GanInput {
  readonly pose = new Pose();
  status: DeviceStatus = 'off';
  name = '';
  firmware = '';
  battery: number | null = null;
  gyroSupported: boolean | undefined;
  log: Note[] = [];
  error = '';
  serial: number | null = null;
  physical: KPattern | null = null;
  snapshot = '';
  snapshotSerial: number | null = null;
  moveProven = false;
  wasAttempted = false;
  scrambleAlignment: 'armed' | 'missed' | 'done' | undefined;
  private scrambleSamples: Quaternion[] = [];
  private temporaryScramblePose = false;
  private initialVotePending = false;
  private inputAnnounced = false;
  private conn: GanCubeConnection | null = null;
  private opening: Promise<GanCubeConnection> | null = null;
  private connectionVersion = 0;
  private connectionMode: OpenDevice | undefined;
  private pickerNext = false;
  private gattSettlesAt = -Infinity;
  private sub: Subscription | null = null;
  private chosen: GrantedDevice | null = null;
  private lastDevice: GrantedDevice | null = null;
  private lastDeviceId: string | null;
  private openConnection: typeof connectGanCube | null = null;
  private closing: Promise<void> | null = null;
  private reconnectAt: number | null = null;
  private automatic = false;
  private autoRetried = false;
  private quietAuto = false;
  private watch: AutoWatch | null = null;
  private manualCache: { deviceId: string; mac: string } | null = null;
  private snapshots = new Map<number, string>();
  private ahead: { serial: number; facelets: string; at: number } | null = null;
  private verification: { at: number; deadline: number; purpose: Verification } | null = null;
  private waitSince = 0;
  private lastRequest = -Infinity;
  private commands = commandState();

  private readonly signal: (event: Signal) => void;
  private readonly change: () => void;
  constructor(signal: (event: Signal) => void, change: () => void, savedDeviceId?: string) {
    this.signal = signal;
    this.change = change;
    this.lastDeviceId = rememberedDeviceId() ?? savedDeviceId ?? null;
  }

  get ready() {
    return this.status === 'connected' && !!this.physical && this.moveProven && this.pose.aligned;
  }
  get preferPickerNext() { return this.pickerNext; }
  get hasLastDevice() { return !!this.lastDeviceId; }
  get rememberedId() { return this.lastDeviceId; }
  get rememberedName() { return this.lastDevice?.name || (this.status === 'connected' ? this.name : '') || this.watch?.granted?.name || ''; }
  get rememberedMac() {
    if (this.manualCache?.deviceId === this.lastDeviceId) return this.manualCache?.mac ?? null;
    return this.status === 'connected' && this.conn ? normalizeMac(this.conn.deviceMAC) : null;
  }
  get autoReconnecting() { return this.automatic || this.reconnectAt !== null; }
  get autoWatchPaused() { return (this.watch?.failures ?? 0) >= maxBackgroundFailures; }
  get autoWatching() { return !!this.watch && !this.autoWatchPaused && (this.status === 'off' || (this.quietAuto && this.status !== 'connected')); }
  private note(text: string, at: number) {
    this.log = [{ at, text }, ...this.log].slice(0, 80);
  }

  private noteConnectionFailure(stage: string, mode: OpenDevice, error: unknown, at: number) {
    const connected = this.chosen?.gatt?.connected ?? '未知';
    this.note(`连接失败 · ${stage} · ${mode} · gatt.connected=${connected} · ${errorDetail(error, true)}`, at);
  }

  begin(at: number) {
    this.wasAttempted = true;
    this.error = '';
    this.pose.reset();
    this.serial = null;
    this.physical = null;
    this.snapshot = '';
    this.snapshotSerial = null;
    this.snapshots.clear();
    this.ahead = null;
    this.verification = null;
    this.name = this.firmware = '';
    this.battery = null;
    this.gyroSupported = undefined;
    this.moveProven = this.inputAnnounced = false;
    // A new connection keeps the selected training mode, but loses its pose basis.
    this.armScrambleAlignment(!!this.scrambleAlignment);
    this.lastRequest = -Infinity;
    this.commands = commandState();
    this.waitSince = at;
    this.status = 'connecting';
    if (!this.quietAuto) this.note('开始新的连接；等待设备块状态和方向对齐。', at);
    this.change();
  }
  transportReady(name: string, at: number) {
    this.name = name;
    this.pickerNext = false;
    this.status = 'syncing';
    this.waitSince = at;
    if (!this.quietAuto) this.note('GATT 已连接，等待有效的设备块状态。', at);
    this.change();
  }
  private publishReady(scrambleMove?: Turn) {
    if (this.ready && !this.inputAnnounced) {
      this.inputAnnounced = true;
      this.signal({ type: 'ready', scrambleMove });
    }
  }
  armScrambleAlignment(enabled: boolean) {
    this.scrambleAlignment = enabled ? 'armed' : undefined;
    this.scrambleSamples = [];
    this.temporaryScramblePose = false;
    this.initialVotePending = false;
  }
  private freshScramblePose(at: number) {
    const age = at - this.pose.lastAt;
    // Gen4 timestamps MOVE before awaiting its FIFO flush, so GYRO can arrive first with a later timestamp.
    return age >= -scramblePoseFutureToleranceMs && age <= poseFreshMs ? this.pose.latest : null;
  }
  voteScramblePose(move: Turn, at: number) {
    if (!this.scrambleAlignment || !isScramblePoseTurn(move) || this.initialVotePending) return;
    const sample = this.freshScramblePose(at);
    if (!sample) return;
    this.scrambleSamples.push(sample);
    const { consensus, votes, total } = electMajorityPose(this.scrambleSamples);
    const takesOver = this.temporaryScramblePose || !this.pose.aligned;
    if (takesOver || (votes >= 2 && votes * 2 > total)) {
      this.pose.align(at, 'whiteTop', consensus, takesOver);
      this.temporaryScramblePose = false;
    }
    this.scrambleAlignment = 'done';
  }
  discardInitialScrambleVote() {
    // The controller can reject the provisional first vote while handling its move/ready signal.
    if (!this.initialVotePending) return;
    this.scrambleSamples.pop();
    this.initialVotePending = false;
  }
  finalizeScramblePose(at: number) {
    if (this.scrambleAlignment && this.scrambleSamples.length) {
      const { consensus } = electMajorityPose(this.scrambleSamples);
      this.pose.align(at, 'whiteTop', consensus, false);
    }
  }
  align(at: number, displayed?: Quaternion | 'whiteTop') {
    if (this.status !== 'connected' || !this.pose.align(at, displayed)) {
      this.note(this.status === 'connected' ? '姿态对齐失败，未收到新鲜姿态，请轻晃魔方后再试。' :
        '姿态对齐失败，请先连接并同步实体块状态。', at);
      this.change();
      return false;
    }
    // Only a confirmed calibration supersedes the automatic alignment state.
    this.armScrambleAlignment(false);
    this.note(displayed === 'whiteTop' ? '已对齐白顶绿前。' :
      displayed ? '已保存拖动校准的方向。' : '已对齐白底绿前。', at);
    this.publishReady();
    this.change();
    return true;
  }

  startAutoWatch(open: typeof connectGanCube, getMac: (id: string) => string) {
    if (this.watch) return;
    const watch: AutoWatch = { open, getMac, granted: null, failures: 0, retryAfter: -Infinity };
    this.watch = watch;
    this.change();
    void this.findGrantedDevice(watch);
  }

  private async findGrantedDevice(watch: AutoWatch) {
    let devices: GrantedDevice[];
    try {
      const bluetooth = ('bluetooth' in navigator ? navigator.bluetooth : undefined) as
        { getDevices?: () => Promise<GrantedDevice[]> } | undefined;
      devices = this.lastDevice ? [this.lastDevice] : await bluetooth?.getDevices?.() ?? [];
    }
    catch (error) {
      if (this.watch !== watch) return;
      this.note('读取浏览器蓝牙授权失败：' + errorDetail(error), performance.now());
      this.stopAutoWatch();
      return;
    }
    if (this.watch !== watch) return;
    const gan = devices.filter(device => device.name?.startsWith('GAN'));
    watch.granted = devices.find(device => device.id === this.lastDeviceId) ?? (gan.length === 1 ? gan[0] : null);
    if (!watch.granted) {
      this.note('未找到可自动连接的 GAN 授权，请手动连接一次。', performance.now());
      this.stopAutoWatch();
      return;
    }
    this.tryBackground(watch);
  }

  private tryBackground(watch: AutoWatch, woke = false) {
    if (this.watch !== watch || this.autoWatchPaused || !watch.granted || this.reconnectAt !== null ||
        (this.status !== 'off' && this.status !== 'fault')) return;
    // Both advertisements and polling honor the same cooldown after a failure.
    const now = performance.now();
    if (now < watch.retryAfter) return;
    if (woke) watch.retryAfter = now + wakeRetryMs;
    void this.connect('', watch.open, async () => null, 'background');
  }

  private waitForWake(watch: AutoWatch, at: number) {
    const granted = watch.granted;
    if (!granted || this.autoWatchPaused || this.reconnectAt !== null) return;
    if (!watch.waitingLogged) {
      this.note('等待已授权的魔方唤醒。', at);
      watch.waitingLogged = true;
    }
    watch.poll ??= setInterval(() => {
      if (document.visibilityState === 'visible') this.tryBackground(watch);
    }, wakePollMs);
    if (watch.scan || watch.scanUnavailable || typeof granted.watchAdvertisements !== 'function') return;
    const scan = new AbortController();
    const wake = () => this.tryBackground(watch, true);
    watch.scan = scan;
    granted.addEventListener('advertisementreceived', wake);
    scan.signal.addEventListener('abort', () => granted.removeEventListener('advertisementreceived', wake), { once: true });
    const scanFailed = () => {
      if (watch.scan !== scan) return;
      watch.scan = undefined;
      watch.scanUnavailable = true;
      scan.abort();
    };
    try { void granted.watchAdvertisements({ signal: scan.signal }).catch(scanFailed); }
    catch { scanFailed(); }
  }

  private pauseMonitoring(watch: AutoWatch) {
    const scan = watch.scan;
    watch.scan = undefined;
    const wasScanning = !!scan && !scan.signal.aborted;
    if (wasScanning) {
      scan.abort();
      // The App may stop its watcher before invoking connect from the button.
      this.gattSettlesAt = performance.now() + gattSettleMs;
    }
    clearInterval(watch.poll);
    watch.poll = undefined;
    return wasScanning;
  }

  stopAutoWatch() {
    const watch = this.watch;
    if (!watch) return;
    this.watch = null;
    this.pauseMonitoring(watch);
    this.reconnectAt = null;
    if (this.quietAuto && (this.status === 'connecting' || this.status === 'syncing')) {
      this.quietAuto = this.automatic = false;
      this.status = 'off';
      this.cancelConnection();
    }
    this.change();
  }

  forgetDevice() {
    this.stopAutoWatch();
    this.reconnectAt = null;
    this.lastDeviceId = this.lastDevice = this.manualCache = null;
    try { window.localStorage.removeItem(lastDeviceKey); } catch { /* Storage can be unavailable. */ }
    this.change();
  }

  private standby(watch: AutoWatch, reason: string, at: number) {
    this.quietAuto = this.automatic = false;
    watch.failures++;
    this.note(`后台连接失败（${watch.failures}/${maxBackgroundFailures}）：${reason}`, at);
    if (this.autoWatchPaused) {
      this.status = 'fault';
      this.reconnectAt = null;
      this.pauseMonitoring(watch);
      this.error = '后台连接连续失败，已暂停自动重连。请点「选择其他设备」重新选择同一块魔方，并检查是否有其他标签页正在连接。';
      this.note(this.error, at);
    } else {
      this.status = 'off';
      this.error = '';
      watch.retryAfter = at + wakePollMs * 2 ** (watch.failures - 1);
    }
    this.cancelConnection();
    this.waitForWake(watch, at);
    this.change();
  }

  private lose(reason: string, at: number, reconnect = true) {
    if (this.status === 'fault' || this.status === 'off') return;
    if (reconnect && this.status === 'syncing' && this.connectionMode)
      this.noteConnectionFailure('同步首次块状态', this.connectionMode, reason, at);
    const watch = reconnect ? this.watch : null;
    if (watch && this.quietAuto && this.status !== 'connected') return this.standby(watch, reason, at);
    const waiting = watch?.granted && this.status === 'connected';
    // Allow one automatic attempt per interruption. A live turn re-arms it.
    this.reconnectAt = reconnect && this.status === 'connected' && this.lastDevice &&
      this.openConnection && !this.autoRetried ? at + reconnectDelayMs : null;
    this.quietAuto = this.automatic = false;
    this.status = waiting ? 'off' : 'fault';
    this.error = waiting ? '' : reason;
    this.pose.reset();
    this.note(reason, at);
    this.signal({ type: 'lost', reason });
    this.cancelConnection();
    if (waiting) this.waitForWake(watch, at);
    this.change();
  }

  private cancelConnection() {
    this.connectionVersion++;
    this.closing ??= this.closeTransport();
  }
  private async closeTransport() {
    const conn = this.conn;
    const chosen = this.chosen;
    const opening = this.opening;
    this.opening = null;
    this.chosen = null;
    this.conn = null;
    this.sub?.unsubscribe();
    this.sub = null;
    try {
      if (conn) await conn.disconnect();
      else if (opening || chosen?.gatt?.connected) chosen?.gatt?.disconnect();
    } catch { /* Browser may already have dropped GATT. */ }
    try {
      if (opening && !conn) await (await opening).disconnect();
    } catch { /* A failed open may have connected GATT before rejecting. */ }
    finally {
      // Only clean up the captured device, after the old open has settled.
      try { if (chosen?.gatt?.connected) chosen.gatt.disconnect(); } catch { /* Browser may already have dropped GATT. */ }
    }
  }

  async connect(input: string, open: typeof connectGanCube,
    askMac: (deviceName: string, canReadAdvertisements: boolean) => Promise<string | null>, mode: OpenDevice = 'preferred') {
    if (this.status === 'connecting' || this.status === 'syncing' || this.status === 'connected') return;
    const watch = this.watch;
    const effectiveMode = mode === 'preferred' && this.pickerNext ? 'picker' : mode;
    const manualAttempt = effectiveMode === 'preferred' || effectiveMode === 'picker';
    if (!manualAttempt && this.autoWatchPaused) return;
    if (effectiveMode === 'background' && !watch?.granted) return;
    if (watch && manualAttempt) {
      watch.failures = 0;
      watch.retryAfter = -Infinity;
    }
    const manual = normalizeMac(input);
    if (input.trim() && !manual) {
      this.error = 'MAC 应为 6 个十六进制字节。';
      this.change();
      return;
    }
    if (manualAttempt) this.pickerNext = false;
    this.reconnectAt = null;
    this.automatic = effectiveMode === 'automatic';
    this.autoRetried = this.automatic;
    const quiet = effectiveMode === 'background' || (this.automatic && !!watch);
    this.quietAuto = quiet;
    if (watch) this.pauseMonitoring(watch);
    this.openConnection = open;
    const version = ++this.connectionVersion;
    const isCurrent = () => version === this.connectionVersion;
    this.connectionMode = effectiveMode;
    this.begin(performance.now());
    let cancelledMac = false;
    let promptedMac: string | null = null;
    let usedPreferredDevice = false;
    let stage = '检查浏览器授权';
    try {
      if (!window.isSecureContext || !("bluetooth" in navigator)) {
        throw new Error('此浏览器未开放 Web Bluetooth，请使用 Windows Chrome / Edge 打开 localhost。');
      }
      if (this.closing) {
        const closing = this.closing;
        await closing;
        if (!isCurrent()) return;
        if (this.closing === closing) this.closing = null;
      }
      let granted = effectiveMode === 'background' ? watch!.granted : effectiveMode === 'picker' ? null : this.lastDevice;
      const bluetooth = navigator.bluetooth as { getDevices?: () => Promise<GrantedDevice[]> };
      if (!granted && effectiveMode === 'preferred' && this.lastDeviceId && typeof bluetooth.getDevices === 'function') {
        const devices = await bluetooth.getDevices().catch(() => []);
        if (!isCurrent()) return;
        granted = devices.find(device => device.id === this.lastDeviceId) ?? null;
      }
      if ((quiet || effectiveMode === 'automatic') && !granted) throw new Error('找不到上次授权的设备。');
      usedPreferredDevice = effectiveMode === 'preferred' && !!granted;
      stage = granted ? '建链/读取服务' : '选择设备';
      this.chosen = granted;
      if (granted?.gatt?.connected) {
        granted.gatt.disconnect();
        this.gattSettlesAt = performance.now() + gattSettleMs;
      }
      const settleMs = this.gattSettlesAt - performance.now();
      if (settleMs > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(settleMs)));
      if (!isCurrent()) return;

      // Track each open separately so cancellation drains only the current attempt.
      const openDevice = (selected: GrantedDevice | null) => this.opening = open(async (device, isFallback) => {
        if (!isCurrent()) throw new DOMException('连接已取消。', 'AbortError');
        this.chosen = device;
        stage = '建链/读取服务';
        const savedMac = quiet ? normalizeMac(watch?.getMac(device.id) ?? '') : null;
        if (manual || savedMac) return manual ?? savedMac;
        if (this.manualCache && this.manualCache.deviceId === device.id) return this.manualCache.mac;
        if (promptedMac) return promptedMac;
        if (!isFallback || quiet || effectiveMode === 'automatic') return null;

        // The driver's final fallback keeps the selected device available.
        const address = await askMac(device.name || 'GAN i4', typeof device.watchAdvertisements === 'function');
        if (!isCurrent()) throw new DOMException('连接已取消。', 'AbortError');
        cancelledMac = address === null;
        return promptedMac = address;
      }, selected ?? undefined);
      let conn: GanCubeConnection;
      try {
        conn = await openDevice(granted);
      } catch (error) {
        const retryDevice = this.chosen;
        const failedStage = connectionFailureStage(stage, error);
        if (!manualAttempt || !isCurrent() || !retryDevice || !isNetworkError(error) ||
            (failedStage !== '读取服务' && failedStage !== '读取特征') || !/GATT Server is disconnected/i.test(errorDetail(error))) throw error;
        try { retryDevice.gatt?.disconnect(); } catch { /* GATT may already have disconnected. */ }
        this.gattSettlesAt = performance.now() + gattSettleMs;
        this.note(`${failedStage}时连接中断，${serviceRetryMs}ms 后重试一次。`, performance.now());
        this.change();
        await new Promise(resolve => setTimeout(resolve, serviceRetryMs));
        if (!isCurrent()) return;
        // Reuse the selected device so a manual retry cannot open a second chooser.
        conn = await openDevice(retryDevice);
      }
      if (!isCurrent()) {
        // closeTransport owns this late connection and its captured raw GATT handle.
        await this.closing;
        return;
      }
      this.opening = null;
      this.conn = conn;
      stage = '首次读取块状态';
      this.transportReady(conn.deviceName, performance.now());
      this.sub = conn.events$.subscribe(event => this.ingest(event));
      await this.requestFacelets(performance.now(), true);
    } catch (error) {
      if (!isCurrent()) {
        await this.closing;
        return;
      }
      let reason = cancelledMac ? '已取消输入蓝牙地址。' :
        stage === '选择设备' && error instanceof DOMException && error.name === 'NotFoundError'
          ? '未选择设备。唤醒魔方后可重试。' : errorText(error);
      const at = performance.now();
      stage = connectionFailureStage(stage, error);
      if (mode === 'preferred' && isNetworkError(error) &&
          (stage === '建链/读取服务' || stage === '读取服务' || stage === '读取特征')) {
        this.pickerNext = true;
        this.lastDevice = null;
        reason = `${usedPreferredDevice ? '缓存的' : ''}蓝牙连接在建链或读取服务时中断。转动白色面唤醒魔方后，点「重新扫描连接」，在蓝牙列表里选择同一块魔方。`;
      }
      this.noteConnectionFailure(stage, effectiveMode, error, at);
      if (quiet && watch) this.standby(watch, reason, at);
      else this.lose(effectiveMode === 'automatic' ? '自动重连失败。' + reason : reason, at, false);
      await this.closing;
    }
  }
  async disconnect() {
    this.stopAutoWatch();
    this.reconnectAt = null;
    this.lose('蓝牙已断开；重连后请重新对齐方向。', performance.now(), false);
    await this.closing;
  }
  async requestState(at = performance.now()) {
    if (this.status === 'connected' && at - this.commands.lastBatteryAt >= deviceInfoRetryMs)
      this.commands.refreshBattery = true;
    await this.requestFacelets(at);
  }
  private async requestFacelets(at: number, initial = false) {
    const conn = this.conn;
    const commands = this.commands;
    if (!conn || at - this.lastRequest < 350) return;
    if (commands.infoWriting || at < commands.infoQuietUntil) {
      commands.deferredState = true;
      return;
    }
    const started = performance.now();
    this.lastRequest = at;
    commands.deferredState = false;
    commands.stateWrites++;
    try {
      await conn.sendCubeCommand({ type: 'REQUEST_FACELETS' });
    } catch (error) {
      // The first write is part of opening the transport. Later reads can retry normally.
      if (initial) throw error;
      if (this.conn === conn) {
        this.note('读取设备状态失败：' + errorText(error), at);
        this.change();
      }
    } finally {
      commands.stateWrites--;
      commands.lastStateWriteAt = Math.max(commands.lastStateWriteAt, at + performance.now() - started);
    }
  }
  private async requestDeviceInfo(conn: GanCubeConnection, type: DeviceInfoCommand, at: number) {
    const commands = this.commands;
    const started = performance.now();
    const battery = type === 'REQUEST_BATTERY';
    commands.infoWriting = true;
    if (battery) {
      commands.batteryRequests++;
      commands.lastBatteryAt = at;
      commands.batteryReplyBy = at + batteryReplyMs;
      commands.refreshBattery = false;
    } else {
      commands.hardwareRequests++;
      commands.lastHardwareAt = at;
    }
    try {
      await conn.sendCubeCommand({ type });
    } catch (error) {
      if (battery) commands.batteryReplyBy = null;
      if (this.conn === conn) {
        this.note((battery ? '读取设备电量失败：' : '读取设备信息失败：') + errorDetail(error), at);
        this.change();
      }
    } finally {
      // A completed GATT write can still be followed by a burst of notifications.
      commands.infoQuietUntil = at + performance.now() - started + deviceInfoGapMs;
      commands.infoWriting = false;
    }
  }
  cancelVerification() { this.verification = null; }
  verifyState(at: number, purpose: Verification) {
    this.verification = { at, deadline: at + verificationTimeoutMs, purpose };
    void this.requestFacelets(at);
  }
  tick(at: number) {
    if ((this.status === 'fault' || this.status === 'off') && this.reconnectAt !== null && at >= this.reconnectAt && this.openConnection) {
      this.note('正在自动重连上次的 GAN 设备。', at);
      void this.connect('', this.openConnection, async () => null, 'automatic');
      return;
    }
    if (this.status === 'syncing' && at - this.waitSince > 7500) {
      if (!this.quietAuto) this.manualCache = null;
      return this.lose((this.automatic ? '自动重连后' : '') + '没有收到有效块状态。请核对 MAC，关闭其他连接魔方的应用，再重连。', at);
    }
    if (this.status !== 'connected') return;
    const commands = this.commands;
    if (!commands.infoWriting && commands.batteryReplyBy !== null && at >= commands.batteryReplyBy) {
      commands.batteryReplyBy = null;
      this.note('读取设备电量超时：未收到电量通知。', at);
      this.change();
    }
    if (this.ahead) {
      if (at - this.ahead.at >= historyTimeoutMs)
        return this.lose(`设备块状态领先，历史补包未补齐（转动 #${this.serial}，快照 #${this.ahead.serial}）；请重连并重试本题。`, at);
      // Re-read after the Gen4 driver's 500 ms debounce so it can request
      // the missing history even if the player has already stopped turning.
      if (this.conn && at - Math.max(this.ahead.at, this.lastRequest) >= historyRetryMs) {
        this.note(`等待历史补包，重读设备快照（转动 #${this.serial}，快照 #${this.ahead.serial}）。`, at);
        void this.requestFacelets(at);
      }
      return;
    }
    if (this.verification && at > this.verification.deadline)
      return this.lose(this.verification.purpose === 'finish' ? '完成后的块状态校验超时，本题未计入历史。'
        : '未收到可验证的实体状态，请重连后重新读取。', at);
    if (this.verification || commands.deferredState || at - this.lastRequest > 12000) {
      void this.requestFacelets(at);
      return;
    }
    const conn = this.conn;
    if (!conn || commands.stateWrites || commands.infoWriting || at < commands.infoQuietUntil ||
        at - Math.max(this.waitSince, commands.lastStateWriteAt) < deviceInfoGapMs) return;
    const hardwareDue = !this.firmware && commands.hardwareRequests < maxHardwareRequests &&
      at - commands.lastHardwareAt >= deviceInfoRetryMs;
    const batteryDue = (commands.refreshBattery || (this.battery === null && commands.batteryRequests < maxBatteryRequests)) &&
      at - commands.lastBatteryAt >= deviceInfoRetryMs;
    if (hardwareDue && !commands.hardwareRequests) void this.requestDeviceInfo(conn, 'REQUEST_HARDWARE', at);
    else if (batteryDue) void this.requestDeviceInfo(conn, 'REQUEST_BATTERY', at);
    else if (hardwareDue) void this.requestDeviceInfo(conn, 'REQUEST_HARDWARE', at);
  }

  private verifySnapshot(serial: number, value: string, at: number, recovered = false) {
    const pending = this.verification;
    // Arming requires a fresh direct report after any move history is delivered.
    const fresh = pending && !(recovered && pending.purpose !== 'finish') && !this.ahead &&
      at >= pending.at && (serial & 255) === this.serial;
    const expected = this.snapshots.get(serial & 255);
    if (expected !== undefined && expected !== value) {
      if (!fresh || (pending.purpose !== 'prepare' && pending.purpose !== 'reset')) {
        this.lose('设备报告与转动推演不一致；请重连，本题需要重试。', at);
        return;
      }
      // These requests discard the current attempt. A fresh report at the
      // current serial can replace the mirror without changing turn order.
      this.physical = fromFacelets(value);
      this.snapshots.set(serial & 255, value);
      this.note('已用设备快照重新同步实体魔方。', at);
    }
    if (fresh && expected !== undefined) {
      this.verification = null;
      this.signal({ type: 'verified', purpose: pending.purpose, facelets: value });
    }
  }

  ingest(event: GanCubeEvent, at = performance.now()) {
    if (this.status !== 'syncing' && this.status !== 'connected') return;
    switch (event.type) {
      case 'GYRO':
        // MOVE and GYRO timestamps use the same browser monotonic clock.
        if (this.pose.ingest(event.quaternion, event.timestamp) && this.pose.aligned) {
          this.signal({ type: 'pose', at: event.timestamp, basis: this.pose.basis, orientation: this.pose.orientation });
        }
        return;
      case 'DISCONNECT':
        this.lose('设备断开；未完成的记录已作废。重连后请确认输入并对齐方向。', at);
        return;
      case 'HARDWARE':
        this.firmware = [event.hardwareName, event.softwareVersion].filter(Boolean).join(' / ');
        this.gyroSupported = event.gyroSupported;
        this.note('已读取设备信息。', at);
        break;
      case 'BATTERY': {
        const level = event.batteryLevel;
        this.commands.batteryReplyBy = null;
        if (Number.isInteger(level) && level >= 0 && level <= 100) {
          this.battery = level;
          this.commands.refreshBattery = false;
          this.note(`已读取设备电量：${level}%。`, at);
        } else this.note(`设备返回无效电量：${level}。`, at);
        break;
      }
      case 'FACELETS': {
        if (!serialOk(event.serial)) return this.lose('设备块状态序号无效。', at);
        const serial = event.serial & 255;
        let pattern: KPattern;
        try { pattern = fromFacelets(event.facelets); }
        catch (e) { return this.lose(errorText(e), at); }
        this.snapshot = event.facelets;
        this.snapshotSerial = serial;
        if (this.serial === null) {
          this.physical = pattern;
          this.serial = serial;
          this.snapshots.set(serial, event.facelets);
          this.status = 'connected';
          this.waitSince = at;
          if (this.chosen && this.conn) {
            this.lastDevice = this.chosen;
            this.lastDeviceId = this.chosen.id;
            // Keep the driver's storage contract to one key. App owns the optional profile.
            const mac = normalizeMac(this.conn.deviceMAC);
            if (mac) this.manualCache = { deviceId: this.chosen.id, mac };
            try { window.localStorage.setItem(lastDeviceKey, this.chosen.id); } catch { /* in-tab reconnect still works */ }
          }
          this.quietAuto = this.automatic = false;
          if (this.watch) {
            this.pauseMonitoring(this.watch);
            if (this.lastDevice) this.watch.granted = this.lastDevice;
            // Count a connection as successful once the first valid snapshot arrives.
            this.watch.failures = 0;
            this.watch.waitingLogged = false;
            this.watch.retryAfter = -Infinity;
          }
          this.note(`块状态已同步 #${serial}；转动任意一面验证输入。`, at);
        } else if (delta(serial, this.serial) > 0 && delta(serial, this.serial) < 128) {
          // Gen3/4 may deliver a state before the requested move history.
          if (!this.ahead || delta(serial, this.serial) >= delta(this.ahead.serial, this.serial)) {
            const firstAt = this.ahead?.at ?? at;
            if (!this.ahead) this.note(`设备状态 #${serial} 领先，等待历史补包。`, at);
            this.ahead = { serial, facelets: event.facelets, at: firstAt };
          }
        } else if (serial !== this.serial && !this.snapshots.has(serial)) {
          return this.lose('设备报告的转动序号超出可核对范围，请重连。', at);
        } else {
          this.verifySnapshot(serial, event.facelets, event.timestamp);
        }
        break;
      }
      case 'MOVE': {
        if (this.serial === null || !this.physical) return;
        if (!serialOk(event.serial)) return this.lose('设备转动序号无效。', at);
        const serial = event.serial & 255;
        const gap = delta(serial, this.serial);
        if (!gap || gap >= 240) {
          this.note(`忽略重复或过期的转动 #${serial}。`, at);
          break;
        }
        if (gap !== 1 || !isTurn(event.move))
          return this.lose(`转动序号不连续或记号无效（#${this.serial} → #${serial}）；请重连。`, at);
        const wasReady = this.ready;
        const recovered = event.localTimestamp === null;
        if (!recovered) this.autoRetried = false;
        let firstScrambleMove: Turn | undefined;
        // A missed attempt can retry on the next live departure from a solved cube.
        const retryAlignment = this.scrambleAlignment === 'missed' && !this.pose.aligned;
        if ((this.scrambleAlignment === 'armed' || retryAlignment) && !recovered && !this.ahead && isSolved(this.physical)) {
          const sample = this.freshScramblePose(event.localTimestamp ?? at);
          if (!this.pose.aligned) {
            // A non-L/R turn can establish readiness until the first eligible L/R vote.
            this.temporaryScramblePose = !!sample && this.pose.align(at, 'whiteTop', sample);
            const attemptLabel = retryAlignment ? '复原态重试' : '打乱首转';
            this.note(this.pose.aligned ? `${attemptLabel}已对齐白顶绿前。` :
              `${attemptLabel}未取得新鲜姿态，请轻晃后对齐方向。`, at);
          }
          if (sample && isScramblePoseTurn(event.move)) {
            this.scrambleSamples.push(sample);
            this.initialVotePending = true;
          }
          this.scrambleAlignment = this.pose.aligned ? 'done' : 'missed';
          if (!wasReady && this.pose.aligned) firstScrambleMove = event.move;
        }
        this.physical = this.physical.applyMove(event.move);
        this.serial = serial;
        this.snapshots.delete(serial);
        this.snapshots.set(serial, toFacelets(this.physical));
        if (this.snapshots.size > 24) this.snapshots.delete(this.snapshots.keys().next().value!);
        this.note(`#${serial} ${event.move}${recovered ? ' · 历史补包' : ''}`, at);
        this.moveProven = true;
        if (this.ahead?.serial === serial) {
          const snapshot = this.ahead;
          this.ahead = null;
          // Recovery has its own deadline. Give a pending verification its
          // remaining time for a fresh snapshot after the moves catch up.
          if (this.verification) {
            this.verification.deadline += at - Math.max(this.verification.at, snapshot.at);
          }
          this.verifySnapshot(serial, snapshot.facelets, snapshot.at, true);
          if (!this.ready && this.error) return;
          this.note(`历史补包已追上设备快照 #${serial}，块状态一致。`, at);
        }
        if (wasReady) {
          this.signal({ type: 'move', move: event.move, at: event.localTimestamp ?? at,
            cubeAt: event.cubeTimestamp, recovered });
        }
        // The ready signal includes the first turn so the controller can
        // establish the guide without discarding or applying that turn twice.
        this.publishReady(firstScrambleMove);
        if (this.initialVotePending) this.temporaryScramblePose = false;
        this.initialVotePending = false;
        break;
      }
    }
    this.change();
  }

  poseLabel(at: number) {
    if (this.status !== 'connected' && this.status !== 'syncing') return '姿态未连接';
    // Gen4's upstream capability flag is an older model-name allowlist.
    // Positive evidence is a valid sample, including on models absent from that list.
    if (!this.pose.latest) return '未收到姿态 · 检查陀螺仪与省电模式';
    if (at - this.pose.lastAt > poseFreshMs) return '暂未收到新姿态 · 请轻晃魔方';
    return this.pose.aligned ? '实时姿态' : '姿态可用 · 待对齐';
  }

  get poseAlignmentHint() {
    if (this.status !== 'connected') return '等待同步实体块状态。';
    if (!this.scrambleAlignment || this.scrambleAlignment === 'done') return '请手动对齐当前握持方向。';
    if (this.ahead) return '等待历史面转补齐后再试。';
    const restored = this.physical && isSolved(this.physical);
    if (this.scrambleAlignment === 'missed') return restored
      ? '首转错过，白顶绿前转一面重试，或手动对齐。'
      : '首转错过，请复原后重试，或手动对齐。';
    return restored ? '等待复原态首转，请白顶绿前握持。' : '实体未复原，请先复原或手动对齐。';
  }
}
