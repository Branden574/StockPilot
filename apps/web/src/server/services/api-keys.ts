import 'server-only';

import { API_SCOPES, generateApiKey } from '@/lib/auth/api-key';

import { audit } from './audit';
import { dispatchEvent } from './integration-events';
import {
  assertModuleEnabled,
  mfaGateError,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';

import { isAdminRole } from '@stockpilot/core';

export interface ApiKeyListRow {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /**
   * StockPilot (the platform) paused the key (migration 0486): since when
   * (null: not paused). The public API refuses it while this is set.
   */
  pausedAt: string | null;
  /** When the platform's pause is due to be released (null: until StockPilot releases it). */
  pausedUntil: string | null;
}

/**
 * The columns the organization's own key list reads, named one by one: never
 * key_hash, never platform_paused_by. Each is one a member may read
 * (migration 0487's column grant).
 */
export const API_KEY_LIST_COLUMNS =
  'id, name, key_prefix, scopes, created_at, last_used_at, revoked_at, platform_paused_at, platform_paused_until';

/**
 * Admin-facing management of public API keys (create / list / revoke). Gated on
 * the `api_access` premium module + admin role (matches the RLS floor and the
 * api_access module's manage surface). Creating or revoking a key gives the
 * authenticator answer first, as assertPermission does, and writes an audit
 * row; listing is a read. The raw key is returned ONLY at creation.
 */
export class ApiKeysService {
  constructor(private readonly ctx: ServiceContext) {}
  static async forCurrentUser() {
    return new ApiKeysService(await withContext());
  }

  private gate() {
    assertModuleEnabled(this.ctx, 'api_access');
    if (!isAdminRole(this.ctx.role)) {
      throw new ServiceError('forbidden', 'Only admins can manage API keys.');
    }
  }

  /**
   * A change to the organization's keys: when the organization's policy
   * requires an authenticator and this session has not satisfied it, the
   * answer assertPermission gives (mfaGateError), then the module and role
   * rule of gate().
   */
  private gateChange() {
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    this.gate();
  }

  async list(): Promise<ApiKeyListRow[]> {
    this.gate();
    // Never select key_hash — the hash is auth material, not for display.
    // The platform's pause is read as its start and end only, never
    // platform_paused_by (which platform admin): members may not read that
    // column (migration 0487), and the organization is not told who.
    const { data, error } = await this.ctx.supabase
      .from('api_keys')
      .select(API_KEY_LIST_COLUMNS)
      .eq('organization_id', this.ctx.organizationId)
      .order('created_at', { ascending: false });
    if (error) throw new ServiceError('internal_error', error.message);
    return (data ?? []).map((r) => {
      const row = r as Record<string, unknown>;
      return {
        id: row.id as string,
        name: row.name as string,
        keyPrefix: row.key_prefix as string,
        scopes: (row.scopes as string[] | null) ?? [],
        createdAt: row.created_at as string,
        lastUsedAt: (row.last_used_at as string | null) ?? null,
        revokedAt: (row.revoked_at as string | null) ?? null,
        pausedAt: (row.platform_paused_at as string | null) ?? null,
        pausedUntil: (row.platform_paused_until as string | null) ?? null,
      };
    });
  }

  async create(input: { name: string; scopes: string[] }): Promise<{ id: string; key: string }> {
    this.gateChange();
    const name = input.name.trim();
    if (!name) throw new ServiceError('validation_error', 'Give the key a name.');
    const scopes = input.scopes.filter((s) => (API_SCOPES as readonly string[]).includes(s));
    if (scopes.length === 0) {
      throw new ServiceError('validation_error', 'Choose at least one scope.');
    }
    const { key, prefix, hash } = generateApiKey();
    const { data, error } = await this.ctx.supabase
      .from('api_keys')
      .insert({
        organization_id: this.ctx.organizationId,
        name,
        key_hash: hash,
        key_prefix: prefix,
        scopes,
        created_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    const id = (data as { id: string }).id;
    // The audit row names the key by its id, its name and its scopes: never
    // the key, its prefix or its hash.
    await audit(
      { event: 'api_key.created', entityType: 'api_key', entityId: id, extra: { name, scopes } },
      this.ctx,
    );
    // Security feed: a fresh credential with API reach is exactly what a
    // #security channel watches for. Payload carries the PREFIX only — the
    // raw key never leaves this method's return value.
    void dispatchEvent(this.ctx.organizationId, 'security.api_key_created', {
      name,
      prefix,
      scopes: scopes.join(', '),
    });
    // Return the raw key exactly once — it's never recoverable after this.
    return { id, key };
  }

  async revoke(id: string): Promise<void> {
    this.gateChange();
    const { data, error } = await this.ctx.supabase
      .from('api_keys')
      .update({ revoked_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .is('revoked_at', null)
      .select('name')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) {
      // The update is filtered to this organization and to keys still live, and
      // a filtered update that matches no row is not an error. So the key is
      // read here, in this organization, and the answer says which it was:
      //   - no such key here: not found;
      //   - already revoked: done, as a second press should be, and nothing is
      //     announced a second time;
      //   - still live: the write changed nothing, and that is never "revoked".
      const { data: key, error: readError } = await this.ctx.supabase
        .from('api_keys')
        .select('id, revoked_at')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .maybeSingle();
      if (readError) throw new ServiceError('internal_error', readError.message);
      if (!key) throw new ServiceError('not_found', 'API key not found');
      if ((key as { revoked_at: string | null }).revoked_at === null) {
        throw new ServiceError(
          'conflict',
          'This API key was not revoked and is still active. Try again.',
        );
      }
      return;
    }
    const name = (data as { name: string | null }).name ?? undefined;
    await audit(
      { event: 'api_key.revoked', entityType: 'api_key', entityId: id, extra: { name } },
      this.ctx,
    );
    void dispatchEvent(this.ctx.organizationId, 'security.api_key_revoked', { name });
  }
}
