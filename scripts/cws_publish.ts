// scripts/cws_publish.ts — Chrome Web Store API v2 によるパッケージアップロード・審査提出・状態取得
//
// 有効化するには GitHub Actions Variables / Secrets に以下を設定する（未設定時は安全にスキップ）:
// - Variable: CWS_AUTO_PUBLISH_ENABLED="true" (release.yml) / CWS_STATUS_CHECK_ENABLED="true" (collect_cws_status.yml)
// - Variable: CWS_UPLOAD_ONLY="true" (省略時 false: upload 後に :publish も実行)
// - Variable: CWS_PUBLISH_TYPE="DEFAULT_PUBLISH" | "STAGED_PUBLISH" (省略時 DEFAULT_PUBLISH)
// - Secret:   CWS_PUBLISHER_ID (Chrome Web Store パブリッシャー ID)
// - Secret:   CWS_ITEM_ID (Chrome Web Store アイテム ID)
// - Secret:   CWS_WORKLOAD_IDENTITY_PROVIDER (Workload Identity Federation プロバイダ名・推奨)
// - Secret:   CWS_SERVICE_ACCOUNT_EMAIL (サービスアカウントメール・推奨)
// - Env:      CWS_ACCESS_TOKEN (WIF 発行の短期アクセストークン)
// - Optional: CWS_SERVICE_ACCOUNT_JSON (JSON 鍵を使う場合のフォールバック)

export const CWS_API_ORIGIN = "https://chromewebstore.googleapis.com";
export const CWS_SCOPE_WRITE = "https://www.googleapis.com/auth/chromewebstore";
export const CWS_SCOPE_READ = "https://www.googleapis.com/auth/chromewebstore.readonly";
export const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_MAX_POLLS = 12;

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  token_uri: string;
}

export interface CwsItemConfig {
  publisherId: string;
  itemId: string;
  accessToken: string;
}

