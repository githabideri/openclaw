import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk";
import type { CoreConfig, MatrixAccountConfig, MatrixConfig } from "../types.js";
import { resolveMatrixConfig } from "./client.js";
import { credentialsMatchConfig, loadMatrixCredentials } from "./credentials.js";

export type ResolvedMatrixAccount = {
  accountId: string;
  enabled: boolean;
  name?: string;
  configured: boolean;
  homeserver?: string;
  userId?: string;
  config: MatrixConfig;
};

/**
 * List account IDs from the explicit accounts config + any referenced in bindings.
 * If no accounts are configured, returns ["default"].
 */
export function listMatrixAccountIds(cfg: CoreConfig): string[] {
  const ids = new Set<string>();

  // 1. Explicit accounts in channels.matrix.accounts
  const accounts = cfg.channels?.matrix?.accounts;
  if (accounts && typeof accounts === "object") {
    for (const key of Object.keys(accounts)) {
      if (!key) continue;
      ids.add(normalizeAccountId(key));
    }
  }

  // 2. Account IDs referenced in matrix bindings
  const bindings = Array.isArray(cfg.bindings) ? cfg.bindings : [];
  for (const binding of bindings) {
    if (!binding || typeof binding !== "object") continue;
    const match = binding.match;
    if (!match || typeof match !== "object") continue;
    const channel = (match.channel ?? "").trim().toLowerCase();
    if (channel !== "matrix") continue;
    const accountId = typeof match.accountId === "string" ? match.accountId.trim() : "";
    if (!accountId || accountId === "*") continue;
    ids.add(normalizeAccountId(accountId));
  }

  // Always include default
  ids.add(DEFAULT_ACCOUNT_ID);

  return Array.from(ids).sort((a, b) => a.localeCompare(b));
}

export function resolveDefaultMatrixAccountId(cfg: CoreConfig): string {
  const ids = listMatrixAccountIds(cfg);
  if (ids.includes(DEFAULT_ACCOUNT_ID)) return DEFAULT_ACCOUNT_ID;
  return ids[0] ?? DEFAULT_ACCOUNT_ID;
}

/**
 * Resolve per-account config from channels.matrix.accounts[accountId].
 */
function resolveAccountOverride(
  cfg: CoreConfig,
  accountId: string,
): MatrixAccountConfig | undefined {
  const accounts = cfg.channels?.matrix?.accounts;
  if (!accounts || typeof accounts !== "object") return undefined;
  const direct = accounts[accountId];
  if (direct) return direct;
  const normalized = normalizeAccountId(accountId);
  const matchKey = Object.keys(accounts).find((key) => normalizeAccountId(key) === normalized);
  return matchKey ? accounts[matchKey] : undefined;
}

/**
 * Merge base matrix config with per-account overrides.
 * Per-account fields take precedence over base.
 */
export function mergeMatrixAccountConfig(cfg: CoreConfig, accountId: string): MatrixConfig {
  const base = (cfg.channels?.matrix ?? {}) as MatrixConfig;
  const normalized = normalizeAccountId(accountId);

  // Default account uses base config as-is
  if (normalized === DEFAULT_ACCOUNT_ID) return base;

  const override = resolveAccountOverride(cfg, normalized);
  if (!override) return base;

  // Merge: account overrides win; groups are merged (account groups override base groups)
  const mergedGroups = override.groups
    ? { ...(base.groups ?? {}), ...override.groups }
    : base.groups;

  return {
    ...base,
    ...(override.name !== undefined ? { name: override.name } : {}),
    ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
    ...(override.homeserver ? { homeserver: override.homeserver } : {}),
    ...(override.userId ? { userId: override.userId } : {}),
    ...(override.accessToken ? { accessToken: override.accessToken } : {}),
    ...(override.password ? { password: override.password } : {}),
    ...(override.deviceName ? { deviceName: override.deviceName } : {}),
    ...(override.initialSyncLimit !== undefined
      ? { initialSyncLimit: override.initialSyncLimit }
      : {}),
    ...(override.encryption !== undefined ? { encryption: override.encryption } : {}),
    ...(override.mediaMaxMb !== undefined ? { mediaMaxMb: override.mediaMaxMb } : {}),
    ...(override.replyToMode ? { replyToMode: override.replyToMode } : {}),
    ...(override.threadReplies ? { threadReplies: override.threadReplies } : {}),
    ...(mergedGroups ? { groups: mergedGroups } : {}),
  };
}

export function resolveMatrixAccount(params: {
  cfg: CoreConfig;
  accountId?: string | null;
}): ResolvedMatrixAccount {
  const accountId = normalizeAccountId(params.accountId);
  const merged = mergeMatrixAccountConfig(params.cfg, accountId);
  const baseEnabled = (params.cfg.channels?.matrix ?? {}).enabled !== false;
  const accountEnabled = merged.enabled !== false;
  const enabled = baseEnabled && accountEnabled;

  const resolved = resolveMatrixConfig(params.cfg, process.env, accountId);
  const hasHomeserver = Boolean(resolved.homeserver);
  const hasUserId = Boolean(resolved.userId);
  const hasAccessToken = Boolean(resolved.accessToken);
  const hasPassword = Boolean(resolved.password);
  const hasPasswordAuth = hasUserId && hasPassword;
  const stored = loadMatrixCredentials(process.env, accountId);
  const hasStored =
    stored && resolved.homeserver
      ? credentialsMatchConfig(stored, {
          homeserver: resolved.homeserver,
          userId: resolved.userId || "",
        })
      : false;
  const configured = hasHomeserver && (hasAccessToken || hasPasswordAuth || Boolean(hasStored));

  return {
    accountId,
    enabled,
    name: merged.name?.trim() || undefined,
    configured,
    homeserver: resolved.homeserver || undefined,
    userId: resolved.userId || undefined,
    config: merged,
  };
}

export function listEnabledMatrixAccounts(cfg: CoreConfig): ResolvedMatrixAccount[] {
  return listMatrixAccountIds(cfg)
    .map((accountId) => resolveMatrixAccount({ cfg, accountId }))
    .filter((account) => account.enabled);
}
