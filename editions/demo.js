const initial = [
  ['MATH-A', 1], ['PHY-A', 1], ['MATH-B', 2], ['MATE-A', 2],
  ['SIGNAL-A', 3], ['LAB-B', 4]
];

export function manufacturing(entrants = 20) {
  return { title: '智能制造试点', entrants, offerings: initial.map(([course, term]) => ({ course, term })) };
}

export function alternative(entrants = 14) {
  const plan = manufacturing(entrants);
  return { ...plan, title: '柔性器件方向', offerings: plan.offerings.map(item =>
    item.course === 'LAB-B' ? { ...item, course: 'LAB-C', term: 5 } : item) };
}

export function signAndPublish(store, id, prefix, note) {
  const { fingerprint, version } = store.review(id);
  for (const key of ['degree', 'capacity']) {
    store.execute({ id, version, request: prefix + key.toUpperCase(), action: 'sign',
      data: { key, note: '样本审阅', fingerprint } });
  }
  store.execute({ id, version, request: prefix + 'PUBLISH', action: 'publish', data: { note } });
}

export function seed(store, count = 31) {
  if (store.candidates({ limit: 1 }).plans.length) return;
  store.execute({ id: 'PILOT-01', version: 0, request: 'DEMO-FIRST', action: 'create', data: manufacturing() });
  signAndPublish(store, 'PILOT-01', 'DEMO-A-', '批准首版培养方案');
  for (let i = 1; i <= count; i++) {
    const suffix = String(i).padStart(2, '0');
    const id = 'TRACK-' + suffix;
    const plan = alternative(7 + (i % 24));
    store.execute({ id, version: 0, request: 'DEMO-' + suffix, action: 'create',
      data: { ...plan, title: plan.title + ' ' + suffix } });
  }
}
