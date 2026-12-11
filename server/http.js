import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PlanError, lookup } from '../curriculum/input.js';

const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css' };

function send(res, status, type, data, cache = 'no-store') {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'"
  });
  res.end(data);
}

function sendJSON(res, status, data) {
  send(res, status, 'application/json', JSON.stringify(data));
}

async function receive(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new PlanError('CONTENT_TYPE', '需要 application/json', 415);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= 16384) chunks.push(chunk);
  }
  if (bytes > 16384) throw new PlanError('PAYLOAD', '数据过大', 413);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PlanError('JSON', '请求不是有效 JSON', 400);
  }
}

function queryNumber(search, key) {
  if (!search.has(key)) return undefined;
  const value = search.get(key);
  if (!/^\d+$/.test(value)) throw new PlanError('NUMBER', key + ' 须为数字', 400);
  return Number(value);
}

function planView(store, id, view, entry, query) {
  if (!view) return store.overview(id);
  if (view === 'editions' && /^\d+$/.test(entry)) return store.edition(id, Number(entry));
  if (entry !== undefined) return lookup(undefined, '查询');
  switch (view) {
    case 'curriculum': return store.curriculum(id);
    case 'allocation': return store.allocation(id);
    case 'review': return store.review(id);
    case 'editions': return store.history(id);
    case 'activity': return store.activity(id, queryNumber(query, 'before'));
    case 'compare': return store.difference(id, queryNumber(query, 'before'), queryNumber(query, 'after'));
    default: return lookup(undefined, '查询');
  }
}

async function api(store, req, res, url) {
  if (url.pathname === '/api/actions' && req.method === 'POST') {
    const outcome = store.execute(await receive(req));
    return sendJSON(res, outcome.replayed ? 200 : 201, outcome);
  }
  if (url.pathname === '/api/notices') {
    if (req.method === 'GET') return sendJSON(res, 200, store.noticeList());
    if (req.method === 'POST') {
      const outcome = store.noticeCommand(await receive(req));
      return sendJSON(res, outcome.replayed ? 200 : 201, outcome);
    }
    throw new PlanError('METHOD', '请求方法不可用', 405);
  }
  if (url.pathname === '/api/relief') {
    if (req.method === 'GET') {
      return sendJSON(res, 200, store.reliefOverview(url.searchParams.get('noticeKey') ?? ''));
    }
    if (req.method === 'POST') {
      const outcome = store.reliefCommit(await receive(req));
      return sendJSON(res, outcome.replayed ? 200 : 201, outcome);
    }
    throw new PlanError('METHOD', '请求方法不可用', 405);
  }
  if (req.method !== 'GET') throw new PlanError('METHOD', '请求方法不可用', 405);
  if (url.pathname === '/api/portfolio') {
    return sendJSON(res, 200, store.publishedTerm(queryNumber(url.searchParams, 'term'),
      url.searchParams.get('type') ?? undefined));
  }
  if (url.pathname === '/api/portfolio/pool') {
    return sendJSON(res, 200, store.publishedPool(queryNumber(url.searchParams, 'term'),
      url.searchParams.get('type'), url.searchParams.get('id')));
  }
  if (url.pathname === '/api/catalog') {
    return sendJSON(res, 200, store.catalog.inDependencyOrder().map(course => ({
      id: course.id, title: course.title
    })));
  }
  if (url.pathname === '/api/plans') {
    return sendJSON(res, 200, store.candidates({
      after: url.searchParams.get('after') ?? '',
      limit: queryNumber(url.searchParams, 'limit')
    }));
  }
  const match = /^\/api\/plans\/([A-Z0-9-]+)(?:\/([a-z]+)(?:\/(\d+))?)?$/.exec(url.pathname);
  if (!match) return lookup(undefined, '查询');
  return sendJSON(res, 200, planView(store, match[1], match[2], match[3], url.searchParams));
}

async function asset(res, base, url) {
  const match = /^\/(split|single)(?:\/([\w.-]+)?)?$/.exec(url.pathname);
  const name = match?.[2] ?? 'index.html';
  const mode = match?.[1] ?? 'split';
  if ((!match && url.pathname !== '/') || !Object.hasOwn(mime, name.split('.').at(-1))) {
    return lookup(undefined, '页面');
  }
  try {
    const body = await readFile(resolve(base, mode, name));
    const cache = /-[a-zA-Z0-9_]{8}\.js$/.test(name) ? 'public, max-age=31536000, immutable' : 'no-cache';
    return send(res, 200, mime[name.split('.').at(-1)], body, cache);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return lookup(undefined, '资源');
  }
}

export function application(store, dist) {
  return createServer({ requestTimeout: 10000 }, async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) return await api(store, req, res, url);
      if (req.method !== 'GET') throw new PlanError('METHOD', '请求方法不可用', 405);
      return await asset(res, dist, url);
    } catch (error) {
      if (error instanceof PlanError) {
        sendJSON(res, error.status, { code: error.code, message: error.message, details: error.details });
      } else {
        console.error(error);
        sendJSON(res, 500, { code: 'INTERNAL', message: '操作未确认，请刷新后核对' });
      }
    }
  });
}
