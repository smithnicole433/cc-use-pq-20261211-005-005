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

/**
 * Deterministic interlock fixture for the term-reduction relief flow.
 *
 * The three majors share the same early prerequisite chain, so cohorts are
 * kept at 8 each (combined 24 entrants keep every shared group at one
 * section). Before any notice the 综合实验室 (advanced) term-4 cell carries
 * 17h against 20h available: PILOT-01 (LAB-B, one section = 8 lab-hours) and
 * PILOT-02 (LAB-C moved to term 4, one section = 9 lab-hours). A cap-0 outage
 * on advanced/4 creates a 17h deficit trapping both majors. PILOT-03 already
 * occupies advanced term 5 with LAB-C (8 entrants = one section = 9h), so
 * moving both trapped courses into term 5 would burst the replacement cell
 * (9 + 8 + 9 = 26 > 20). The compliant landing is PILOT-01 -> 5
 * (9 + 8 = 17) and PILOT-02 -> 6 (+9).
 */
export function reliefFixture() {
  const first = manufacturing(8);
  const second = alternative(8);
  second.offerings = second.offerings.map(item =>
    item.course === 'LAB-C' ? { ...item, term: 4 } : item);
  const third = alternative(8);
  return [
    { id: 'PILOT-01', data: first, note: '疏解演练·智能制造首专业' },
    { id: 'PILOT-02', data: second, note: '疏解演练·柔性器件第二专业' },
    { id: 'PILOT-03', data: third, note: '疏解演练·替代学期在办专业' }
  ];
}

export const RELIEF_NOTICE = {
  type: 'lab', id: 'advanced', term: 4, cap: 0,
  reason: '洁净间改造，综合实验室第4学期完全停用'
};

export function seedRelief(store) {
  if (store.candidates({ limit: 1 }).plans.length) return;
  const requests = [
    ['RSC1', 'RS1-DEGREE', 'RS1-CAPACITY', 'RS1-PUBLISH'],
    ['RSC2', 'RS2-DEGREE', 'RS2-CAPACITY', 'RS2-PUBLISH'],
    ['RSC3', 'RS3-DEGREE', 'RS3-CAPACITY', 'RS3-PUBLISH']
  ];
  reliefFixture().forEach((item, index) => {
    const [createRequest, degreeRequest, capacityRequest, publishRequest] = requests[index];
    store.execute({ id: item.id, version: 0, request: createRequest, action: 'create', data: item.data });
    const { fingerprint, version } = store.review(item.id);
    for (const [key, request] of [['degree', degreeRequest], ['capacity', capacityRequest]]) {
      store.execute({ id: item.id, version, request, action: 'sign',
        data: { key, note: '样本审阅', fingerprint } });
    }
    store.execute({ id: item.id, version, request: publishRequest, action: 'publish', data: { note: item.note } });
  });
}
