// XuShuxi — synthetic Gen4 encrypted notifications drive the real upstream BLE API.
import { createCipheriv } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { apply, axis, fromGanTurn, invert, parseTurns, solved, toFacelets, type Turn } from '../src/cube.ts';

const mac = 'C1:23:45:67:89:AB';
const service = '00000010-0000-fff7-fff6-fff5fff4fff0';
const command = '0000fff5-0000-1000-8000-00805f9b34fb';
const notify = '0000fff6-0000-1000-8000-00805f9b34fb';
const salt = mac.split(':').reverse().map(x => parseInt(x, 16));
function encrypted(bytes: Uint8Array) {
  const key = [1, 2, 66, 40, 49, 145, 22, 7, 32, 5, 24, 84, 66, 17, 18, 83];
  const iv = [17, 3, 50, 40, 33, 1, 118, 39, 32, 149, 120, 20, 50, 18, 2, 67];
  const salted = (src: number[]) => Uint8Array.from(src.map((x, i) => i < 6 ? (x + salt[i]) % 255 : x));
  for (const offset of [0, bytes.length - 16]) {
    const cipher = createCipheriv('aes-128-cbc', salted(key), salted(iv));
    cipher.setAutoPadding(false);
    bytes.set(cipher.update(bytes.slice(offset, offset + 16)), offset);
  }
  return [...bytes];
}
function faceletPacket(serial: number, facelets: string) {
  const b = new Uint8Array(20);
  const d = new DataView(b.buffer);
  b[0] = 0xed; b[1] = 16; d.setUint16(2, serial, true);
  // Kociemba facelet indexes from the upstream wire format, independent of app conversion.
  const c = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
  const e = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
  const names = (indexes: number[]) => indexes.map(i => 'URFDLB'[Math.floor(i / 9)]).join('');
  const setBits = (index: number, width: number, value: number) => {
    for (let i = 0; i < width; i++) if ((value >> (width - i - 1)) & 1) b[(index + i) >> 3] |= 1 << (7 - ((index + i) & 7));
  };
  for (const [map, n, p, pw, o, ow] of [[c, 7, 32, 3, 53, 2], [e, 11, 69, 4, 113, 1]] as const) {
    const home = map.map(names);
    for (let i = 0; i < n; i++) {
      const local = map[i].map(index => facelets[index]).join('');
      const index = home.findIndex(h => (local + local).includes(h));
      const twist = local.indexOf(home[index][0]);
      setBits(p + i * pw, pw, index);
      setBits(o + i * ow, ow, twist);
    }
  }
  return encrypted(b);
}
function movePacket(serial: number, move: Turn) {
  const b = new Uint8Array(20);
  const d = new DataView(b.buffer);
  b[0] = 1; b[1] = 7; d.setUint32(2, 10000 + 95 * serial, true); d.setUint16(6, serial, true);
  b[8] = (move.endsWith("'") ? 0x40 : 0) | [2, 32, 8, 1, 16, 4]['URFDLB'.indexOf(move[0])];
  return encrypted(b);
}
function gyroPacket(q: number[]) {
  const b = new Uint8Array(20);
  const d = new DataView(b.buffer);
  b[0] = 0xec; b[1] = 10;
  q.forEach((v, i) => d.setUint16(2 + i * 2, Math.round(Math.abs(v) * 32767) + (v < 0 ? 32768 : 0)));
  return encrypted(b);
}

