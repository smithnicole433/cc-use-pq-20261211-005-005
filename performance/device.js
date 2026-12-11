import { access } from 'node:fs/promises';
import { chromium } from 'playwright-core';

export async function browserProcess() {
  const args = ['--no-sandbox', '--disable-dev-shm-usage'];
  const installed = [
    process.env.CHROME_BIN,
    chromium.executablePath(),
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  for (const executablePath of installed) {
    try {
      await access(executablePath);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    return chromium.launch({ executablePath, args });
  }
  throw new Error('请使用已预装 Chromium 的构建环境');
}

export async function handset(browser, origin) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block'
  });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await session.send('Network.emulateNetworkConditions', {
    offline: false, latency: 80, downloadThroughput: 185000, uploadThroughput: 90000
  });
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.shiftSamples = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.shiftSamples.push(entry.value);
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  return { page, context };
}

export async function sample(page, stage) {
  const result = await page.evaluate(() => ({
    resources: performance.getEntriesByType('resource').map(entry => ({
      path: new URL(entry.name).pathname,
      start: Math.round(entry.startTime),
      bytes: entry.decodedBodySize,
      wire: entry.transferSize,
      duration: Math.round(entry.duration)
    })),
    elapsed: Math.round(performance.now()),
    firstContent: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
    cls: window.shiftSamples.reduce((sum, value) => sum + value, 0)
  }));
  const script = result.resources.filter(item => item.path.endsWith('.js'));
  const api = result.resources.filter(item => item.path.startsWith('/api/'));
  const totals = values => ({
    requests: values.length, body: values.reduce((sum, item) => sum + item.bytes, 0),
    wire: values.reduce((sum, item) => sum + item.wire, 0)
  });
  return { stage, scripts: totals(script), data: totals(api), ...result };
}
