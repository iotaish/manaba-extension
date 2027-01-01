import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  collectSignedXpis,
  createAmoJwt,
  findPendingXpiReleases,
  findSignedAmoVersion,
  isValidZipArchiveBytes,
} from "../scripts/collect_signed_xpi.ts";

test("findPendingXpiReleases: .zipがあり.xpiが未添付のSemVerリリースのみ抽出する", () => {
  const releases = [
    {
      tag_name: "v0.2.0",
      draft: false,
      assets: [{ name: "v0_2_0.zip" }],
    },
    {
      tag_name: "v1.1.0.1",
      draft: false,
      assets: [{ name: "v1_1_0_1.zip" }],
    },
    {
      tag_name: "v0.1.7",
      draft: false,
      assets: [{ name: "v0_1_7.zip" }, { name: "v0_1_7.xpi" }],
    },
    {
      tag_name: "v0.1.1",
      draft: false,
      assets: [{ name: "manaba-extension_v0_1_1.zip" }],
    },
    {
      tag_name: "v0.3.0",
      draft: true,
      assets: [{ name: "v0_3_0.zip" }],
    },
  ];

  assert.deepEqual(findPendingXpiReleases(releases), [
    { tagName: "v0.2.0", version: "0.2.0", xpiName: "v0_2_0.xpi" },
    { tagName: "v1.1.0.1", version: "1.1.0.1", xpiName: "v1_1_0_1.xpi" },
  ]);
});

test("findSignedAmoVersion: unlisted かつ public の .xpi のみ承認済みとして返す", () => {
  const amoVersions = [
    {
      version: "0.2.0",
      channel: "unlisted",
      file: {
        status: "unreviewed",
        url: "https://addons.mozilla.org/firefox/downloads/file/5360152/addon-0.2.0.zip",
      },
    },
    {
      version: "0.1.7",
      channel: "unlisted",
      file: {
        status: "public",
        url: "https://addons.mozilla.org/firefox/downloads/file/5334284/addon-0.1.7.xpi",
      },
    },
  ];

  assert.deepEqual(findSignedAmoVersion(amoVersions, "0.2.0"), {
    approved: false,
    status: "unreviewed",
    url: "https://addons.mozilla.org/firefox/downloads/file/5360152/addon-0.2.0.zip",
  });
  assert.deepEqual(findSignedAmoVersion(amoVersions, "0.1.7"), {
    approved: true,
    status: "public",
    url: "https://addons.mozilla.org/firefox/downloads/file/5334284/addon-0.1.7.xpi",
  });
  assert.deepEqual(findSignedAmoVersion(amoVersions, "0.9.9"), {
    approved: false,
    status: "not_found",
    url: "",
  });
});

test("createAmoJwt: HS256 の3パートJWTトークンを生成する", async () => {
  const jwt = await createAmoJwt("user:123:456", "secret", {
    nowSeconds: 1700000000,
    jti: "fixed-jti",
  });
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const payload = JSON.parse(atob(parts[1]?.replace(/-/g, "+").replace(/_/g, "/") || "")) as {
    iss: string;
    jti: string;
    iat: number;
    exp: number;
  };
  assert.equal(payload.iss, "user:123:456");
  assert.equal(payload.jti, "fixed-jti");
  assert.equal(payload.iat, 1700000000);
  assert.equal(payload.exp, 1700000120);
});

test("collectSignedXpis: 承認待ちならアップロードせず正常終了し承認済みならダウンロードしてアップロードする", async () => {
  const logs: unknown[] = [];
  const uploads: Array<{ tagName: string; filePath: string; repo: string; len: number }> = [];
  const fakeXpiBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]);
  assert.equal(isValidZipArchiveBytes(fakeXpiBytes), true);
  assert.equal(isValidZipArchiveBytes(new Uint8Array([0x3c, 0x68, 0x74, 0x6d])), false);

  let fetchCalled = 0;
  const noOp = await collectSignedXpis({
    repo: "iotaish/manaba-extension",
    addonId: "manaba-extension@chibatech.ac.jp",
    amoIssuer: "iss",
    amoSecret: "sec",
    listReleases: () =>
      Promise.resolve([
        {
          tag_name: "v0.2.0",
          draft: false,
          assets: [{ name: "v0_2_0.zip" }, { name: "v0_2_0.xpi" }],
        },
      ]),
    fetchImpl: Object.assign(
      () => {
        fetchCalled++;
        return Promise.reject(new Error("should not be called"));
      },
      { preconnect: () => {} },
    ) as unknown as typeof fetch,
    logger: { log: (m) => logs.push(m) },
  });
  assert.equal(fetchCalled, 0);
  assert.equal(noOp.checked, 0);

  const writtenFiles = new Map<string, Uint8Array>();
  const result = await collectSignedXpis({
    repo: "iotaish/manaba-extension",
    addonId: "manaba-extension@chibatech.ac.jp",
    amoIssuer: "iss",
    amoSecret: "sec",
    listReleases: () =>
      Promise.resolve([
        { tag_name: "v0.2.1", draft: false, assets: [{ name: "v0_2_1.zip" }] },
        { tag_name: "v0.2.0", draft: false, assets: [{ name: "v0_2_0.zip" }] },
      ]),
    fetchImpl: Object.assign(
      (url: string | URL | Request) => {
        if (String(url).includes("/versions/")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                results: [
                  {
                    version: "0.2.1",
                    channel: "unlisted",
                    file: { status: "unreviewed", url: "https://example.invalid/0.2.1.zip" },
                  },
                  {
                    version: "0.2.0",
                    channel: "unlisted",
                    file: { status: "public", url: "https://example.invalid/0.2.0.xpi" },
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response(fakeXpiBytes, { status: 200 }));
      },
      { preconnect: () => {} },
    ) as unknown as typeof fetch,
    makeTempDir: () => Promise.resolve("/mem/collect-xpi-1"),
    writeFileImpl: (path, data) => {
      writtenFiles.set(path, data);
      return Promise.resolve();
    },
    removePath: () => Promise.resolve(),
    uploadAsset: (tagName, filePath, repo) => {
      const written = writtenFiles.get(filePath);
      uploads.push({ tagName, filePath, repo, len: written?.length ?? 0 });
      return Promise.resolve();
    },
    logger: { log: (m) => logs.push(m) },
  });

  assert.equal(result.checked, 2);
  assert.deepEqual(result.uploaded, ["v0_2_0.xpi"]);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0]?.tagName, "v0.2.0");
  assert.equal(uploads[0]?.filePath.endsWith("/v0_2_0.xpi"), true);
  assert.equal(uploads[0]?.len, fakeXpiBytes.length);
});
