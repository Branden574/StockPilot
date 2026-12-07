import { describe, expect, it } from 'vitest';

import {
  CONNECTION_FAILURE_COPY,
  REQUEST_TIMED_OUT_COPY,
  describeNoAnswer,
  describeRequestFailure,
} from './connection-copy';

const NATIVE =
  'fetch failed: UnexpectedException: The network connection was lost. (at ExpoModulesCore/Promise.swift:56)';

describe('describeRequestFailure', () => {
  it('no answer: the connection sentence, never the native text', () => {
    expect(describeRequestFailure(new Error(NATIVE))).toBe(CONNECTION_FAILURE_COPY);
    expect(describeRequestFailure('boom')).toBe(CONNECTION_FAILURE_COPY);
    expect(describeNoAnswer(undefined)).toBe(CONNECTION_FAILURE_COPY);
  });
  it("api()'s timeout sentence is kept", () => {
    expect(describeRequestFailure(new Error(REQUEST_TIMED_OUT_COPY))).toBe(REQUEST_TIMED_OUT_COPY);
  });
  it("a server answer keeps the server's sentence; an empty one uses the fallback", () => {
    expect(describeRequestFailure(Object.assign(new Error('Pick a site.'), { status: 400 }))).toBe('Pick a site.');
    expect(describeRequestFailure(Object.assign(new Error(' '), { status: 500 }), 'fallback')).toBe('fallback');
  });
});
