import assert from 'node:assert/strict';
import { Store } from '../editions/store.js';
import { manufacturing } from '../editions/demo.js';

export const clock = () => new Date('2026-12-11T00:00:00Z');

export function actor(store, prefix = 'TEST') {
  let requestCount = 0;
  function input(id, action, data, overrides = {}) {
    return {
      id,
      action,
      data,
      version: action === 'create' ? 0 : store.plan(id).version,
      request: prefix + '-' + ++requestCount,
      ...overrides
    };
  }
  function execute(...args) {
    return store.execute(input(...args));
  }
  function create(id, data = manufacturing()) {
    return execute(id, 'create', data);
  }
  function revise(id, data) {
    return execute(id, 'revise', data);
  }
  function sign(id, key, fingerprint = store.review(id).fingerprint, note = '已校核') {
    return execute(id, 'sign', { key, note, fingerprint });
  }
  function publish(id, note = '审批通过') {
    return execute(id, 'publish', { note });
  }
  function approve(id) {
    sign(id, 'degree');
    sign(id, 'capacity');
    return publish(id);
  }
  return { input, execute, create, revise, sign, publish, approve };
}

export function setup(context, path = ':memory:') {
  const store = new Store(path, clock);
  context.after(() => store.close());
  return { store, ...actor(store) };
}

export function rejects(action, code, details) {
  assert.throws(action, error => {
    assert.equal(error.code, code);
    for (const [name, value] of Object.entries(details ?? {})) {
      assert.deepEqual(error.details[name], value, name);
    }
    return true;
  });
}
