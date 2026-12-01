// XuShuxi
import { expect, test } from '@playwright/test';
import { apply, example, goal, hasCross, hasOLL, hasPair, invert, parseTurns, slots, toFacelets, type Turn } from '../src/cube.ts';
import { hasPLL } from '../src/solver.ts';
import type { Result } from '../src/training.ts';
import type { PoseSample } from '../src/solvePose.ts';

test('球面拖拽以所选面的中心为起点', async ({ page }) => {
  await page.goto('/');
  const canvas = page.getByRole('img', { name: '虚拟训练三维魔方' }).locator('canvas');
  const bounds = (await canvas.boundingBox())!;
  const x = Math.round(bounds.x + bounds.width / 2);
  const y = Math.round(bounds.y + bounds.height / 2);
  // At the default angle these two points are on the front, and the third is on the right.
  const frontX = x - Math.round(bounds.height * 0.13);
  const rightX = x + Math.round(bounds.height * 0.24);
  const original = await canvas.screenshot();
  const drag = async (fromX: number, fromY: number, steps: number) => {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(fromX, fromY + 55, { steps });
    await page.mouse.up();
    return canvas.screenshot();
  };
  const front = await drag(frontX, y, 1);
  expect(front.equals(original)).toBe(false);
  await page.getByRole('button', { name: '重置练习视角' }).click();
  expect((await drag(x, y + 20, 12)).equals(front)).toBe(true);
  await page.getByRole('button', { name: '重置练习视角' }).click();
  const right = await drag(rightX, y, 12);
  expect(right.equals(original)).toBe(false);
  expect(right.equals(front)).toBe(false);
  await page.getByRole('button', { name: '重置练习视角' }).click();
  await page.mouse.move(rightX, y);
  await page.mouse.down();
  await page.mouse.move(rightX + 45, y + 55, { steps: 8 });
  await page.mouse.move(rightX, y, { steps: 8 });
  await page.mouse.up();
  expect((await canvas.screenshot()).equals(original)).toBe(true);
  await expect(page.getByTestId('qtm')).toHaveText('0');
});

test('同一局面：多条 Cross、四个 XC 槽、六块轨迹与真实三维控件', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('img', { name: '虚拟训练三维魔方' }).locator('canvas')).toBeVisible();
  expect(await page.evaluate(() => window.isSecureContext && 'bluetooth' in navigator)).toBe(true);
  await page.getByRole('button', { name: '题目与观察设置' }).click();
  await page.getByRole('button', { name: '载入示例题' }).click();
  await expect(page.locator('.arena-foot code')).toHaveText(example.join(' '));
  for (const move of invert(example)) {
    const button = page.getByRole('button', { name: '模拟 ' + move, exact: true });
    if (await button.isDisabled()) break;
    await button.click();
  }
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await page.locator('.history-item').first().click();
  await expect(page.getByRole('heading', { name: '训练复盘' })).toBeVisible();
  await expect(page.getByText('搜索结束', { exact: true })).toBeVisible({ timeout: 42_000 });
  const cross = page.getByLabel('Cross 路线', { exact: false });
  await expect(cross.locator('option').first()).toContainText('最短');
  expect(await cross.locator('option').count()).toBeGreaterThan(1);
  for (const slot of ['BR', 'BL', 'FL', 'FR']) {
    await page.getByRole('button', { name: new RegExp('^' + slot + ' ') }).click();
    await expect(page.getByRole('heading', { name: 'XCross · ' + slot })).toBeVisible();
    await expect(page.getByLabel('XC 路线', { exact: false }).locator('option').first()).toContainText('最短');
  }
  await expect(page.locator('.piece-table tbody tr')).toHaveCount(12);
  await page.getByRole('button', { name: 'XCross · FR下一步', exact: true }).click();
  await expect(page.locator('.route-alt .piece-table tr.changed').first()).toBeVisible();
  await page.getByRole('button', { name: 'XCross · FR上一步', exact: true }).click();
  await expect(page.locator('.route-alt .piece-table tr.changed')).toHaveCount(0);
  await page.getByRole('button', { name: '普通 Cross下一步', exact: true }).click();
  await page.getByLabel('高亮 DF XCross · FR').uncheck();
  const canvas = page.getByRole('img', { name: '普通 Cross三维魔方' }).locator('canvas');
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down(); await page.mouse.move(bounds.x + 40, bounds.y + 50, { steps: 7 }); await page.mouse.up();
  await page.getByRole('button', { name: '练习', exact: true }).click();
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  const scramble = page.locator('.arena-foot code');
  await expect(scramble).not.toHaveText(example.join(' '));
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await expect(page.getByText('完成后显示解法')).toBeVisible();
  await expect(page.getByRole('button', { name: '练习', exact: true })).toHaveAttribute('aria-current', 'page');
  expect(errors).toEqual([]);
});

