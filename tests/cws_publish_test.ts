import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  buildCwsUrls,
  CWS_API_ORIGIN,
  CWS_SCOPE_WRITE,
  createServiceAccountJwt,
  evaluateCwsConfig,
  exchangeServiceAccountToken,
  fetchItemStatus,
  parseServiceAccountJson,
  publishItem,
  uploadPackage,
} from "../scripts/cws_publish.ts";

function toPemPkcs8(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const b64 =
    btoa(binary)
      .match(/.{1,64}/g)
      ?.join("\n") || "";
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`;
}

async function generateTestRsaKeypair(): Promise<{
  privateKeyPem: string;
  publicKey: CryptoKey;
}> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return { privateKeyPem: toPemPkcs8(pkcs8), publicKey: pair.publicKey };
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

test("evaluateCwsConfig: フラグ無効または秘密情報不足時は安全に無効扱いとする", () => {
  assert.equal(evaluateCwsConfig({}).enabled, false);
  assert.equal(
    evaluateCwsConfig({
      CWS_AUTO_PUBLISH_ENABLED: "false",
      CWS_PUBLISHER_ID: "pub",
      CWS_ITEM_ID: "item",
      CWS_ACCESS_TOKEN: "tok",
    }).enabled,
    false,
  );
  assert.equal(
    evaluateCwsConfig({
      CWS_AUTO_PUBLISH_ENABLED: "true",
      CWS_ITEM_ID: "item",
      CWS_ACCESS_TOKEN: "tok",
    }).enabled,
    false,
  );
  assert.equal(
    evaluateCwsConfig({
      CWS_AUTO_PUBLISH_ENABLED: "true",
      CWS_PUBLISHER_ID: "pub",
      CWS_ITEM_ID: "item",
    }).enabled,
    false,
  );
  assert.equal(
    evaluateCwsConfig({
      CWS_AUTO_PUBLISH_ENABLED: "true",
      CWS_PUBLISHER_ID: "pub",
      CWS_ITEM_ID: "item",
      CWS_SERVICE_ACCOUNT_JSON: "{}",
    }).enabled,
    true,
  );
  assert.equal(
    evaluateCwsConfig(
      {
        CWS_STATUS_CHECK_ENABLED: "true",
        CWS_PUBLISHER_ID: "pub",
        CWS_ITEM_ID: "item",
        CWS_ACCESS_TOKEN: "tok",
      },
      { flagName: "CWS_STATUS_CHECK_ENABLED" },
    ).enabled,
    true,
  );
});

test("parseServiceAccountJson: 必須項目の検証とデフォルト token_uri 補完", () => {
  const parsed = parseServiceAccountJson(
    JSON.stringify({
      client_email: "bot@example.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    }),
  );
  assert.equal(parsed.client_email, "bot@example.iam.gserviceaccount.com");
  assert.equal(parsed.token_uri, "https://oauth2.googleapis.com/token");
  assert.throws(() => parseServiceAccountJson("not-json"));
  assert.throws(() => parseServiceAccountJson(JSON.stringify({ client_email: "a@b.c" })));
});

test("buildCwsUrls: API v2 の upload / publish / fetchStatus URL を組み立てる", () => {
  const urls = buildCwsUrls("pub-123", "item-abc");
  assert.equal(urls.upload, `${CWS_API_ORIGIN}/upload/v2/publishers/pub-123/items/item-abc:upload`);
  assert.equal(urls.publish, `${CWS_API_ORIGIN}/v2/publishers/pub-123/items/item-abc:publish`);
  assert.equal(
    urls.fetchStatus,
    `${CWS_API_ORIGIN}/v2/publishers/pub-123/items/item-abc:fetchStatus`,
  );
});

test("createServiceAccountJwt: 有効な RS256 JWT を生成し公開鍵で検証できる", async () => {
  const { privateKeyPem, publicKey } = await generateTestRsaKeypair();
  const jwt = await createServiceAccountJwt(
    {
      client_email: "cws-bot@demo.iam.gserviceaccount.com",
      private_key: privateKeyPem,
      token_uri: "https://oauth2.googleapis.com/token",
    },
    CWS_SCOPE_WRITE,
    { nowSeconds: 1700000000, ttlSeconds: 3600 },
  );
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1] || ""))) as {
    iss: string;
    scope: string;
    exp: number;
  };
  assert.equal(payload.iss, "cws-bot@demo.iam.gserviceaccount.com");
  assert.equal(payload.scope, CWS_SCOPE_WRITE);
  assert.equal(payload.exp, 1700003600);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    fromBase64Url(parts[2] || ""),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  assert.equal(valid, true);
});

test("exchangeServiceAccountToken: OAuth2 jwt-bearer で access_token を取得する", async () => {
  const { privateKeyPem } = await generateTestRsaKeypair();
  const token = await exchangeServiceAccountToken(
    {
      client_email: "cws-bot@demo.iam.gserviceaccount.com",
      private_key: privateKeyPem,
      token_uri: "https://oauth2.googleapis.com/token",
    },
    CWS_SCOPE_WRITE,
    {
      nowSeconds: 1700000000,
      fetchImpl: (url, init) => {
        assert.equal(url, "https://oauth2.googleapis.com/token");
        assert.equal(init?.method, "POST");
        const body = init?.body as URLSearchParams;
        assert.equal(body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "ya29.test-token" }), { status: 200 }),
        );
      },
    },
  );
  assert.equal(token, "ya29.test-token");
});

test("uploadPackage: 即時成功・非同期ポーリング成功・失敗を正しく処理する", async () => {
  const config = { publisherId: "pub", itemId: "item", accessToken: "tok" };
  const okRes = await uploadPackage(config, new Uint8Array([80, 75, 3, 4]), {
    fetchImpl: () =>
      Promise.resolve(
        new Response(JSON.stringify({ uploadState: "SUCCEEDED", crxVersion: "1.5.1" }), {
          status: 200,
        }),
      ),
  });
  assert.deepEqual(okRes, { uploadState: "SUCCEEDED", crxVersion: "1.5.1" });

  let calls = 0;
  const asyncRes = await uploadPackage(config, new Uint8Array([80, 75, 3, 4]), {
    sleepImpl: () => Promise.resolve(),
    maxPolls: 3,
    fetchImpl: () => {
      calls++;
      if (calls === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ uploadState: "IN_PROGRESS" }), { status: 200 }),
        );
      }
      if (calls === 2) {
        return Promise.resolve(
          new Response(JSON.stringify({ lastAsyncUploadState: "IN_PROGRESS" }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ lastAsyncUploadState: "SUCCEEDED" }), { status: 200 }),
      );
    },
  });
  assert.equal(asyncRes.uploadState, "SUCCEEDED");
  assert.equal(calls, 3);

  await assert.rejects(
    () =>
      uploadPackage(config, new Uint8Array([80, 75, 3, 4]), {
        fetchImpl: () =>
          Promise.resolve(new Response(JSON.stringify({ uploadState: "FAILED" }), { status: 200 })),
      }),
    /failed/,
  );
});

test("publishItem & fetchItemStatus: リクエストと要約レスポンスが一致する", async () => {
  const config = { publisherId: "pub", itemId: "item", accessToken: "tok" };
  let capturedBody = "";
  await publishItem(config, {
    publishType: "STAGED_PUBLISH",
    fetchImpl: (url, init) => {
      assert.equal(url, `${CWS_API_ORIGIN}/v2/publishers/pub/items/item:publish`);
      capturedBody = String(init?.body);
      return Promise.resolve(new Response(JSON.stringify({ state: "PENDING_REVIEW" })));
    },
  });
  assert.deepEqual(JSON.parse(capturedBody), { publishType: "STAGED_PUBLISH" });

  const status = await fetchItemStatus(config, {
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            name: "publishers/pub/items/item",
            itemId: "item",
            lastAsyncUploadState: "SUCCEEDED",
            publishedItemRevisionStatus: { state: "PUBLISHED" },
            submittedItemRevisionStatus: { state: "PENDING_REVIEW" },
            takenDown: false,
            warned: false,
          }),
        ),
      ),
  });
  assert.equal(status.publishedState, "PUBLISHED");
  assert.equal(status.submittedState, "PENDING_REVIEW");
  assert.equal(status.takenDown, false);
});