export interface CwsItemStatusSummary {
  name: string;
  itemId: string;
  lastAsyncUploadState: string;
  publishedState: string;
  submittedState: string;
  takenDown: boolean;
  warned: boolean;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToDerBytes(pem: string): Uint8Array<ArrayBuffer> {
  const cleaned = String(pem || "")
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  if (!cleaned) {
    throw new Error("Service account private_key is empty or invalid PEM.");
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Chrome Web Store 自動化の有効フラグと必須設定を判定する
 */
export function evaluateCwsConfig(
  env: Record<string, string | undefined>,
  options: { flagName?: string } = {},
): { enabled: boolean; reason: string } {
  const flagName = options.flagName ?? "CWS_AUTO_PUBLISH_ENABLED";
  if (String(env?.[flagName] || "").toLowerCase() !== "true") {
    return { enabled: false, reason: `${flagName} is not set to "true".` };
  }
  if (!String(env?.CWS_PUBLISHER_ID || "").trim()) {
    return { enabled: false, reason: "CWS_PUBLISHER_ID is not configured." };
  }
  if (!String(env?.CWS_ITEM_ID || "").trim()) {
    return { enabled: false, reason: "CWS_ITEM_ID is not configured." };
  }
  const hasServiceAccount = Boolean(String(env?.CWS_SERVICE_ACCOUNT_JSON || "").trim());
  const hasAccessToken = Boolean(String(env?.CWS_ACCESS_TOKEN || "").trim());
  if (!hasServiceAccount && !hasAccessToken) {
    return {
      enabled: false,
      reason: "Neither CWS_SERVICE_ACCOUNT_JSON nor CWS_ACCESS_TOKEN is configured.",
    };
  }
  return { enabled: true, reason: "" };
}

/**
 * GCP サービスアカウント JSON 鍵をパースして必須項目を検証する
 */
export function parseServiceAccountJson(raw: string): ServiceAccountCredentials {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid CWS_SERVICE_ACCOUNT_JSON: ${message}`);
  }
  const clientEmail = String(parsed?.client_email || "").trim();
  const privateKey = String(parsed?.private_key || "").trim();
  const tokenUri = String(parsed?.token_uri || DEFAULT_TOKEN_URI).trim();
  if (!clientEmail || !privateKey) {
    throw new Error("CWS_SERVICE_ACCOUNT_JSON must contain client_email and private_key.");
  }
  return { client_email: clientEmail, private_key: privateKey, token_uri: tokenUri };
}

/**
 * GCP サービスアカウント認証用の RS256 JWT アサーションを生成する
 */
export async function createServiceAccountJwt(
  serviceAccount: Omit<ServiceAccountCredentials, "token_uri"> & { token_uri?: string },
  scope: string,
  options: { nowSeconds?: number; ttlSeconds?: number } = {},
): Promise<string> {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = options.ttlSeconds ?? 3600;
  const audience = serviceAccount.token_uri || DEFAULT_TOKEN_URI;
  const encoder = new TextEncoder();

  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        iss: serviceAccount.client_email,
        scope,
        aud: audience,
        iat: now,
        exp: now + ttl,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const keyBytes = pemToDerBytes(serviceAccount.private_key);
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, encoder.encode(signingInput)),
  );
  return `${signingInput}.${toBase64Url(signature)}`;
}

/**
 * サービスアカウント JWT を OAuth2 アクセストークンへ交換する
 */
export async function exchangeServiceAccountToken(
  serviceAccount: Omit<ServiceAccountCredentials, "token_uri"> & { token_uri?: string },
  scope: string,
  options: { fetchImpl?: FetchLike; nowSeconds?: number } = {},
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const tokenUri = serviceAccount.token_uri || DEFAULT_TOKEN_URI;
  const assertion = await createServiceAccountJwt(serviceAccount, scope, {
    nowSeconds: options.nowSeconds,
  });
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const res = await fetchImpl(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed (${res.status}): ${text}`);
  }
  const data = JSON.parse(text) as { access_token?: string };
  const token = String(data?.access_token || "");
  if (!token) {
    throw new Error("OAuth token response did not include access_token.");
  }
  return token;
}

/**
 * Chrome Web Store API v2 のエンドポイント URL を組み立てる
 */
export function buildCwsUrls(
  publisherId: string,
  itemId: string,
): { upload: string; publish: string; fetchStatus: string } {
  const pub = encodeURIComponent(publisherId);
  const item = encodeURIComponent(itemId);
  const base = `${CWS_API_ORIGIN}/v2/publishers/${pub}/items/${item}`;
  return {
    upload: `${CWS_API_ORIGIN}/upload/v2/publishers/${pub}/items/${item}:upload`,
    publish: `${base}:publish`,
    fetchStatus: `${base}:fetchStatus`,
  };
}

function summarizeStatus(data: Record<string, unknown>): CwsItemStatusSummary {
  const published = data?.publishedItemRevisionStatus as { state?: string } | undefined;
  const submitted = data?.submittedItemRevisionStatus as { state?: string } | undefined;
  return {
    name: String(data?.name || ""),
    itemId: String(data?.itemId || ""),
    lastAsyncUploadState: String(data?.lastAsyncUploadState || ""),
    publishedState: String(published?.state || ""),
    submittedState: String(submitted?.state || ""),
    takenDown: Boolean(data?.takenDown),
    warned: Boolean(data?.warned),
  };
}

/**
 * Chrome Web Store API v2 からアイテムの現在ステータスを取得する
 */
export async function fetchItemStatus(
  config: CwsItemConfig,
  options: { fetchImpl?: FetchLike } = {},
): Promise<CwsItemStatusSummary> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const urls = buildCwsUrls(config.publisherId, config.itemId);
  const res = await fetchImpl(urls.fetchStatus, {
    method: "GET",
    headers: { authorization: `Bearer ${config.accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`CWS fetchStatus failed (${res.status}): ${text}`);
  }
  return summarizeStatus(JSON.parse(text) as Record<string, unknown>);
}

/**
 * ZIP パッケージをアップロードし、非同期処理中の場合は完了まで待機する
 */
export async function uploadPackage(
  config: CwsItemConfig,
  zipBytes: Uint8Array,
  options: {
    fetchImpl?: FetchLike;
    sleepImpl?: (ms: number) => Promise<void>;
    pollIntervalMs?: number;
    maxPolls?: number;
  } = {},
): Promise<{ uploadState: string; crxVersion: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPolls = options.maxPolls ?? DEFAULT_MAX_POLLS;
  const urls = buildCwsUrls(config.publisherId, config.itemId);

  const res = await fetchImpl(urls.upload, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.accessToken}`,
      "content-type": "application/zip",
    },
    body: new Uint8Array(zipBytes),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`CWS upload failed (${res.status}): ${text}`);
  }
  const data = JSON.parse(text) as { uploadState?: string; crxVersion?: string };
  let state = String(data?.uploadState || "");
  const crxVersion = String(data?.crxVersion || "");

