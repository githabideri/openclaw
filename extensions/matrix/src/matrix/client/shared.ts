import type { MatrixClient } from "@vector-im/matrix-bot-sdk";
import { LogService } from "@vector-im/matrix-bot-sdk";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk";
import type { CoreConfig } from "../types.js";
import type { MatrixAuth } from "./types.js";
import { resolveMatrixAuth } from "./config.js";
import { createMatrixClient } from "./create-client.js";
import { DEFAULT_ACCOUNT_KEY } from "./storage.js";

type SharedMatrixClientState = {
  client: MatrixClient;
  key: string;
  started: boolean;
  cryptoReady: boolean;
};

/** Map of account ID -> shared client state. */
const sharedClients = new Map<string, SharedMatrixClientState>();
const sharedClientPromises = new Map<string, Promise<SharedMatrixClientState>>();
const sharedClientStartPromises = new Map<string, Promise<void>>();

function buildSharedClientKey(auth: MatrixAuth, accountId?: string | null): string {
  return [
    auth.homeserver,
    auth.userId,
    auth.accessToken,
    auth.encryption ? "e2ee" : "plain",
    accountId ?? DEFAULT_ACCOUNT_KEY,
  ].join("|");
}

function normalizeSlotId(accountId?: string | null): string {
  return normalizeAccountId(accountId);
}

async function createSharedMatrixClient(params: {
  auth: MatrixAuth;
  timeoutMs?: number;
  accountId?: string | null;
}): Promise<SharedMatrixClientState> {
  const client = await createMatrixClient({
    homeserver: params.auth.homeserver,
    userId: params.auth.userId,
    accessToken: params.auth.accessToken,
    encryption: params.auth.encryption,
    localTimeoutMs: params.timeoutMs,
    accountId: params.accountId,
  });
  return {
    client,
    key: buildSharedClientKey(params.auth, params.accountId),
    started: false,
    cryptoReady: false,
  };
}

async function ensureSharedClientStarted(params: {
  slotId: string;
  state: SharedMatrixClientState;
  timeoutMs?: number;
  initialSyncLimit?: number;
  encryption?: boolean;
}): Promise<void> {
  if (params.state.started) return;
  const existingPromise = sharedClientStartPromises.get(params.slotId);
  if (existingPromise) {
    await existingPromise;
    return;
  }
  const startPromise = (async () => {
    const client = params.state.client;

    // Initialize crypto if enabled
    if (params.encryption && !params.state.cryptoReady) {
      try {
        const joinedRooms = await client.getJoinedRooms();
        if (client.crypto) {
          await client.crypto.prepare(joinedRooms);
          params.state.cryptoReady = true;
        }
      } catch (err) {
        LogService.warn("MatrixClientLite", "Failed to prepare crypto:", err);
      }
    }

    await client.start();
    params.state.started = true;
  })();
  sharedClientStartPromises.set(params.slotId, startPromise);
  try {
    await startPromise;
  } finally {
    sharedClientStartPromises.delete(params.slotId);
  }
}

export async function resolveSharedMatrixClient(
  params: {
    cfg?: CoreConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    auth?: MatrixAuth;
    startClient?: boolean;
    accountId?: string | null;
  } = {},
): Promise<MatrixClient> {
  const slotId = normalizeSlotId(params.accountId);
  const auth =
    params.auth ??
    (await resolveMatrixAuth({ cfg: params.cfg, env: params.env, accountId: params.accountId }));
  const key = buildSharedClientKey(auth, params.accountId);
  const shouldStart = params.startClient !== false;

  // Check existing state for this slot
  const existingState = sharedClients.get(slotId);
  if (existingState?.key === key) {
    if (shouldStart) {
      await ensureSharedClientStarted({
        slotId,
        state: existingState,
        timeoutMs: params.timeoutMs,
        initialSyncLimit: auth.initialSyncLimit,
        encryption: auth.encryption,
      });
    }
    return existingState.client;
  }

  // Check if there's a pending creation for this slot
  const pendingPromise = sharedClientPromises.get(slotId);
  if (pendingPromise) {
    const pending = await pendingPromise;
    if (pending.key === key) {
      if (shouldStart) {
        await ensureSharedClientStarted({
          slotId,
          state: pending,
          timeoutMs: params.timeoutMs,
          initialSyncLimit: auth.initialSyncLimit,
          encryption: auth.encryption,
        });
      }
      return pending.client;
    }
    // Key changed; stop old client
    pending.client.stop();
    sharedClients.delete(slotId);
    sharedClientPromises.delete(slotId);
  }

  // Stop existing client for this slot if key changed
  if (existingState) {
    existingState.client.stop();
    sharedClients.delete(slotId);
  }

  const createPromise = createSharedMatrixClient({
    auth,
    timeoutMs: params.timeoutMs,
    accountId: params.accountId,
  });
  sharedClientPromises.set(slotId, createPromise);
  try {
    const created = await createPromise;
    sharedClients.set(slotId, created);
    if (shouldStart) {
      await ensureSharedClientStarted({
        slotId,
        state: created,
        timeoutMs: params.timeoutMs,
        initialSyncLimit: auth.initialSyncLimit,
        encryption: auth.encryption,
      });
    }
    return created.client;
  } finally {
    sharedClientPromises.delete(slotId);
  }
}

export async function waitForMatrixSync(_params: {
  client: MatrixClient;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}): Promise<void> {
  // matrix-bot-sdk handles sync internally in start()
  // This is kept for API compatibility but is essentially a no-op now
}

/**
 * Stop a shared client by account ID, or all clients if no account specified.
 */
export function stopSharedClient(accountId?: string | null): void {
  if (accountId !== undefined && accountId !== null) {
    const slotId = normalizeSlotId(accountId);
    const state = sharedClients.get(slotId);
    if (state) {
      state.client.stop();
      sharedClients.delete(slotId);
    }
    return;
  }
  // Stop all clients (backward compat for existing callers)
  for (const [slotId, state] of sharedClients) {
    state.client.stop();
    sharedClients.delete(slotId);
  }
}

/**
 * Get the shared client for a specific account if it exists.
 */
export function getSharedMatrixClient(accountId?: string | null): MatrixClient | null {
  const slotId = normalizeSlotId(accountId);
  return sharedClients.get(slotId)?.client ?? null;
}