test('自动出题和求解，模拟完成后换题并回放历史', async ({ page }) => {
  await page.goto('/');
  const scramble = page.locator('.arena-foot code');
  const first = await scramble.innerText();
  expect(parseTurns(first)).toHaveLength(22);
  const reference = page.getByRole('region', { name: '本题参考解法' });
  await expect(reference).toContainText('完成后显示解法');
  await expect(reference.locator('.route-preview')).toHaveCount(0);
  for (const move of invert(parseTurns(first))) {
    const button = page.getByRole('button', { name: '模拟 ' + move, exact: true });
    if (await button.isDisabled()) break;
    await button.click();
  }
  const xcross = reference.locator('.route-preview');
  await expect(xcross.getByRole('heading', { name: /^XCross/ })).toBeVisible({ timeout: 45_000 });
  await expect(reference.getByRole('heading', { name: /^Cross / })).toHaveCount(0);
  const steps = await xcross.locator('.move-sequence button').allTextContents();
  const moves = parseTurns(steps.slice(1).join(' '));
  await expect(xcross.locator('canvas')).toBeInViewport({ ratio: 1 });
  expect(goal(apply(moves, apply(parseTurns(first))), 'XC', 'auto')).toBeTruthy();
  await page.getByRole('button', { name: '下一题' }).click();
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await expect(scramble).not.toHaveText(first);
  expect(parseTurns(await scramble.innerText())).toHaveLength(22);
  await expect(reference.locator('.route-preview')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await page.locator('.history-item').first().click();
  await expect(page.getByRole('heading', { name: '训练复盘' })).toBeVisible();
  await page.getByRole('button', { name: '回放我的路线' }).click();
  await page.getByRole('button', { name: '我的操作播放', exact: true }).click();
  await expect(page.getByText(/事件偏移/)).toBeVisible();
  await expect(page.getByRole('slider', { name: '我的操作跳转步数' })).not.toHaveValue('0');
});

test('全还原随机出题，复盘的 CFOP 分段达到各自目标', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '全还原', exact: true }).click();
  const scramble = page.locator('.arena-foot code');
  const first = await scramble.innerText();
  expect(parseTurns(first)).toHaveLength(22);
  const reference = page.getByRole('region', { name: '本题参考解法' });
  await expect(reference).toContainText('完成后显示解法');
  await page.getByRole('button', { name: '模拟 U', exact: true }).click();
  await page.getByRole('button', { name: "模拟 U'", exact: true }).click();
  for (const move of invert(parseTurns(first))) {
    await page.getByRole('button', { name: '模拟 ' + move, exact: true }).click();
  }
  await expect(page.getByRole('status')).toHaveText('目标达成');
  const currentReview = page.getByRole('region', { name: '本次复盘' });
  await expect(currentReview.getByRole('heading', { name: '我的操作' })).toBeVisible();
  const splitTable = currentReview.getByRole('table', { name: '实际 CFOP 分段' });
  expect([8, 9]).toContain(await splitTable.locator('tbody').getByRole('row').count());
  await expect(splitTable.getByRole('rowheader', { name: 'F2L', exact: true })).toBeVisible();
  await expect(splitTable.getByRole('button', { name: /^F2L/ })).toHaveCount(4);
  await expect(splitTable.getByRole('columnheader', { name: '观察 (秒)' })).toBeVisible();
  await expect(splitTable.getByRole('columnheader', { name: '操作 (秒)' })).toBeVisible();
  await expect(splitTable.getByRole('columnheader', { name: '总计 (秒)' })).toBeVisible();
  await expect(splitTable.getByRole('columnheader', { name: 'TPS' })).toBeVisible();
  await expect(splitTable.getByRole('rowheader', { name: '分段合计' })).toBeVisible();
  await expect(splitTable).toBeInViewport({ ratio: 1 });
  await expect(currentReview.getByRole('img', { name: '我的操作三维魔方' })).toBeInViewport({ ratio: 1 });
  const arena = page.getByRole('region', { name: '练习区域' });
  expect((await currentReview.boundingBox())!.width).toBeGreaterThan((await arena.boundingBox())!.width);
  const replay = currentReview.getByRole('slider', { name: '我的操作跳转步数' });
  const crossRow = splitTable.getByRole('row', { name: /^Cross / });
  const crossMoves = (await crossRow.getByRole('cell').first().innerText()).trim();
  await crossRow.getByRole('button', { name: 'Cross', exact: true }).click();
  await expect(replay).toHaveAttribute('max', crossMoves);
  await currentReview.getByRole('button', { name: '切回整次' }).click();
  await expect(replay).toHaveAttribute('max', '24');
  const stages = reference.getByLabel('CFOP 阶段');
  await expect(stages).toBeVisible({ timeout: 45_000 });
  await expect(reference.getByText('六面转动 · HTM · 已验证最短')).toBeVisible({ timeout: 12_000 });
  const buttons = await reference.locator('.move-sequence button').allTextContents();
  const route = parseTurns(buttons.slice(1).join(' '));
  expect(hasCross(apply(route, apply(parseTurns(first))))).toBe(true);
  await expect(reference.getByLabel('本段步数对比（HTM）').locator('dd').nth(1)).toHaveText(String(route.length));
  await expect(page.getByRole('button', { name: '练习', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(reference.getByLabel('CFOP 阶段')).toBeVisible();
  await currentReview.getByText('流畅度与逐步记录', { exact: true }).click();
  const rhythm = page.getByRole('region', { name: '流畅度分析' });
  const bars = rhythm.getByRole('group', { name: '逐步间隔图' });
  await expect(bars.getByRole('button')).toHaveCount(24);
  await bars.getByRole('button', { name: /^第 2 步 U'/ }).click();
  await expect(replay).toHaveValue('2');
  await rhythm.getByRole('button', { name: '第 1–2 步回到同一局面' }).click();
  await expect(replay).toHaveValue('0');
  await rhythm.getByText('查看每一步的时间').click();
  await expect(rhythm.getByRole('table')).toContainText('模拟输入');
  await page.getByRole('button', { name: '练习', exact: true }).click();
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  await expect(scramble).not.toHaveText(first);
  await expect(reference).toContainText('完成后显示解法');
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await page.locator('.history-item').first().click();
  await expect(page.getByRole('heading', { name: '全还原复盘' })).toBeVisible();
  await expect(page.getByRole('button', { name: '我的操作播放' })).toBeVisible();
  await expect(page.getByLabel('CFOP 阶段')).toBeVisible({ timeout: 45_000 });
});

test('逐段最短示例使用实际阶段起点，保留已完成的槽位', async ({ page }) => {
  const solution = parseTurns("R U R' L' U L R' U R L U L' R U R' U R U2 R' R U R' U' R' F R2 U' R' U' R U R' F'");
  const scramble = invert(solution);
  const record: Result = { id: 'actual-stages', date: 0, source: 'gan', achieved: 'Full', qtm: 0,
    observationMs: 1200, elapsedMs: 2800,
    question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble: [], facelets: toFacelets(apply(scramble)) },
    moves: solution.map((move, i) => ({ move, at: i * 100 })) };
  await page.addInitScript(record => localStorage.setItem('cross-lab.attempts.v1', JSON.stringify([record])), record);
  // Physical records can reconstruct their stage state without the old whole-solve module.
  await page.route(/\/(?:cubing_search|search-[\w-]+)\.js(?:\?|$)/, route => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await page.locator('.history-item').first().click();
  const ref = page.getByRole('region', { name: '本段参考解法' });
  const select = ref.getByLabel('CFOP 阶段');
  const actual = page.getByLabel('实际 CFOP 分段');
  const checks = [
    ['F2L · FR', 0], ['F2L · FL', 3], ['F2L · BR', 6], ['F2L · BL', 9], ['OLL', 12], ['PLL', 19],
  ] as const;
  for (const [label, offset] of checks) {
    await actual.getByRole('button', { name: label, exact: true }).click();
    await expect(select).toHaveValue(label);
    await expect(ref.getByText(`从本次第 ${offset} 转后的实际局面出发`)).toBeVisible();
    await expect(ref.getByText('六面转动 · HTM · 已验证最短')).toBeVisible({ timeout: 11_000 });
    const text = await ref.locator('.move-sequence button').allTextContents();
    const entry = apply(solution.slice(0, offset), apply(scramble));
    const end = apply(parseTurns(text.slice(1).join(' ')), entry);
    expect(hasCross(end)).toBe(true);
    for (const slot of slots)
      if (hasPair(entry, slot) || label === 'F2L · ' + slot) expect(hasPair(end, slot)).toBe(true);
    if (label === 'OLL') expect(hasOLL(end)).toBe(true);
    if (label === 'PLL') {
      expect(hasPLL(end)).toBe(true);
      expect(text.length - 1).toBeLessThan(14);
    }
  }
});

test('历史回放在两次面转之间连续播放记录的转体', async ({ page }) => {
  const poseSamples: PoseSample[] = Array.from({ length: 11 }, (_, i) => {
    const halfAngle = i * Math.PI / 40;
    return [i * 180, 1, 0, Math.round(10000 * Math.sin(halfAngle)), 0, Math.round(10000 * Math.cos(halfAngle))];
  });
  const record: Result = {
    id: 'orientation-replay-fixture', date: 0, source: 'gan', achieved: 'Full', qtm: 2,
    observationMs: 350, elapsedMs: 1800, poseSamples,
    question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble: [], facelets: toFacelets(apply(['R', 'U'])) },
    moves: [{ move: "U'", at: 0 }, { move: "R'", at: 1800 }],
  };
  await page.addInitScript(record => localStorage.setItem('cross-lab.attempts.v1', JSON.stringify([record])), record);
  await page.goto('/');
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await page.locator('.history-item').first().click();
  const timings = page.getByRole('table', { name: '实际 CFOP 分段' });
  await expect(timings.getByRole('row', { name: /^Cross / }).getByRole('cell')).toHaveText(['2', '0.35', '1.80', '1.80', '1.11']);
  await expect(timings.getByRole('row', { name: /^分段合计/ }).getByRole('cell')).toHaveText(['2', '0.00', '1.80', '1.80', '1.11']);
  const slider = page.getByRole('slider', { name: '我的操作跳转步数' });
  await page.getByRole('button', { name: '我的操作下一步' }).click();
  await expect(slider).toHaveValue('1');
  const canvas = page.getByRole('img', { name: '我的操作三维魔方' }).locator('canvas');
  await page.waitForTimeout(180); // Wait for the first face-turn animation before comparing orientation.
  const initial = await canvas.screenshot();
  await page.getByRole('button', { name: '我的操作播放' }).click();
  await expect.poll(async () => initial.equals(await canvas.screenshot())).toBe(false);
  await expect(slider).toHaveValue('1');
  const firstRotationFrame = await canvas.screenshot();
  await expect.poll(async () => firstRotationFrame.equals(await canvas.screenshot())).toBe(false);
  await expect(slider).toHaveValue('1');
  await expect(slider).toHaveValue('2');
});

test('全还原趋势按来源筛选，可看 Ao5、Ao12 和跳转复盘', async ({ page }) => {
  const scramble: Turn[] = ['R', 'U'];
  function record(i: number, source: Result['source'], elapsedMs: number | null): Result {
    return { id: source + i, date: (i + 1) * 1000, achieved: 'Full', source, observationMs: 500, elapsedMs,
      question: { mode: 'Full', number: i + 1, target: 'auto', observation: 15, scramble },
      qtm: 2, moves: [{ move: "U'", at: 0 }, { move: "R'", at: elapsedMs ?? 1000 }] };
  }
  const gan = Array.from({ length: 14 }, (_, i) => record(i, 'gan', i === 0 ? null : i === 13 ? 30000 : (20 - i) * 1000));
  const sim = [record(0, 'sim', 3000), record(1, 'sim', 4000)];
  await page.addInitScript(history => localStorage.setItem('cross-lab.attempts.v1', JSON.stringify(history)),
    [...gan, ...sim, { ...record(20, 'gan', 1000), achieved: 'Cross' }].reverse());
  await page.goto('/');
  await page.getByRole('button', { name: '趋势', exact: true }).click();
  const trends = page.getByRole('region', { name: '全还原趋势' });
  await expect(trends.getByRole('img', { name: /还原用时趋势/ })).toBeVisible();
  await expect(trends.locator('.trend-summary dd')).toHaveText(['30.00 秒', '8.00 秒', '10.00 秒', '13.50 秒']);
  await expect(trends.getByText('14 / 14 次练习')).toBeVisible();
  const selector = trends.getByRole('slider', { name: '选择趋势记录' });
  await selector.press('Home');
  await expect(trends.getByText('第 1 次 · —')).toBeVisible();
  await trends.getByLabel('统计指标').selectOption('OLL');
  await expect(trends.getByText('当前范围没有可用的OLL 用时数据。')).toBeVisible();
  await trends.getByRole('button', { name: '模拟', exact: true }).click();
  await trends.getByLabel('统计指标').selectOption('moves');
  await expect(trends.getByText('2 / 2 次练习')).toBeVisible();
  await expect(trends.locator('.trend-summary dd')).toHaveText(['2 步', '2 步', '—', '—']);
  await page.setViewportSize({ width: 390, height: 850 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await trends.getByRole('button', { name: '查看这次复盘' }).click();
  await expect(page.getByRole('heading', { name: '全还原复盘' })).toBeVisible();
});

test('末转补包计时保留分段时长下限和缺测说明', async ({ page }) => {
  const moves = parseTurns("R U R' U R U2 R' R U R' U' R' F R2 U' R' U' R U R' F'");
  const record: Result = { id: 'recovered-last', date: 0, source: 'gan', achieved: 'Full', qtm: 24,
    observationMs: 2500, elapsedMs: null,
    question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble: invert(moves) },
    moves: moves.map((move, i) => ({ move, at: i * 1000, cubeAt: i === moves.length - 1 ? null : 1000 + i * 100,
      recovered: i === moves.length - 1 })) };
  await page.addInitScript(record => localStorage.setItem('cross-lab.attempts.v1', JSON.stringify([record])), record);
  await page.goto('/');
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await expect(page.locator('.history-item')).toContainText('≥1.90 秒');
  await page.locator('.history-item').first().click();
  const table = page.getByRole('table', { name: '实际 CFOP 分段' });
  await expect(table.getByRole('row', { name: /^PLL / }).getByRole('cell')).toHaveText(['14', '0.10', '≥1.20', '≥1.30', '≤10.77']);
  await expect(table.getByRole('row', { name: /^分段合计/ })).toContainText('≥1.90');
  await expect(table.getByRole('row', { name: /^分段合计/ })).toContainText('≤11.05');
  await expect(page.getByText(/第 21 转由蓝牙补包恢复/)).toBeVisible();
});

test('实体全还原复盘可以从记录动作验证一转 Cross', async ({ page }) => {
  const record: Result = {
    id: 'module-load-fixture', date: 0, source: 'gan', achieved: 'Full', qtm: 1, observationMs: 500, elapsedMs: 0,
    question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble: [], facelets: toFacelets(apply(['R'])) },
    moves: [{ move: "R'", at: 0 }],
  };
  await page.addInitScript(record => {
    const key = 'cross-lab.attempts.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify([record]));
  }, record);
  // Cover Vite's optimized dev URL and the production entry chunk.
  const moduleUrl = /\/(?:cubing_search|search-[\w-]+)\.js(?:\?|$)/;
  await page.route(moduleUrl, route => route.abort());
  await page.goto('/');
  const openRecord = async () => {
    await page.getByRole('button', { name: '复盘', exact: true }).click();
    await page.locator('.history-item').first().click();
  };
  await openRecord();
  await expect(page.getByLabel('CFOP 阶段')).toHaveValue('Cross');
  await expect(page.getByText('六面转动 · HTM · 已验证最短')).toBeVisible();
  await expect(page.getByLabel('本段步数对比（HTM）').locator('dd')).toHaveText(['1', '1', '持平']);
});

test('自定义题、重试和六面按钮', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '题目与观察设置' }).click();
  await page.getByRole('textbox', { name: '自定义打乱' }).fill('R D F');
  await page.getByRole('button', { name: '载入', exact: true }).click();
  await expect(page.locator('.arena-foot code')).toHaveText('R D F');
  const run: Turn[] = ['U2', "R'", 'F'];
  for (const move of run) await page.getByRole('button', { name: '模拟 ' + move, exact: true }).click();
  await expect(page.getByTestId('qtm')).toHaveText('4');
  await page.getByRole('button', { name: '重试本题' }).click();
  await expect(page.getByTestId('qtm')).toHaveText('0');
  await expect(page.locator('.arena-foot code')).toHaveText('R D F');
  const canvas = page.getByRole('img', { name: '虚拟训练三维魔方' }).locator('canvas');
  const scrambled = await canvas.screenshot();
  await page.getByRole('button', { name: '重置状态' }).click();
  await expect(page.getByRole('status')).toHaveText('已重置');
  await expect(page.getByRole('button', { name: '模拟 R', exact: true })).toBeDisabled();
  expect(scrambled.equals(await canvas.screenshot())).toBe(false);
  await page.getByRole('button', { name: '重试本题' }).click();
  await expect(page.locator('.arena-foot code')).toHaveText('R D F');
  await expect.poll(async () => scrambled.equals(await canvas.screenshot())).toBe(true);
});