test('真实 GAN 库解码合成 Gen4 GATT，覆盖虚拟 XC 和实体全还原', async ({ page }) => {
  const physicalMoves = parseTurns("R U' F L L D");
  let physical = apply(physicalMoves);
  let serial = 40;
  await page.addInitScript(({ service, command, notify, initial }) => {
    // Only the BLE boundary is synthetic. Production picker, AES, protocol
    // driver, cubie validation and renderer run without test-only code paths.
    const notifications = new EventTarget() as EventTarget & { value: DataView };
    Object.assign(notifications, { startNotifications: async () => notifications, stopNotifications: async () => notifications });
    const fixture = { packet: initial, writes: 0, selections: 0, connects: 0, send(bytes: number[]) {
      notifications.value = new DataView(Uint8Array.from(bytes).buffer);
      notifications.dispatchEvent(new Event('characteristicvaluechanged'));
    }, disconnect() {
      gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected'));
    } };
    const sendCommand = { async writeValue() {
      fixture.writes++;
      window.setTimeout(() => fixture.send(fixture.packet), 10);
    } };
    const devService = { uuid: service, async getCharacteristic(uuid: string) {
      if (uuid === command) return sendCommand;
      if (uuid === notify) return notifications;
      throw new Error('unexpected characteristic');
    } };
    const gatt = { connected: false, async connect() {
      fixture.connects++;
      this.connected = true;
      return this;
    }, async getPrimaryServices() {
      // Drop the first GATT connection after connect resolves, before services arrive.
      if (fixture.connects === 1) {
        fixture.disconnect();
        throw new DOMException('GATT Server is disconnected. Cannot retrieve services.', 'NetworkError');
      }
      return [devService];
    }, disconnect: fixture.disconnect };
    const device = Object.assign(new EventTarget(), { id: 'test-gen4', name: 'GAN i4 · 合成报文', gatt });
    Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => { fixture.selections++; return device; } } });
    Object.assign(window, { fixture });
  }, { service, command, notify, initial: faceletPacket(serial, toFacelets(physical)) });

  const sendMove = async (v: Turn) => {
    const move = fromGanTurn(v);
    physicalMoves.push(move);
    physical = physical.applyMove(move);
    serial++;
    await page.evaluate(({ update, packet }) => {
      const fixture = (window as unknown as { fixture: { packet: number[]; send: (bytes: number[]) => void } }).fixture;
      fixture.packet = update;
      fixture.send(packet);
    }, { update: faceletPacket(serial, toFacelets(physical)), packet: movePacket(serial, move) });
  };
  const sendGyro = async (q: number[]) => page.evaluate(packet =>
    (window as unknown as { fixture: { send: (bytes: number[]) => void } }).fixture.send(packet), gyroPacket(q));
  await page.goto('/');
  await page.getByRole('button', { name: '设备', exact: true }).click();
  const connect = page.locator('.device-buttons');
  const dialog = page.getByRole('dialog', { name: '输入蓝牙地址' });
  await connect.getByRole('button', { name: '连接 GAN i4' }).click();
  await expect(dialog).toContainText('已选中 GAN i4');
  await expect(dialog).toContainText('当前浏览器未开放蓝牙广播读取');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('alert')).toContainText('已取消输入蓝牙地址');
  await connect.getByRole('button', { name: '重新连接' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('蓝牙地址').fill('bad');
  await expect(dialog.getByRole('button', { name: '继续连接' })).toBeDisabled();
  await dialog.getByLabel('蓝牙地址').fill(mac);
  await dialog.getByRole('button', { name: '继续连接' }).click();
  await expect(page.getByText('设备快照 #40')).toBeVisible();
  const connectionCounts = await page.evaluate(() => {
    const { selections, connects } = (window as unknown as { fixture: { selections: number; connects: number } }).fixture;
    return { selections, connects };
  });
  expect(connectionCounts).toEqual({ selections: 2, connects: 2 });
  await expect(page.getByText('未收到姿态', { exact: false })).toBeVisible();
  await sendGyro([1, 0, 0, 0]);
  await page.getByRole('button', { name: '白底绿前 · 对齐方向' }).click();
  await sendMove('D');
  await expect(page.getByText('已收到有效面转')).toBeVisible();
  await page.getByRole('button', { name: '练习', exact: true }).click();
  await expect(page.getByText('实时姿态', { exact: true })).toBeVisible();
  await expect(page.getByTestId('qtm')).toHaveText('0');

  await page.getByRole('button', { name: '题目与观察设置' }).click();
  await page.getByRole('textbox', { name: '自定义打乱' }).fill('R F');
  await page.getByRole('button', { name: '载入', exact: true }).click();
  const canvas = page.getByRole('img', { name: '虚拟训练三维魔方' }).locator('canvas');
  const cubeImage = () => canvas.screenshot();
  const still = await cubeImage();
  await sendGyro([0.8, 0.3, -0.3, Math.sqrt(0.18)]);
  await expect.poll(async () => still.equals(await cubeImage())).toBe(false);
  await expect(page.getByTestId('qtm')).toHaveText('0');

  await page.getByRole('button', { name: '拖动校准' }).click();
  const beforeDrag = await cubeImage();
  const bounds = (await canvas.boundingBox())!;
  const controls = (await page.getByRole('button', { name: '确认方向' }).boundingBox())!;
  expect(controls.y).toBeGreaterThan(bounds.y + bounds.height);
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 85, y + 55, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => beforeDrag.equals(await cubeImage())).toBe(false);
  const calibrated = await cubeImage();
  await page.getByRole('button', { name: '确认方向' }).click();
  await expect(page.getByRole('button', { name: '拖动校准' })).toBeVisible();
  expect(calibrated.equals(await cubeImage())).toBe(true);
  await page.getByRole('button', { name: '切换正视' }).click();
  await expect.poll(async () => calibrated.equals(await cubeImage())).toBe(false);
  await page.getByRole('button', { name: '切换立体视角' }).click();
  await expect.poll(async () => calibrated.equals(await cubeImage())).toBe(true);
  await sendGyro([1, 0, 0, 0]);
  await expect.poll(async () => calibrated.equals(await cubeImage())).toBe(false);
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await sendMove("F'");
  await expect(page.getByTestId('qtm')).toHaveText('1');
  await sendMove("R'");
  await expect(page.getByRole('status')).toHaveText('目标达成');
  await expect(page.getByTestId('qtm')).toHaveText('2');
  await sendMove('U');
  await expect(page.getByRole('status')).toHaveText('目标达成');
  await sendMove("U'");
  await expect(page.getByRole('heading', { name: '第 2 题', exact: true })).toBeVisible();
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await expect(page.getByText('实时姿态', { exact: true })).toBeVisible();

  await sendMove('U');
  await sendMove("U'");
  await expect(page.getByRole('heading', { name: '第 2 题', exact: true })).toBeVisible();
  await expect(page.getByTestId('qtm')).toHaveText('2');
  await page.evaluate(() => (window as unknown as { fixture: { disconnect: () => void } }).fixture.disconnect());
  // Reconnect to the granted cube without reopening the chooser.
  await expect(page.getByText('正在自动重连', { exact: true })).toBeVisible();
  await expect(page.getByText('GAN 已连接', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { fixture: { selections: number } }).fixture.selections)).toBe(2);
  await sendGyro([1, 0, 0, 0]);
  await expect(page.getByRole('button', { name: '对齐方向', exact: true })).toBeEnabled();
  await sendMove('U');
  await expect(page.getByRole('status')).toHaveText('等待设备就绪');
  await page.getByRole('button', { name: '对齐方向', exact: true }).click();
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await expect(page.getByRole('status')).toHaveText('观察');

  // The explicit input toggle keeps the same live BLE session when switching back.
  const input = page.getByRole('group', { name: '输入方式' });
  await input.getByRole('button', { name: '模拟输入' }).click();
  await expect(input.getByRole('button', { name: '模拟输入' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '全还原', exact: true }).click();
  await expect(page.locator('.arena-foot code')).toBeVisible();
  await input.getByRole('button', { name: '真实输入' }).click();
  await expect(input.getByRole('button', { name: '真实输入' })).toHaveAttribute('aria-pressed', 'true');
  const capture = page.getByRole('button', { name: '使用自定义局面' });
  const formula = page.getByLabel('本轮随机打乱公式');
  await expect(capture).toBeEnabled();
  await expect(page.getByRole('status')).toHaveText('手动打乱');
  const firstFormula = await formula.innerText();
  expect(parseTurns(firstFormula)).toHaveLength(22);

  // Manual scramble turns remain outside the attempt. Reset also requires a
  // new report, and a solved cube can't be armed for a scored attempt.
  await sendMove('B');
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await page.getByRole('button', { name: '重置状态' }).click();
  await expect(page.getByText('实体魔方尚未还原，请先还原再重置。')).toBeVisible();
  for (const move of invert(physicalMoves).map(fromGanTurn)) await sendMove(move);
  expect(toFacelets(physical)).toBe(toFacelets(solved));
  await page.getByRole('button', { name: '重置状态' }).click();
  await expect(capture).toBeEnabled();
  await capture.click();
  await expect(page.getByText('请先手动打乱实体魔方。')).toBeVisible();
  // The recording assertions below require a white-top baseline; the prior
  // XC used yellow-top alignment, and this scramble is entered manually.
  await page.getByRole('button', { name: '设备', exact: true }).click();
  await sendGyro([1, 0, 0, 0]);
  await page.getByRole('button', { name: '白顶绿前 · 对齐方向', exact: true }).click();
  await page.getByRole('button', { name: '练习', exact: true }).click();
  const manual = parseTurns("L U R' D F");
  for (const move of manual) await sendMove(move);
  await capture.click();
  await expect(page.getByRole('status')).toHaveText('观察');
  await expect(page.getByTestId('qtm')).toHaveText('0');
  const [first, ...remaining] = invert(manual);
  await sendGyro([1, 0, 0, 0]);
  await sendMove(first);
  // Pose capture uses the notification clock, so leave a sample interval before yawing.
  await page.waitForTimeout(65);
  await sendGyro([1, 0, 0, 0]);
  await page.waitForTimeout(65);
  await sendGyro([Math.SQRT1_2, 0, 0, -Math.SQRT1_2]);
  for (const move of remaining) await sendMove(move);
  await expect(page.getByRole('status')).toHaveText('目标达成');
  await expect(page.getByTestId('qtm')).toHaveText('5');
  const reference = page.getByRole('region', { name: '本题参考解法' });
  await expect(reference.getByLabel('CFOP 阶段')).toBeVisible({ timeout: 25_000 });
  const preview = reference.locator('canvas');
  await expect(preview).toBeVisible({ timeout: 12_000 });
  const live = page.getByRole('img', { name: '实体状态三维魔方' }).locator('canvas');
  await expect(reference.getByRole('button', { name: /还原视角/ })).toHaveCount(0);
  const liveBeforeGyro = await live.screenshot();
  const refBeforeGyro = await preview.screenshot();
  await sendGyro([0.65, -0.3, 0.55, Math.sqrt(0.185)]);
  await expect.poll(async () => liveBeforeGyro.equals(await live.screenshot())).toBe(false);
  await expect.poll(async () => refBeforeGyro.equals(await preview.screenshot())).toBe(false);
  await expect(reference.getByRole('slider')).toHaveValue('0');
  const refBeforeViewChange = await preview.screenshot();
  await page.getByRole('button', { name: '切换正视' }).click();
  await expect.poll(async () => refBeforeViewChange.equals(await preview.screenshot())).toBe(false);
  await reference.getByLabel('CFOP 阶段').selectOption('PLL');
  await expect(reference.getByRole('heading', { name: 'PLL', exact: true })).toBeVisible();
  await expect(reference.getByRole('button', { name: /还原视角/ })).toHaveCount(0);
  await sendMove('R');
  await sendMove("R'");
  await expect(capture).toBeEnabled();
  await expect(page.getByRole('heading', { name: '第 3 题', exact: true })).toBeVisible();
  await expect(formula).not.toHaveText(firstFormula);
  const nextFormula = parseTurns(await formula.innerText());
  expect(nextFormula).toHaveLength(22);
  await expect(formula).toHaveAttribute('title', '白顶绿前');
  const progress = page.getByLabel('打乱进度');
  const wrong: [Turn, Turn] = axis(nextFormula[0]) === axis('U') ? ['F', 'B'] : ['U', 'D'];
  const [undoSecond, undoFirst] = invert(wrong);
  await sendMove(fromGanTurn(wrong[0]));
  await expect(progress).toContainText('回退 ' + undoFirst);
  await sendMove(fromGanTurn(wrong[1]));
  await expect(progress).toContainText('回退 ' + undoSecond + ' ' + undoFirst);
  await sendMove(fromGanTurn(undoFirst));
  await expect(progress).toHaveText('打乱偏离，回退 ' + undoSecond);
  await sendMove(fromGanTurn(undoSecond));
  await expect(progress).toContainText('已核对 0 / 22');
  const quarterTurns = nextFormula.flatMap(move => {
    const quarter = (move[0] + "'") as Turn;
    return move.endsWith('2') ? [quarter, quarter] : [move];
  });
  const firstHalf = nextFormula.findIndex(move => move.endsWith('2'));
  for (const [i, move] of quarterTurns.slice(0, -1).entries()) {
    await sendMove(fromGanTurn(move));
    if (i === firstHalf) await expect(progress).toContainText('还差一转 ' + move);
  }
  await expect(page.getByRole('status')).toHaveText('手动打乱');
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await sendMove(fromGanTurn(quarterTurns.at(-1)!));
  await expect(page.getByRole('status')).toHaveText('观察');
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await sendMove(fromGanTurn(invert(quarterTurns).at(0)!));
  await expect(page.getByRole('status')).toHaveText('练习中');
  await expect(page.getByTestId('qtm')).toHaveText('1');
  // The physical snapshot wins when explicitly preparing a new scramble.
  physical = solved;
  await page.evaluate(packet => {
    (window as unknown as { fixture: { packet: number[] } }).fixture.packet = packet;
  }, faceletPacket(serial, toFacelets(solved)));
  await page.getByRole('button', { name: '重置状态' }).click();
  await expect(progress).toContainText('已核对 0 / 22');
  await expect(live).toBeVisible();
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await expect(page.locator('.history-item')).toHaveCount(2);
  await expect(page.locator('.history-item').first()).toContainText('全还原');
  await expect(page.locator('.history-item').first()).toContainText('GAN');
  await page.locator('.history-item').first().click();
  await expect(page.getByText('手动打乱 · 实体起始局面')).toBeVisible();
  await expect(page.getByLabel('CFOP 阶段')).toBeVisible({ timeout: 25_000 });
  await page.getByText('流畅度与逐步记录', { exact: true }).click();
  const rhythm = page.getByRole('region', { name: '流畅度分析' });
  const rotation = rhythm.getByRole('button', { name: '第 2 步前 · 90°' });
  await expect(rotation).toBeVisible();
  await rotation.click();
  await expect(rhythm.getByText(/第 2 步附近 · 红前 · 白顶/)).toBeVisible();
  await expect(page.getByRole('slider', { name: '我的操作跳转步数' })).toHaveValue('2');
  await expect(page.getByRole('button', { name: '记录朝向' })).toHaveAttribute('aria-pressed', 'true');
  const replay = page.getByRole('img', { name: '我的操作三维魔方' }).locator('canvas');
  await page.getByRole('button', { name: '跟随实时' }).click();
  const replayBeforeGyro = await replay.screenshot();
  await sendGyro([1, 0, 0, 0]);
  await expect.poll(async () => replayBeforeGyro.equals(await replay.screenshot())).toBe(false);
  const snapshot = await page.evaluate(() => {
    const [latest] = JSON.parse(localStorage.getItem('cross-lab.attempts.v1')!);
    return latest.question.facelets;
  });
  expect(snapshot).toBe(toFacelets(apply(manual)));

  // Full-solve reconnect: start the actual assigned scramble without clicking alignment.
  await page.getByRole('button', { name: '练习', exact: true }).click();
  await page.evaluate(() => (window as unknown as { fixture: { disconnect: () => void } }).fixture.disconnect());
  await expect(page.getByText('正在自动重连', { exact: true })).toBeVisible();
  await expect(page.getByText('GAN 已连接', { exact: true })).toBeVisible();
  await sendGyro([0.8, 0.3, -0.3, Math.sqrt(0.18)]);
  const assigned = parseTurns(await formula.innerText()).flatMap(move =>
    move.endsWith('2') ? [move[0] as Turn, move[0] as Turn] : [move]);
  await sendMove(fromGanTurn(assigned[0]));
  await expect(page.getByRole('status')).toHaveText('手动打乱');
  await expect(page.getByText('实时姿态', { exact: true })).toBeVisible();
  await expect(progress).toContainText(assigned[0] === parseTurns(await formula.innerText())[0] ? '已核对 1 / 22' : '还差一转');
  await expect(page.getByTestId('qtm')).toHaveText('0');
  for (const move of assigned.slice(1)) await sendMove(fromGanTurn(move));
  await expect(page.getByRole('status')).toHaveText('观察');
  await expect(page.getByTestId('qtm')).toHaveText('0');
});
