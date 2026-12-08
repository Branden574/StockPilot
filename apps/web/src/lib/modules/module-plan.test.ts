import { describe, expect, it } from 'vitest';

import { modulePlanRefusalMessage, planCoversModule } from './module-plan';

describe('planCoversModule', () => {
  it.each([
    ['the plan itself', { plan: 'business' }],
    ['a higher plan', { plan: 'enterprise' }],
    ['a tier set for the organization', { plan: 'free', access_tier: 'business' }],
    ['a running trial', { plan: 'free', trial_ends_at: '2999-01-01T00:00:00Z' }],
    ['every module included, whatever the plan', { plan: 'free', all_modules_comp: true }],
  ] as const)('covers a Business module with %s', (_label, org) => {
    expect(planCoversModule(org, 'business')).toBe(true);
  });

  it.each([
    ['free', { plan: 'free' }],
    ['pro', { plan: 'pro' }],
    ['a row that could not be read', null],
    ['no row', undefined],
    ['a trial that has ended', { plan: 'free', trial_tier: 'business', trial_ends_at: '2020-01-01T00:00:00Z' }],
    ['a lower tier set over a subscription', { plan: 'business', stripe_subscription_id: 'sub_made_up', access_tier: 'pro' }],
    ['every module included set to false', { plan: 'pro', all_modules_comp: false }],
  ] as const)('does not cover a Business module with %s', (_label, org) => {
    expect(planCoversModule(org, 'business')).toBe(false);
  });
});

describe('modulePlanRefusalMessage', () => {
  it('is the sentence the Modules switch gives', () => {
    expect(modulePlanRefusalMessage('Lot and serial tracking', 'business')).toBe(
      'Lot and serial tracking requires the business plan or higher. Upgrade to enable it.',
    );
  });
});
