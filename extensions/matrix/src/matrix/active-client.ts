import type { MatrixClient } from "@vector-im/matrix-bot-sdk";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk";

/** Map of accountId -> active MatrixClient. */
const activeClients = new Map<string, MatrixClient>();

export function setActiveMatrixClient(
  client: MatrixClient | null,
  accountId?: string | null,
): void {
  const slotId = normalizeAccountId(accountId);
  if (client) {
    activeClients.set(slotId, client);
  } else {
    activeClients.delete(slotId);
  }
}

/**
 * Get the active Matrix client for a given account.
 * If no accountId is specified, returns the default account's client,
 * or falls back to any available client for backward compatibility.
 */
export function getActiveMatrixClient(accountId?: string | null): MatrixClient | null {
  if (accountId !== undefined && accountId !== null) {
    const slotId = normalizeAccountId(accountId);
    return activeClients.get(slotId) ?? null;
  }
  // Backward compat: try default first, then any
  const defaultClient = activeClients.get(DEFAULT_ACCOUNT_ID);
  if (defaultClient) return defaultClient;
  // Return any client if available
  for (const client of activeClients.values()) {
    return client;
  }
  return null;
}
