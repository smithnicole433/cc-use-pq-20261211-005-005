import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { seed, seedRelief } from '../editions/demo.js';
import { build } from './build.js';
import { browserProcess, handset, sample } from './device.js';

const CLS_LIMIT = 0.05;

async function openTab(page, title) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
}

async function sign(page, section) {
  const label = section + '意见';
  await page.getByLabel(label).fill('已核对当前依据');
  await page.getByRole('button', { name: '签署' + section }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
}

function requested(profile, path) {
  return profile.resources.some(entry => entry.path === path);
}

async function assertNoHorizontalOverflow(page, stage) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.ok(overflow, stage + ' 出现横向溢出');
}

function assertCls(samples, stage) {
  for (const item of samples) {
    assert.ok(item.cls < CLS_LIMIT, stage + ' 阶段 ' + item.stage + ' 累计 CLS=' + item.cls);
  }
}

async function scenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seed(store, 47);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    const initial = await sample(page, 'directory-ready');
    assert.equal(initial.scripts.requests, 1);
    assert.equal(initial.data.requests, 1);
    assert.ok(requested(initial, '/api/plans'));
    assert.ok(initial.data.body < 1900);

    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    const overview = await sample(page, 'plan-open');
    assert.equal(overview.scripts.requests, 1);
    assert.equal(overview.data.requests, 2);
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();
    const curriculum = await sample(page, 'curriculum-open');
    assert.ok(requested(curriculum, '/api/plans/PILOT-01/curriculum'));
    assert.ok(!requested(curriculum, '/api/plans/PILOT-01/allocation'));
    if (mode === 'split') {
      assert.ok(curriculum.resources.some(item => /\/curriculum-.*\.js$/.test(item.path)));
      assert.ok(!curriculum.resources.some(item => /\/(allocation|review|history|notices)-.*\.js$/.test(item.path)));
    }

    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('35');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v3 · 35 人').waitFor();
    await openTab(page, '资源占用');
    await page.getByText('存在资源超额').waitFor();
    await page.getByLabel('核对学期').selectOption('4');
    await page.getByText(/综合实验室 .*剩余 -4h/).waitFor();
    const over = await sample(page, 'capacity-failed');

    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('25');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v4 · 25 人').waitFor();
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('批准核定培养容量');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 2', { exact: true }).waitFor();
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2' }).waitFor();
    await page.getByText('招生 20 → 25 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '版本 1', exact: true }).click();
    await page.getByRole('heading', { name: '版本 1 · 智能制造试点', exact: true }).waitFor();
    await page.getByText('招生 20 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '读取候选操作' }).click();
    await page.getByText(/候选 v5.*发布版 2/).waitFor();
    const final = await sample(page, 'edition-comparison');
    assert.ok(requested(final, '/api/plans/PILOT-01/compare'));
    assert.ok(requested(final, '/api/plans/PILOT-01/editions/1'));
    assert.ok(!requested(final, '/api/portfolio'));
    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('4');
    await page.getByText('· 已用 16h · 保留 10h · 余量 4h', { exact: false }).waitFor();
    const supply = await sample(page, 'supply-summary');
    assert.ok(!requested(supply, '/api/portfolio/pool'));
    await page.getByRole('button', { name: '综合实验室', exact: true }).click();
    await page.getByText(/智能制造实验 · 2 个班 · 16h · PILOT-01 25 人/).waitFor();
    const pool = await sample(page, 'supply-attribution');
    assert.ok(requested(pool, '/api/portfolio/pool'));
    await assertNoHorizontalOverflow(page, 'baseline-supply');
    assert.deepEqual(errors, []);
    return { profile: [initial, overview, curriculum, over, final, supply, pool], editions: store.history('PILOT-01'),
      difference: store.difference('PILOT-01', 1, 2), frozen: store.edition('PILOT-01', 1) };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

async function moveReliefCourse(page, planId, courseId, term) {
  const row = page.locator(`.move-row[data-plan="${planId}"][data-course="${courseId}"]`);
  await row.locator('select').selectOption(String(term));
  await row.getByRole('button', { name: '调整学期' }).click();
  await page.getByText(new RegExp(planId + ' · ' + courseId + ' 已调整到第 ' + term + ' 学期')).waitFor();
}

async function reliefScenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seedRelief(store);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const samples = [];
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    const initial = await sample(page, 'relief-directory');
    samples.push(initial);
    assert.equal(initial.scripts.requests, 1);
    if (mode === 'split') assert.ok(initial.scripts.body <= 9500, 'split 首屏 JS ' + initial.scripts.body + ' 字节超过 9500');
    assert.ok(initial.data.body < 1900, '/api/plans 列表 ' + initial.data.body + ' 字节超过 1900');
    await assertNoHorizontalOverflow(page, 'relief-directory');

    await page.getByRole('button', { name: '减容通告', exact: true }).click();
    await page.getByRole('heading', { name: '减容通告', exact: true }).waitFor();
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('资源池').selectOption('advanced');
    await page.getByLabel('通告学期').selectOption('4');
    await page.getByLabel(/压减后上限/).fill('0');
    await page.getByLabel('原因说明').fill('洁净间改造：综合实验室第4学期完全停用');
    await page.getByRole('button', { name: '登记通告', exact: true }).click();
    await page.getByText('通告已生效').waitFor();
    await page.locator('.relief-panel').getByText(/余量 -17h/).waitFor();
    const noticed = await sample(page, 'relief-notice');
    samples.push(noticed);
    await assertNoHorizontalOverflow(page, 'relief-notice');

    await moveReliefCourse(page, 'PILOT-01', 'LAB-B', 5);
    await moveReliefCourse(page, 'PILOT-02', 'LAB-C', 6);
    await page.getByText('试算通过').waitFor();
    const moved = await sample(page, 'relief-moved');
    samples.push(moved);
    await assertNoHorizontalOverflow(page, 'relief-moved');

    await page.getByRole('button', { name: /签发疏解新版/ }).click();
    await page.getByText(/疏解发布完成：PILOT-01 已发布版本 2、PILOT-02 已发布版本 2/).waitFor();
    await page.locator('[data-relief-done]').waitFor();
    await page.getByText('赤字已消解').waitFor();
    const committed = await sample(page, 'relief-committed');
    samples.push(committed);
    await assertNoHorizontalOverflow(page, 'relief-committed');

    await page.getByRole('button', { name: /^PILOT-01/ }).first().click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '比较版本', exact: true }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2', exact: true }).waitFor();
    await page.getByText('LAB-B · 4 → 5', { exact: true }).waitFor();
    const history = await sample(page, 'relief-history');
    samples.push(history);
    await assertNoHorizontalOverflow(page, 'relief-history');

    await page.getByRole('button', { name: '生效供给', exact: true }).click();
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('4');
    await page.getByText(/减容上限 0h · 已用 0h · 余量 0h/).waitFor();
    await page.getByLabel('学期').selectOption('5');
    await page.getByText(/已用 17h · 保留 10h · 余量 3h/).waitFor();
    const supply = await sample(page, 'relief-supply');
    samples.push(supply);
    await assertNoHorizontalOverflow(page, 'relief-supply');

    assert.deepEqual(errors, []);
    assertCls(samples, '疏解流程');

    const key = 'lab/advanced/4';
    const outcome = {
      noticeList: store.noticeList(),
      reliefAfter: store.reliefOverview(key),
      histories: {
        PILOT_01: store.history('PILOT-01'),
        PILOT_02: store.history('PILOT-02'),
        PILOT_03: store.history('PILOT-03')
      },
      differences: {
        PILOT_01: store.difference('PILOT-01', 1, 2),
        PILOT_02: store.difference('PILOT-02', 1, 2)
      },
      frozen: {
        PILOT_01_1: store.edition('PILOT-01', 1),
        PILOT_01_2: store.edition('PILOT-01', 2),
        PILOT_02_1: store.edition('PILOT-02', 1),
        PILOT_02_2: store.edition('PILOT-02', 2)
      },
      supply: {
        term4all: store.publishedTerm(4, 'all'),
        term4lab: store.publishedTerm(4, 'lab'),
        term5lab: store.publishedTerm(5, 'lab'),
        term6lab: store.publishedTerm(6, 'lab')
      }
    };
    return { samples, outcome };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

await build();
const browser = await browserProcess();
try {
  const split = await scenario(browser, 'split');
  const single = await scenario(browser, 'single');
  assert.ok(split.profile[0].scripts.body <= 9500);
  assert.ok(split.profile[0].scripts.body * 1.45 < single.profile[0].scripts.body);
  assert.deepEqual(split.editions, single.editions);
  assert.deepEqual(split.difference, single.difference);
  assert.deepEqual(split.frozen, single.frozen);
  assertCls(split.profile, '基线 split');
  assertCls(single.profile, '基线 single');

  const reliefSplit = await reliefScenario(browser, 'split');
  const reliefSingle = await reliefScenario(browser, 'single');
  assert.deepEqual(reliefSplit.outcome, reliefSingle.outcome);
  const reliefCls = Math.max(...reliefSplit.samples.map(item => item.cls),
    ...reliefSingle.samples.map(item => item.cls));
  assert.ok(reliefCls < CLS_LIMIT, '疏解流程累计 CLS=' + reliefCls);

  console.log(JSON.stringify({
    chromium: browser.version(),
    sameOutcomes: true,
    baseline: {
      splitEntryJs: split.profile[0].scripts.body,
      singleEntryJs: single.profile[0].scripts.body,
      plansBody: split.profile[0].data.body
    },
    relief: {
      maxCls: reliefCls,
      splitInitialJs: reliefSplit.samples[0].scripts.body,
      singleInitialJs: reliefSingle.samples[0].scripts.body,
      splitStages: reliefSplit.samples.map(item => ({ stage: item.stage, cls: item.cls, js: item.scripts.body })),
      singleStages: reliefSingle.samples.map(item => ({ stage: item.stage, cls: item.cls, js: item.scripts.body })),
      finalAdvanced: {
        term4: reliefSplit.outcome.supply.term4lab.budgets.find(b => b.id === 'advanced'),
        term5: reliefSplit.outcome.supply.term5lab.budgets.find(b => b.id === 'advanced'),
        term6: reliefSplit.outcome.supply.term6lab.budgets.find(b => b.id === 'advanced')
      }
    },
    editions: split.editions,
    profile: { split: split.profile, single: single.profile }
  }, null, 2));
} finally {
  await browser.close();
}