  if (state === "SUCCEEDED") {
    return { uploadState: state, crxVersion };
  }
  if (state === "FAILED") {
    throw new Error(`CWS upload processing failed: ${text}`);
  }

  if (state === "IN_PROGRESS" || state === "UPLOAD_IN_PROGRESS") {
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      await sleepImpl(pollIntervalMs);
      const status = await fetchItemStatus(config, { fetchImpl });
      state = status.lastAsyncUploadState;
      if (state === "SUCCEEDED") {
        return { uploadState: state, crxVersion };
      }
      if (state === "FAILED") {
        throw new Error("CWS async upload processing failed.");
      }
    }
    throw new Error(`CWS async upload did not complete after ${maxPolls} polls (last=${state}).`);
  }

  throw new Error(`Unexpected CWS uploadState "${state}": ${text}`);
}

/**
 * アップロード済みパッケージを審査提出する
 */
export async function publishItem(
  config: CwsItemConfig,
  options: { fetchImpl?: FetchLike; publishType?: string } = {},
): Promise<Record<string, unknown>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const publishType =
    options.publishType === "STAGED_PUBLISH" ? "STAGED_PUBLISH" : "DEFAULT_PUBLISH";
  const urls = buildCwsUrls(config.publisherId, config.itemId);

  const res = await fetchImpl(urls.publish, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ publishType }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`CWS publish failed (${res.status}): ${text}`);
  }
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function resolveAccessToken(
  env: Record<string, string | undefined>,
  scope: string,
): Promise<string> {
  const direct = String(env.CWS_ACCESS_TOKEN || "").trim();
  if (direct) return direct;
  const sa = parseServiceAccountJson(String(env.CWS_SERVICE_ACCOUNT_JSON || ""));
  return await exchangeServiceAccountToken(sa, scope);
}

async function main(): Promise<void> {
  const [command, zipPath] = process.argv.slice(2);
  const env = process.env;

  if (command === "status") {
    const check = evaluateCwsConfig(env, { flagName: "CWS_STATUS_CHECK_ENABLED" });
    if (!check.enabled) {
      console.log(`[cws] Skipped status check: ${check.reason}`);
      return;
    }
    const accessToken = await resolveAccessToken(env, CWS_SCOPE_READ);
    const status = await fetchItemStatus({
      publisherId: String(env.CWS_PUBLISHER_ID || "").trim(),
      itemId: String(env.CWS_ITEM_ID || "").trim(),
      accessToken,
    });
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  if (command === "publish") {
    const check = evaluateCwsConfig(env, { flagName: "CWS_AUTO_PUBLISH_ENABLED" });
    if (!check.enabled) {
      console.log(`[cws] Skipped auto publish: ${check.reason}`);
      return;
    }
    if (!zipPath) {
      throw new Error("Usage: bun scripts/cws_publish.ts publish <zip-path>");
    }
    const zipBytes = new Uint8Array(await Bun.file(zipPath).arrayBuffer());
    const accessToken = await resolveAccessToken(env, CWS_SCOPE_WRITE);
    const config: CwsItemConfig = {
      publisherId: String(env.CWS_PUBLISHER_ID || "").trim(),
      itemId: String(env.CWS_ITEM_ID || "").trim(),
      accessToken,
    };
    const uploaded = await uploadPackage(config, zipBytes);
    console.log(
      `[cws] Uploaded ${zipPath} (state=${uploaded.uploadState}, version=${uploaded.crxVersion || "async"})`,
    );
    if (String(env.CWS_UPLOAD_ONLY || "").toLowerCase() === "true") {
      console.log("[cws] CWS_UPLOAD_ONLY=true; skipping :publish submission.");
      return;
    }
    const publishType = env.CWS_PUBLISH_TYPE || "DEFAULT_PUBLISH";
    const published = await publishItem(config, { publishType });
    console.log(`[cws] Submitted for review (${publishType}):`, JSON.stringify(published));
    return;
  }

  throw new Error("Usage: bun scripts/cws_publish.ts <publish <zip-path> | status>");
}

if (import.meta.main) {
  await main();
}
