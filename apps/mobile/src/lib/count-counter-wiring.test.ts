import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * F5-3 WIRING PINS for app/cycle-count/new.tsx: the Counter picker, and the
 * introduction that scrolls with the list at the accessibility text sizes (the
 * 2026-12-08 release walk: at the largest size the list could not be reached on
 * a 375 pt phone because the introduction sat above the scroll view).
 */
const raw = readFileSync(path.resolve(__dirname, '../../app/cycle-count/new.tsx'), 'utf8');
const code = raw
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('New count: the Counter', () => {
  it('sends the chosen counter as assignedTo with the start', () => {
    expect(code).toContain('const asked = counterAssignedTo(counter, meId);');
    expect(code).toContain('assignedTo: asked,');
  });

  it('reads members through the reassign sheet source and offers Counter', () => {
    expect(code).toContain('loadOrgMembers<');
    expect(code).toContain('buildReassignCandidates(rows, profiles)');
    expect(code).toContain('{COUNTER_LABEL}');
  });

  it('has an Unassigned row that sends null, and says nothing about a notification for it', () => {
    expect(code).toContain('COUNTER_NONE,');
    // F14-6: the name goes with it, for what a filtered start says.
    expect(code).toContain('onChange(o.isMe ? null : o.userId, o.name)');
    expect(code).toMatch(/value !== null && value !== COUNTER_NONE \? \(/);
  });

  it('is offered only to someone who can start a count', () => {
    expect(code).toMatch(/\{managerOnly \? null : \(\s*<CounterPicker/);
  });

  it('says so when the chosen counter was not kept', () => {
    expect(code).toContain('counterStartNotice(asked, res.assignedTo)');
  });
});

describe('New count: the introduction at the accessibility text sizes (B116 walk)', () => {
  it('scrolls with the list instead of sitting above it', () => {
    expect(code).toContain('const introScrolls = shouldStackRow(fontScale);');
    expect(code).toMatch(/\{introScrolls \? null : intro\}/);
    expect(code).toMatch(/<ScrollView[^>]*>\s*\{introScrolls \? intro : null\}/);
  });
});
