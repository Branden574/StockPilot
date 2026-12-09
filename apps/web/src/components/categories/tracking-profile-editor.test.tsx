import { describe, expect, it, vi } from 'vitest';

import { type SubcategoryTrackingProfile } from '@stockpilot/core';

import {
  EMPTY_TRACKING_PROFILE_DRAFT,
  isTrackingProfileComplete,
} from './tracking-profile-editor';

/**
 * `isTrackingProfileComplete` is the dialog's Save gate. It is derived from the
 * SHARED `trackingProfileSchema` + `trackingProfileConsistencyError` (review
 * fix) precisely so it cannot drift from what CategoriesService will accept —
 * the cases below are the ones the old hand-written field list let through.
 */
const COMPLETE: SubcategoryTrackingProfile = {
  key: 'warmup_gear',
  label: 'Warm-up gear',
  defaultMode: 'QUANTITY',
  allowedModes: ['QUANTITY', 'OPTIONAL_SERIALIZED'],
  supportedAttributes: ['brand', 'size'],
  requiredAttributes: ['size'],
  defaultCountingUnit: 'each',
  supportsNumbers: false,
  supportsSizes: true,
  supportsColors: false,
  individualTrackingAllowed: false,
};

describe('isTrackingProfileComplete', () => {
  it('accepts a complete, consistent draft', () => {
    expect(isTrackingProfileComplete(COMPLETE)).toBe(true);
  });

  it('rejects the empty draft the editor starts from', () => {
    expect(isTrackingProfileComplete(EMPTY_TRACKING_PROFILE_DRAFT)).toBe(false);
  });

  it('rejects a whitespace-only key or label', () => {
    expect(isTrackingProfileComplete({ ...COMPLETE, key: '   ' })).toBe(false);
    expect(isTrackingProfileComplete({ ...COMPLETE, label: '  ' })).toBe(false);
  });

  it('rejects a counting unit outside the shared vocabulary', () => {
    expect(
      isTrackingProfileComplete({
        ...COMPLETE,
        defaultCountingUnit: 'dozen' as SubcategoryTrackingProfile['defaultCountingUnit'],
      }),
    ).toBe(false);
  });

  it('rejects a non-boolean flag', () => {
    expect(
      isTrackingProfileComplete({
        ...COMPLETE,
        supportsSizes: undefined as unknown as boolean,
      }),
    ).toBe(false);
  });

  it('rejects a label past the length the server accepts', () => {
    expect(isTrackingProfileComplete({ ...COMPLETE, label: 'x'.repeat(121) })).toBe(false);
  });

  it('rejects the two cross-field inconsistencies', () => {
    expect(
      isTrackingProfileComplete({ ...COMPLETE, requiredAttributes: ['colorway'] }),
    ).toBe(false);
    expect(isTrackingProfileComplete({ ...COMPLETE, defaultMode: 'LOT_TRACKED' })).toBe(false);
  });

  // B27: the rules the check did not hold. Each draft below saved, and each
  // left an item form that could not work (a required number with Numbers off
  // was refused on every create).
  it('rejects every other inconsistent profile the server refuses', () => {
    const drafts: SubcategoryTrackingProfile[] = [
      {
        ...COMPLETE,
        supportedAttributes: ['brand', 'size', 'jersey_number'],
        requiredAttributes: ['size', 'jersey_number'],
        supportsNumbers: false,
      },
      { ...COMPLETE, allowedModes: ['QUANTITY', 'INDIVIDUALLY_TAGGED'] },
      {
        ...COMPLETE,
        supportedAttributes: ['brand', 'size', 'size_system'],
        requiredAttributes: ['size_system'],
      },
      { ...COMPLETE, supportsSizes: false },
      { ...COMPLETE, supportedAttributes: ['brand', 'size', 'color'], supportsColors: false },
      { ...COMPLETE, key: 'jerseys' },
    ];
    for (const d of drafts) expect(isTrackingProfileComplete(d)).toBe(false);
  });
});

/**
 * The editor's choices use the shared Checkbox (DESIGN-SPEC 6.21): each
 * chip is one control named by its words, a required attribute is disabled
 * until it is supported, and every toggle still edits the draft.
 */
describe('TrackingProfileEditor checkboxes', () => {
  it('toggles allowed modes, attributes and flags through the shared Checkbox', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { default: userEvent } = await import('@testing-library/user-event');
    const { TrackingProfileEditor } = await import('./tracking-profile-editor');
    const { TRACKING_MODE_LABELS } = await import('@stockpilot/core');
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<TrackingProfileEditor value={EMPTY_TRACKING_PROFILE_DRAFT} onChange={onChange} />);

    await user.click(screen.getByRole('checkbox', { name: TRACKING_MODE_LABELS.QUANTITY }));
    expect(onChange.mock.calls.at(-1)?.[0].allowedModes).toEqual(['QUANTITY']);

    await user.click(screen.getByRole('checkbox', { name: 'Can be individually tagged' }));
    expect(onChange.mock.calls.at(-1)?.[0].individualTrackingAllowed).toBe(true);

    // Required attributes wait for their supported twin.
    const boxes = screen.getAllByRole('checkbox');
    const disabled = boxes.filter((b) => (b as HTMLButtonElement).disabled);
    expect(disabled.length).toBeGreaterThan(0);
    for (const b of disabled) expect(b).toHaveAttribute('aria-checked', 'false');
  });
});

/**
 * B27: every refusal is said beside its control, in the editor's own words. The
 * editor had words for two rules, so Save stayed disabled with nothing on
 * screen saying why.
 */
describe('TrackingProfileEditor refusals', () => {
  it('says why a profile with Numbers off cannot support Number', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { TrackingProfileEditor } = await import('./tracking-profile-editor');
    render(
      <TrackingProfileEditor
        value={{
          ...COMPLETE,
          supportedAttributes: ['brand', 'size', 'jersey_number'],
          requiredAttributes: ['size', 'jersey_number'],
        }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/Numbers is off/)).toBeInTheDocument();
  });

  it('says a built-in key cannot hold a custom profile, under the Key box', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { TrackingProfileEditor } = await import('./tracking-profile-editor');
    render(<TrackingProfileEditor value={{ ...COMPLETE, key: 'shoes' }} onChange={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Key' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/built-in subcategory/)).toBeInTheDocument();
  });

  it('shows nothing extra for a consistent profile', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { TrackingProfileEditor } = await import('./tracking-profile-editor');
    render(<TrackingProfileEditor value={COMPLETE} onChange={vi.fn()} />);
    expect(screen.queryByText(/is off|built-in subcategory|must be/)).not.toBeInTheDocument();
  });

  it('stops requiring an attribute when it stops being supported', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { default: userEvent } = await import('@testing-library/user-event');
    const { TrackingProfileEditor } = await import('./tracking-profile-editor');
    const onChange = vi.fn();
    render(<TrackingProfileEditor value={COMPLETE} onChange={onChange} />);
    // The first "Size" chip is under Supported attributes.
    const [supportedSize] = screen.getAllByRole('checkbox', { name: 'Size' });
    await userEvent.setup().click(supportedSize!);
    const next = onChange.mock.calls.at(-1)?.[0] as SubcategoryTrackingProfile;
    expect(next.supportedAttributes).not.toContain('size');
    expect(next.requiredAttributes).not.toContain('size');
  });
});
