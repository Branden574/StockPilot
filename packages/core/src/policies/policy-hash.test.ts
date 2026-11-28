import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  POLICY_TEXT_HASH_RE,
  policyHashInput,
  policyTextHash,
  sha256Hex,
  utf8Bytes,
} from './policy-hash';

const nodeSha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('SHA-256', () => {
  it('gives the published test vectors (FIPS 180-4 examples)', () => {
    expect(sha256Hex(utf8Bytes(''))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex(utf8Bytes('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex(utf8Bytes('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    expect(sha256Hex(utf8Bytes('a'.repeat(1000000)))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    );
  });

  it('agrees with Node for every length around the block edges', () => {
    for (let n = 0; n <= 200; n += 1) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 0xff);
      expect(sha256Hex(b), String(n)).toBe(nodeSha(b));
    }
  });
});

describe('UTF-8', () => {
  it('writes every plane as TextEncoder does, a lone surrogate as U+FFFD', () => {
    const enc = new TextEncoder();
    for (const s of [
      '',
      'a',
      'é',
      'e\u0301',
      '€',
      '中文',
      '\u{1F600}',
      '\u{10FFFF}',
      'a\ud800b',
      '\udc00',
      'x\ud83d',
    ]) {
      expect(Array.from(utf8Bytes(s)), JSON.stringify(s)).toEqual(Array.from(enc.encode(s)));
    }
  });

  it('writes what TextEncoder writes for 20,000 seeded strings of every kind of UTF-16 unit, in an array of its own of exact length', () => {
    const enc = new TextEncoder();
    let seed = 20261128;
    // A linear congruential generator; its high bits (its low bits repeat every few calls).
    const next = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return Math.floor((seed / 0x100000000) * n);
    };
    // Each edge of a UTF-8 length, of the surrogates and of Unicode.
    const edges = [
      '\u0000',
      '\u007f',
      '\u0080',
      '߿',
      'ࠀ',
      '퟿',
      '\ud800',
      '\udbff',
      '\udc00',
      '\udfff',
      '',
      '￿',
      '\u{10000}',
      '\u{10ffff}',
    ];
    const unit = () => {
      switch (next(8)) {
        case 6:
          return edges[next(edges.length)]!;
        case 0:
          return String.fromCharCode(next(0x80));
        case 1:
          return String.fromCharCode(0x80 + next(0x780));
        case 2:
          return String.fromCharCode(0x800 + next(0xd000)); // up to U+D7FF
        case 3:
          return String.fromCharCode(0xe000 + next(0x2000));
        case 4:
          return String.fromCodePoint(0x10000 + next(0x100000));
        case 5:
          return String.fromCharCode(0xd800 + next(0x800)); // a surrogate on its own, high or low
        default:
          return 'é\n';
      }
    };
    const differ: string[] = [];
    for (let i = 0; i < 20_000; i += 1) {
      let s = '';
      for (let j = next(24); j > 0; j -= 1) s += unit();
      const bytes = utf8Bytes(s);
      const want = enc.encode(s);
      const same =
        bytes.length === want.length &&
        bytes.every((b, k) => b === want[k]) &&
        bytes.byteOffset === 0 &&
        bytes.buffer.byteLength === bytes.length;
      if (!same) differ.push(JSON.stringify(s));
    }
    expect(differ).toEqual([]);
  });
});

describe('the hash of a version', () => {
  it('is SHA-256 of the title, two line feeds and the body, as 64 lower-case hex digits', () => {
    expect(policyHashInput('T', 'B')).toBe('T\n\nB');
    const title = 'Smoke policy';
    const body = '# Heading\nA line.\n\n- one\n- two';
    // The same value the database gave for this made-up version (0482, the dev loop's smoke run).
    expect(policyTextHash(title, body)).toBe(
      '12a02b3a7236cb1ea4d72b177819ae0b14d29ef9ed9ca567134a31a320e8ebe3',
    );
    expect(policyTextHash(title, body)).toBe(
      nodeSha(new TextEncoder().encode(`${title}\n\n${body}`)),
    );
    expect(policyTextHash(title, body)).toMatch(POLICY_TEXT_HASH_RE);
  });

  it('changes with any character of the title or the body', () => {
    const base = policyTextHash('Data handling', 'Keep only what the work needs.');
    expect(policyTextHash('Data handling.', 'Keep only what the work needs.')).not.toBe(base);
    expect(policyTextHash('Data handling', 'Keep only what the work needs')).not.toBe(base);
    expect(policyTextHash('Data handling\n\nKeep', 'only what the work needs.')).not.toBe(base);
  });

  it('agrees with Node for non-ASCII words', () => {
    const title = 'Política de datos — “borrador”';
    const body = '# Sección\nNiño, café, 中文, \u{1F600}.\n\n- uno';
    expect(policyTextHash(title, body)).toBe(
      nodeSha(new TextEncoder().encode(`${title}\n\n${body}`)),
    );
  });
});
