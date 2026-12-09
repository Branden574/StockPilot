import { describe, expect, it } from 'vitest';

import { DEFAULT_SUBCATEGORY_PROFILES, SPORTS_SUBCATEGORIES } from '../sports/tracking-modes';
import {
  createProductGroupSchema,
  jerseyNumberSchema,
  linkFamilyMemberSchema,
  serverVariantAttributesSchema,
  sizeSystemSchema,
  trackingProfileConsistencyError,
  trackingProfileConsistencyProblems,
  trainingSizeLabelSchema,
  variantAttributesSchema,
  type TrackingProfileInput,
} from './sports';

describe('trainingSizeLabelSchema', () => {
  it.each(['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'XXXXL', 'XXXXXL', 'NONE'])(
    'keeps accepting the alpha label %s that shipped with 0284',
    (l) => expect(trainingSizeLabelSchema.parse(l)).toBe(l),
  );

  it.each(['1', '4.5', '9', '9.5', '10', '10.5', '18'])(
    'accepts the numeric shoe label %s',
    (l) => expect(trainingSizeLabelSchema.parse(l)).toBe(l),
  );

  it('canonicalises before validating, so the wire may be sloppy', () => {
    expect(trainingSizeLabelSchema.parse(' xl ')).toBe('XL');
    expect(trainingSizeLabelSchema.parse('none')).toBe('NONE');
    expect(trainingSizeLabelSchema.parse('9.0')).toBe('9');
    expect(trainingSizeLabelSchema.parse('09')).toBe('9');
  });

  it.each(['9.55', '9.', 'abc', '', '0', '21', 'XXXXXXL'])(
    'refuses the garbage label %j',
    (l) => expect(trainingSizeLabelSchema.safeParse(l).success).toBe(false),
  );

  it('refuses a non-string', () => {
    expect(trainingSizeLabelSchema.safeParse(9.5).success).toBe(false);
    expect(trainingSizeLabelSchema.safeParse(null).success).toBe(false);
    expect(trainingSizeLabelSchema.safeParse(undefined).success).toBe(false);
  });
});

describe('jerseyNumberSchema', () => {
  it('parses a valid number and preserves leading zeroes', () => {
    expect(jerseyNumberSchema.parse('07')).toBe('07');
    expect(jerseyNumberSchema.parse('00')).toBe('00');
    expect(jerseyNumberSchema.parse('7')).not.toBe(jerseyNumberSchema.parse('07'));
  });

  it('strips a leading hash and surrounding whitespace before validating', () => {
    expect(jerseyNumberSchema.parse(' #12 ')).toBe('12');
  });

  it('rejects a value with non-digit characters after the hash strip', () => {
    expect(jerseyNumberSchema.safeParse('12A').success).toBe(false);
    expect(jerseyNumberSchema.safeParse('#12A').success).toBe(false);
  });

  it('accepts a leading hash — it is stripped, not a validation failure', () => {
    expect(jerseyNumberSchema.safeParse('#12').success).toBe(true);
    expect(jerseyNumberSchema.parse('#12')).toBe('12');
  });

  it('rejects a value over 4 digits', () => {
    expect(jerseyNumberSchema.safeParse('12345').success).toBe(false);
  });

  it('treats blank input as absent rather than invalid', () => {
    expect(jerseyNumberSchema.parse('')).toBeUndefined();
    expect(jerseyNumberSchema.parse(undefined)).toBeUndefined();
    expect(jerseyNumberSchema.parse(null)).toBeNull();
  });
});

describe('sizeSystemSchema', () => {
  it('accepts each known size system', () => {
    for (const s of ['US_MENS', 'US_WOMENS', 'US_YOUTH', 'UK', 'EU', 'CM', 'ALPHA', 'CUSTOM']) {
      expect(sizeSystemSchema.parse(s)).toBe(s);
    }
  });

  it('treats a blank string as absent', () => {
    expect(sizeSystemSchema.parse('')).toBeUndefined();
  });

  it('rejects an unknown size system rather than accepting free text', () => {
    expect(sizeSystemSchema.safeParse('METRIC').success).toBe(false);
  });
});

describe('variantAttributesSchema', () => {
  it('parses an empty object — every field is optional', () => {
    const parsed = variantAttributesSchema.parse({});
    expect(parsed.groupId).toBeUndefined();
    expect(parsed.jerseyNumber).toBeUndefined();
    expect(parsed.variantSize).toBeUndefined();
  });

  it('round-trips the shoe-shaped variant fields', () => {
    const parsed = variantAttributesSchema.parse({
      variantSize: '10.5',
      variantSizeOriginal: '10.5',
      variantSizeSystem: 'US_MENS',
      variantWidth: 'wide',
    });
    expect(parsed.variantSize).toBe('10.5');
    expect(parsed.variantSizeSystem).toBe('US_MENS');
    expect(parsed.variantWidth).toBe('wide');
  });

  it('round-trips the jersey-shaped variant fields, keeping a leading zero', () => {
    const parsed = variantAttributesSchema.parse({
      jerseyNumber: '00',
      playerName: 'J. Smith',
      variantSize: 'M',
    });
    expect(parsed.jerseyNumber).toBe('00');
    expect(parsed.playerName).toBe('J. Smith');
  });

  it('rejects an invalid jersey number rather than silently dropping it', () => {
    expect(() => variantAttributesSchema.parse({ jerseyNumber: 'ABC' })).toThrow();
  });

  it('STRIPS a client-supplied variantKey — the key is server-computed only', () => {
    // A client that posts its own variant_key could steer two distinct
    // variants onto one identity (or split one across two). The value is
    // derived from the attributes by buildVariantKey on the server, so it is
    // dropped here rather than merely ignored downstream.
    const parsed = variantAttributesSchema.parse({
      variantSize: '10',
      variantKey: 'size=9|system=us_mens',
    });
    expect('variantKey' in parsed).toBe(false);
    expect((parsed as Record<string, unknown>).variantKey).toBeUndefined();
    expect(parsed.variantSize).toBe('10');
  });

  it('does not FAIL on a client-supplied variantKey — it is dropped, not rejected', () => {
    // Older clients (and the mobile app between OTA releases) still send it.
    expect(variantAttributesSchema.safeParse({ variantKey: 'anything' }).success).toBe(true);
  });
});

describe('serverVariantAttributesSchema', () => {
  it('is the ONLY shape that carries variantKey', () => {
    const parsed = serverVariantAttributesSchema.parse({
      variantSize: '10',
      variantKey: 'size=10|system=us_mens',
    });
    expect(parsed.variantKey).toBe('size=10|system=us_mens');
  });

  it('accepts a null variantKey (a variant-less item)', () => {
    expect(serverVariantAttributesSchema.parse({ variantKey: null }).variantKey).toBeNull();
  });

  it('still carries every client-side variant attribute', () => {
    const parsed = serverVariantAttributesSchema.parse({ jerseyNumber: '07', playerName: 'J. S.' });
    expect(parsed.jerseyNumber).toBe('07');
    expect(parsed.playerName).toBe('J. S.');
  });
});

describe('createProductGroupSchema', () => {
  it('requires a name', () => {
    expect(createProductGroupSchema.safeParse({}).success).toBe(false);
  });

  it('defaults the counting unit to each', () => {
    const parsed = createProductGroupSchema.parse({ name: 'Home Jersey' });
    expect(parsed.defaultCountingUnit).toBe('each');
  });

  it('accepts a full shoe-shaped group', () => {
    const parsed = createProductGroupSchema.parse({
      name: 'Nike Pegasus 41',
      brand: 'Nike',
      model: 'Pegasus 41',
      styleNumber: 'FD2722',
      colorway: 'Black/White',
      defaultCountingUnit: 'pair',
    });
    expect(parsed.brand).toBe('Nike');
    expect(parsed.defaultCountingUnit).toBe('pair');
  });

  it('rejects a homeAway value outside the enum', () => {
    expect(
      createProductGroupSchema.safeParse({ name: 'Falcons Jersey', homeAway: 'neutral' }).success,
    ).toBe(false);
  });
});

/**
 * `inventory_items_variant_size_check` (migration 0298) caps variant_size at 24
 * characters. `variantAttributesSchema` matches it; `linkFamilyMemberSchema` was
 * left at 32, so a 25-32 character size passed validation, reached the service,
 * and blew up mid-batch on the DB CHECK — after earlier members of the same link
 * had already been written (linkFamily updates row by row). A 400 at the
 * boundary is a message a reviewer can act on; a 500 halfway through a 200-item
 * link is a half-linked family.
 */
describe('linkFamilyMemberSchema — variantSize matches the DB CHECK', () => {
  const member = (variantSize: string) => ({
    itemId: '11111111-1111-1111-1111-111111111111',
    variantSize,
  });

  it('accepts a size at the 24-character DB limit', () => {
    expect(linkFamilyMemberSchema.safeParse(member('X'.repeat(24))).success).toBe(true);
  });

  it('REFUSES a size the DB CHECK would reject mid-batch', () => {
    for (const len of [25, 32]) {
      expect(linkFamilyMemberSchema.safeParse(member('X'.repeat(len))).success).toBe(false);
    }
  });

  it('agrees with variantAttributesSchema, the bound every other path uses', () => {
    const long = 'X'.repeat(25);
    expect(variantAttributesSchema.safeParse({ variantSize: long }).success).toBe(
      linkFamilyMemberSchema.safeParse(member(long)).success,
    );
  });
});

/**
 * The cross-field rules a CUSTOM profile must satisfy (B27). The check used to
 * hold two rules (required within supported; default mode allowed), so a
 * profile could require a jersey number while numbers were off: the form showed
 * the box and the server refused every number typed into it.
 */
describe('trackingProfileConsistencyProblems', () => {
  const VALID: TrackingProfileInput = {
    key: 'warmup_gear',
    label: 'Warm-up gear',
    defaultMode: 'QUANTITY',
    allowedModes: ['QUANTITY', 'OPTIONAL_SERIALIZED'],
    supportedAttributes: ['brand', 'size', 'size_system', 'color'],
    requiredAttributes: ['size'],
    defaultCountingUnit: 'each',
    supportsNumbers: false,
    supportsSizes: true,
    supportsColors: true,
    individualTrackingAllowed: false,
  };
  const fields = (p: TrackingProfileInput) =>
    trackingProfileConsistencyProblems(p).map((x) => x.field);

  it('passes a consistent profile', () => {
    expect(trackingProfileConsistencyProblems(VALID)).toEqual([]);
    expect(trackingProfileConsistencyError(VALID)).toBeNull();
  });

  it('passes every built-in profile, so the rules describe what the product already ships', () => {
    for (const key of SPORTS_SUBCATEGORIES) {
      // A built-in key is refused for a CUSTOM profile (below); the built-in
      // profiles are judged on their rules alone.
      const builtIn = { ...DEFAULT_SUBCATEGORY_PROFILES[key], key: `custom_${key}` };
      expect(trackingProfileConsistencyProblems(builtIn)).toEqual([]);
    }
  });

  it('keeps the two original rules', () => {
    expect(fields({ ...VALID, requiredAttributes: ['size', 'team'] })).toEqual(['attributes']);
    expect(fields({ ...VALID, defaultMode: 'LOT_TRACKED' })).toEqual(['defaultMode']);
  });

  it('refuses a jersey number offered or required while numbers are off', () => {
    const offered = {
      ...VALID,
      supportedAttributes: [...VALID.supportedAttributes, 'jersey_number' as const],
    };
    expect(fields(offered)).toEqual(['flags']);
    expect(fields({ ...offered, requiredAttributes: ['size', 'jersey_number'] })).toEqual([
      'flags',
    ]);
    expect(fields({ ...offered, supportsNumbers: true })).toEqual([]);
    // The one-sentence API the server refuses with: it returned null here.
    expect(
      trackingProfileConsistencyError({
        ...offered,
        requiredAttributes: ['size', 'jersey_number'],
      }),
    ).toMatch(/Numbers is off/);
  });

  it('refuses size attributes while sizes are off', () => {
    for (const attr of ['size', 'size_system', 'width', 'fit'] as const) {
      const p: TrackingProfileInput = {
        ...VALID,
        supportsSizes: false,
        supportedAttributes: ['brand', attr],
        requiredAttributes: [],
      };
      expect(fields(p)).toEqual(['flags']);
    }
  });

  it('refuses colour attributes while colours are off', () => {
    for (const attr of ['color', 'colorway'] as const) {
      const p: TrackingProfileInput = {
        ...VALID,
        supportsColors: false,
        supportedAttributes: ['size', attr],
      };
      expect(fields(p)).toEqual(['flags']);
    }
  });

  it('refuses Individually tagged as a mode while individual tagging is off', () => {
    expect(fields({ ...VALID, allowedModes: ['QUANTITY', 'INDIVIDUALLY_TAGGED'] })).toEqual([
      'allowedModes',
    ]);
    expect(
      fields({
        ...VALID,
        allowedModes: ['QUANTITY', 'INDIVIDUALLY_TAGGED'],
        individualTrackingAllowed: true,
      }),
    ).toEqual([]);
  });

  it('refuses a required size system without a required size', () => {
    expect(fields({ ...VALID, requiredAttributes: ['size_system'] })).toEqual(['attributes']);
    expect(fields({ ...VALID, requiredAttributes: ['size', 'size_system'] })).toEqual([]);
  });

  it('refuses a built-in key, whose own profile would silently win', () => {
    for (const key of ['shoes', ' Jerseys ']) {
      expect(fields({ ...VALID, key })).toEqual(['key']);
    }
  });

  it('names the attribute in words a person reads, never its internal key', () => {
    const [problem] = trackingProfileConsistencyProblems({
      ...VALID,
      requiredAttributes: ['size', 'style_number'],
    });
    expect(problem?.message).toContain('Style number');
    expect(problem?.message).not.toContain('style_number');
  });

  it('reports every problem at once, and the first one through the old single-message API', () => {
    const p: TrackingProfileInput = {
      ...VALID,
      key: 'shoes',
      defaultMode: 'LOT_TRACKED',
      supportsNumbers: false,
      supportedAttributes: [...VALID.supportedAttributes, 'jersey_number'],
    };
    const problems = trackingProfileConsistencyProblems(p);
    expect(problems.map((x) => x.field)).toEqual(['key', 'defaultMode', 'flags']);
    expect(trackingProfileConsistencyError(p)).toBe(problems[0]?.message);
  });
});