test('小屏桌面同屏显示魔方、复盘、最优步差和完成后的参考解法', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Cross', exact: true }).click();
  await page.getByRole('button', { name: '题目与观察设置' }).click();
  await page.getByRole('textbox', { name: '自定义打乱' }).fill('R');
  await page.getByRole('button', { name: '载入', exact: true }).click();

  const cube = page.getByRole('img', { name: '虚拟训练三维魔方' }).locator('canvas');
  const review = page.getByRole('region', { name: '本次复盘' });
  const reference = page.getByRole('region', { name: '本题参考解法' });
  await expect(reference.getByText('完成后显示解法')).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '模拟 U', exact: true }).click();
  await page.getByRole('button', { name: "模拟 R'", exact: true }).click();

  const comparison = review.getByLabel('步数对比（HTM）');
  await expect(comparison.locator('dd')).toHaveText(['2', '1', '+1 步'], { timeout: 20_000 });
  const route = reference.locator('.route-preview');
  await expect(route.getByRole('heading', { name: 'Cross 最短解', exact: true })).toBeVisible();
  await expect(reference.getByRole('heading', { name: /^XCross/ })).toHaveCount(0);
  await expect(route.locator('.move-sequence button').last()).toHaveText("R'");
  await route.getByRole('button', { name: 'Cross 最短解下一步' }).click();
  await expect(route.getByRole('slider')).toHaveValue('1');
  for (const item of [cube, review.locator('.step-delta'), route.locator('canvas'), route.locator('.move-sequence')]) {
    await expect(item).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(640);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const item of [cube, review.locator('.step-delta'), route.locator('.move-sequence')]) {
    await expect(item).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
