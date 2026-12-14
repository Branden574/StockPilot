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
  it('stays in the view for the account own https address and blank pages', () => {
    expect(zendeskLoadDecision(req('https://acme-demo.zendesk.com/agent/tickets/1'), 'acme-demo')).toBe('allow');
    expect(zendeskLoadDecision(req('https://ACME-DEMO.zendesk.com/auth/v2/login'), 'acme-demo')).toBe('allow');
    expect(zendeskLoadDecision(req('about:blank'), 'acme-demo')).toBe('allow');
  });
  it('lets embedded frames load', () => {
    expect(zendeskLoadDecision(req('https://static.example.test/frame', false), 'acme-demo')).toBe('allow');
  });
  it('sends any other https host to the system browser', () => {
    expect(zendeskLoadDecision(req('https://other.zendesk.com/agent'), 'acme-demo')).toBe('browser');
    expect(zendeskLoadDecision(req('https://login.example.test/sso'), 'acme-demo')).toBe('browser');
    expect(zendeskLoadDecision(req('https://acme-demo.zendesk.com.example.test/'), 'acme-demo')).toBe('browser');
    expect(zendeskLoadDecision(req('https://acme-demo.zendesk.com@example.test/'), 'acme-demo')).toBe('browser');
  });
  it('refuses plain http on the own host and any other scheme', () => {
    expect(zendeskLoadDecision(req('http://acme-demo.zendesk.com/agent'), 'acme-demo')).toBe('block');
    expect(zendeskLoadDecision(req('javascript:alert(1)'), 'acme-demo')).toBe('block');
    expect(zendeskLoadDecision(req('not a url'), 'acme-demo')).toBe('block');
  });
});

describe('the web view screen', () => {
  const src = readFileSync(path.join(__dirname, '../../app/zendesk/web.tsx'), 'utf8');
  it('reads the account from the server and never from the route parameter', () => {
    expect(src).not.toContain('useLocalSearchParams');
    expect(src).toContain("api<ConnectionResponse>('/api/v1/zendesk/connection')");
    expect(src).toContain('connectedSubdomain(');
  });
  it('limits navigation inside the view', () => {
    expect(src).toContain('onShouldStartLoadWithRequest');
    expect(src).toContain('zendeskLoadDecision(');
  });
});
