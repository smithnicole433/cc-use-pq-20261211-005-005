import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Store } from '../editions/store.js';
import { seed } from '../editions/demo.js';
import { application } from './http.js';

const path = resolve(process.env.PLAN_DB || 'var/curriculum.sqlite');
await mkdir(dirname(path), { recursive: true });
const store = new Store(path);
if (process.env.PLAN_DEMO === '1') seed(store);
const server = application(store, resolve('dist'));
server.listen(Number(process.env.PORT || '3000'), '127.0.0.1', () => {
  console.log('培养方案论证台 http://127.0.0.1:' + server.address().port);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => store.close()));
}
