import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  connectedSubdomain,
  zendeskAgentUri,
  zendeskLoadDecision,
} from './zendesk-view';

/**
 * The in-app support view opens only the workspace's own connected help-desk
 * account, as the server reports it, and a top-level load of any other host
 * goes to the system browser instead of inside the view.
 */
describe('connectedSubdomain', () => {
  it('takes the account of an active connection', () => {
    expect(
      connectedSubdomain({ connection: { status: 'active', subdomain: 'acme-demo' } }),
    ).toBe('acme-demo');
  });
  it('is null when there is no connection, it is not active, or the name is not a plain label', () => {
    expect(connectedSubdomain({ connection: null })).toBeNull();
    expect(connectedSubdomain({ connection: { status: 'error', subdomain: 'acme' } })).toBeNull();
    expect(connectedSubdomain({ connection: { status: 'active', subdomain: null } })).toBeNull();
    expect(connectedSubdomain({ connection: { status: 'active', subdomain: 'a.b' } })).toBeNull();
    expect(connectedSubdomain(undefined)).toBeNull();
  });
});

describe('zendeskAgentUri', () => {
  it('is the account own agent address', () => {
    expect(zendeskAgentUri('acme-demo')).toBe('https://acme-demo.zendesk.com/agent');
    expect(zendeskAgentUri(null)).toBeNull();
  });
});

describe('zendeskLoadDecision', () => {
  const req = (url: string, isTopFrame = true) => ({ url, isTopFrame });
  it('loads any https address, blank pages, and https frames', () => {
    expect(zendeskLoadDecision(req('https://acme-demo.zendesk.com/agent/tickets/1'))).toBe('allow');
    expect(zendeskLoadDecision(req('https://login.example.test/sso'))).toBe('allow');
    expect(zendeskLoadDecision(req('about:blank'))).toBe('allow');
    expect(zendeskLoadDecision(req('https://static.example.test/frame', false))).toBe('allow');
  });
  // Mail and phone links never reach this rule: the library's default origin
  // whitelist (http and https) hands them to the system.
  it('refuses plain http and anything else that reaches it', () => {
    expect(zendeskLoadDecision(req('http://acme-demo.zendesk.com/agent'))).toBe('block');
    expect(zendeskLoadDecision(req('javascript:alert(1)'))).toBe('block');
    expect(zendeskLoadDecision(req('file:///etc/hosts'))).toBe('block');
    expect(zendeskLoadDecision(req('mailto:someone@example.test'))).toBe('block');
    expect(zendeskLoadDecision(req('not a url'))).toBe('block');
  });
});

describe('the web view screen', () => {
  const src = readFileSync(path.join(__dirname, '../../app/zendesk/web.tsx'), 'utf8');
  it('reads the account from the server and never from the route parameter', () => {
    expect(src).not.toContain('useLocalSearchParams');
    expect(src).toContain("api<ConnectionResponse>('/api/v1/zendesk/connection')");
    expect(src).toContain('connectedSubdomain(');
  });
  it('leaves the library default origin whitelist alone, so other schemes go to the system', () => {
    expect(src).not.toContain('originWhitelist');
  });
  it('limits navigation inside the view to loads the rule allows, and opens nothing outside the app', () => {
    expect(src).toContain('onShouldStartLoadWithRequest');
    expect(src).toContain("zendeskLoadDecision(req) === 'allow'");
    const handler = src.slice(src.indexOf('onShouldStartLoadWithRequest'), src.indexOf('onLoadStart'));
    expect(handler).not.toContain('openURL');
  });
  it('a failed read shows the load error with Retry that repeats the read; not-set is for an answered read only', () => {
    expect(src).toContain("'failed'");
    expect(src).toMatch(/connectionState === 'failed'/);
    expect(src).toMatch(/setConnectionState\('failed'\)/);
    expect(src).toMatch(/function handleRetry\(\) \{[\s\S]*?setReadKey\(/);
    const failedAt = src.indexOf("connectionState === 'failed'");
    expect(failedAt).toBeLessThan(src.indexOf('!uri'));
  });
});
