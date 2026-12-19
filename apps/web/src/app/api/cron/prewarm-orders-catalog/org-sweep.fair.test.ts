import { describe, expect, it } from 'vitest';

import { KNOWN_HOT_ORG_IDS, planOrgSweep } from './org-sweep';

const orgs = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefix}-${String(i).padStart(4, '0')}`);

describe('planOrgSweep: no count cap, activity first, nobody starved (F11-10)', () => {
  it('plans every organization, however many: the time budget decides how many start', () => {
    const active = orgs('org', 500);
    const plan = planOrgSweep({
      knownHotOrgIds: KNOWN_HOT_ORG_IDS,
      activeOrgIds: active,
      recentOrgIds: null,
      lastWarmed: new Map(),
      now: 0,
    });
    expect(plan.orgIds).toHaveLength(502);
    expect(new Set(plan.orgIds).size).toBe(502);
    expect(plan.orgIds.slice(0, 2)).toEqual([...KNOWN_HOT_ORG_IDS]);
    expect(plan.rotating).toBe(500);
  });

  it('recently active organizations come first, three for each idle one, each group least recently warmed first', () => {
    const recent = orgs('recent', 9);
    const idle = orgs('idle', 3);
    const lastWarmed = new Map<string, number>([
      ['recent-0000', 90],
      ['recent-0001', 10],
      ['idle-0000', 50],
      ['idle-0001', 5],
    ]);
    const plan = planOrgSweep({
      knownHotOrgIds: [],
      activeOrgIds: [...idle, ...recent],
      recentOrgIds: new Set(recent),
      lastWarmed,
      now: 0,
    });
    expect(plan.recent).toBe(9);
    // never warmed first (id order), then oldest: recent-0001 (10), recent-0000 (90)
    const recentOrder = ['recent-0002', 'recent-0003', 'recent-0004', 'recent-0005', 'recent-0006', 'recent-0007', 'recent-0008', 'recent-0001', 'recent-0000'];
    const idleOrder = ['idle-0002', 'idle-0001', 'idle-0000'];
    expect(plan.restOrgIds).toEqual([
      ...recentOrder.slice(0, 3), idleOrder[0],
      ...recentOrder.slice(3, 6), idleOrder[1],
      ...recentOrder.slice(6, 9), idleOrder[2],
    ]);
  });

  it('when one group runs out the other continues; an unreadable activity record means everyone counts as recent', () => {
    const only = orgs('o', 5);
    const withNone = planOrgSweep({
      knownHotOrgIds: [],
      activeOrgIds: only,
      recentOrgIds: new Set(),
      lastWarmed: new Map(),
      now: 0,
    });
    expect(withNone.restOrgIds).toEqual(only);
    const unread = planOrgSweep({
      knownHotOrgIds: [],
      activeOrgIds: only,
      recentOrgIds: null,
      lastWarmed: new Map(),
      now: 0,
    });
    expect(unread.restOrgIds).toEqual(only);
    expect(unread.recent).toBeNull();
  });

  it('an idle organization is reached even when the active ones fill every run', () => {
    const recent = orgs('recent', 200);
    const idle = orgs('idle', 40);
    const lastWarmed = new Map<string, number>();
    const PER_RUN = 20;
    const warmedIdle = new Set<string>();
    for (let run = 0; run < 12; run += 1) {
      const plan = planOrgSweep({
        knownHotOrgIds: KNOWN_HOT_ORG_IDS,
        activeOrgIds: [...recent, ...idle],
        recentOrgIds: new Set(recent),
        lastWarmed,
        now: 0,
      });
      for (const id of plan.restOrgIds.slice(0, PER_RUN)) {
        lastWarmed.set(id, run);
        if (id.startsWith('idle')) warmedIdle.add(id);
      }
    }
    // 5 idle per run (one in four): 40 idle organizations in 8 runs.
    expect(warmedIdle.size).toBe(40);
  });
});
