// scripts/collect_signed_xpi.ts — AMO で承認済みとなった未回収の unlisted .xpi を取得し GitHub Release へアップロード

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const AMO_API_BASE = "https://addons.mozilla.org/api/v5";

export interface GitHubReleaseAsset {
  name?: string;
}

export interface GitHubReleaseLike {
  tag_name?: string;
  draft?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface PendingXpiRelease {
  tagName: string;
  version: string;
  xpiName: string;
}

export interface AmoVersionLike {
  version?: string;
  channel?: string;
  file?: {
    status?: string;
    url?: string;
  };
}

export interface SignedAmoVersionResult {
  approved: boolean;
  status: string;
  url: string;
}

export interface CollectSignedXpisOptions {
  repo: string;
  addonId: string;
  amoIssuer: string;
  amoSecret: string;
  fetchImpl?: typeof fetch;
  listReleases?: () => Promise<GitHubReleaseLike[]>;
  uploadAsset?: (tagName: string, filePath: string, repo: string) => Promise<void>;
  makeTempDir?: (prefix: string) => Promise<string>;
  writeFileImpl?: (path: string, data: Uint8Array) => Promise<void>;
  removePath?: (path: string) => Promise<void>;
  logger?: { log: (...args: unknown[]) => void };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Mozilla AMO API v5 用の HS256 JWT トークンを生成する
 */
export async function createAmoJwt(
  issuer: string,
  secret: string,
  options: { nowSeconds?: number; jti?: string } = {},
): Promise<string> {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const jti = options.jti ?? crypto.randomUUID();
  const encoder = new TextEncoder();

  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        iss: issuer,
        jti,
        iat: now,
        exp: now + 120,
      }),
    ),
  );

  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput)),
  );
  return `${signingInput}.${toBase64Url(signature)}`;
}

/**
 * GitHub Releases 一覧から .zip は存在するが .xpi が未アップロードのリリースを抽出する
 */
export function findPendingXpiReleases(releases: GitHubReleaseLike[]): PendingXpiRelease[] {
  const pending: PendingXpiRelease[] = [];
  for (const release of releases || []) {
    if (release?.draft) continue;
    const tagName = String(release?.tag_name || "");
    const match = tagName.match(/^v(\d+\.\d+\.\d+(?:\.\d+)?)$/);
    if (!match?.[1]) continue;

    const version = match[1];
    const underscore = version.replaceAll(".", "_");
    const zipName = `v${underscore}.zip`;
    const xpiName = `v${underscore}.xpi`;

    const assetNames = new Set((release.assets || []).map((a) => String(a?.name || "")));
    if (assetNames.has(zipName) && !assetNames.has(xpiName)) {
      pending.push({ tagName, version, xpiName });
    }
  }
  return pending;
}

/**
 * AMO バージョン一覧から指定バージョンの承認・署名済み unlisted XPI 情報を取得する
 */
export function findSignedAmoVersion(
  amoVersions: AmoVersionLike[],
  targetVersion: string,
): SignedAmoVersionResult {
  const match = (amoVersions || []).find(
    (entry) => entry?.channel === "unlisted" && entry?.version === targetVersion,
  );
  if (!match) {
    return { approved: false, status: "not_found", url: "" };
  }
  const status = String(match.file?.status || "unknown");
  const url = String(match.file?.url || "");
  const approved = status === "public" && url.toLowerCase().endsWith(".xpi");
  return { approved, status, url };
}

/**
 * ZIP/XPI のマジックバイト (PK) を検証する
 */
export function isValidZipArchiveBytes(bytes: Uint8Array | null | undefined): boolean {
  return Boolean(bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b);
}

async function runCommand(cmd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn([cmd, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${stderr.trim() || `exit ${exitCode}`}`);
  }
  return stdout;
}

async function runGhJson<T>(args: string[]): Promise<T> {
  const stdout = await runCommand("gh", args);
  return JSON.parse(stdout) as T;
}

async function defaultUploadReleaseAsset(
  tagName: string,
  filePath: string,
  repo: string,
): Promise<void> {
  const args = ["release", "upload", tagName, filePath, "--clobber"];
  if (repo) {
    args.push("-R", repo);
  }
  await runCommand("gh", args);
}

/**
 * 未回収の署名済み XPI を確認し、承認済みであればダウンロードして GitHub Release へ添付する
 */
export async function collectSignedXpis(options: CollectSignedXpisOptions): Promise<{
  checked: number;
  uploaded: string[];
  statuses: Array<PendingXpiRelease & SignedAmoVersionResult>;
}> {
  const {
    repo,
    addonId,
    amoIssuer,
    amoSecret,
    fetchImpl = globalThis.fetch.bind(globalThis),
    listReleases = () =>
      runGhJson<GitHubReleaseLike[]>(["api", `repos/${repo}/releases?per_page=20`]),
    uploadAsset = defaultUploadReleaseAsset,
    makeTempDir = (prefix) => mkdtemp(join(tmpdir(), prefix)),
    writeFileImpl = async (path, data) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    },
    removePath = (path) => rm(path, { recursive: true, force: true }),
    logger = console,
  } = options;

  const releases = await listReleases();
  const pending = findPendingXpiReleases(releases);
  if (pending.length === 0) {
    logger.log("[collect-xpi] No releases missing .xpi assets.");
    return { checked: 0, uploaded: [], statuses: [] };
  }

  if (!amoIssuer || !amoSecret) {
    logger.log("[collect-xpi] AMO_JWT_ISSUER / AMO_JWT_SECRET are not configured; skipping.");
    return { checked: pending.length, uploaded: [], statuses: [] };
  }

  const listJwt = await createAmoJwt(amoIssuer, amoSecret);
  const versionsUrl = `${AMO_API_BASE}/addons/addon/${encodeURIComponent(addonId)}/versions/?filter=all_with_unlisted`;
  const res = await fetchImpl(versionsUrl, {
    headers: { Authorization: `JWT ${listJwt}` },
  });
  if (!res.ok) {
    throw new Error(`AMO versions API failed: HTTP ${res.status}`);
  }
  const payload = (await res.json()) as { results?: AmoVersionLike[] };
  const amoVersions = Array.isArray(payload?.results) ? payload.results : [];

  const uploaded: string[] = [];
  const statuses: Array<PendingXpiRelease & SignedAmoVersionResult> = [];
  for (const item of pending) {
    const state = findSignedAmoVersion(amoVersions, item.version);
    statuses.push({ ...item, ...state });
    if (!state.approved) {
      logger.log(
        `[collect-xpi] ${item.tagName} (${item.version}) is not approved yet (status: ${state.status}).`,
      );
      continue;
    }

    const dlJwt = await createAmoJwt(amoIssuer, amoSecret);
    const dlRes = await fetchImpl(state.url, {
      headers: { Authorization: `JWT ${dlJwt}` },
    });
    if (!dlRes.ok) {
      throw new Error(`Failed to download signed XPI for ${item.tagName}: HTTP ${dlRes.status}`);
    }
    const bytes = new Uint8Array(await dlRes.arrayBuffer());
    if (!isValidZipArchiveBytes(bytes)) {
      throw new Error(`Downloaded file for ${item.tagName} is not a valid XPI/ZIP archive.`);
    }

    const tmpDir = await makeTempDir("collect-xpi-");
    try {
      const outPath = join(tmpDir, item.xpiName);
      await writeFileImpl(outPath, bytes);
      await uploadAsset(item.tagName, outPath, repo);
      logger.log(
        `[collect-xpi] Uploaded ${item.xpiName} (${bytes.length} bytes) to ${item.tagName}.`,
      );
      uploaded.push(item.xpiName);
    } finally {
      await removePath(tmpDir).catch(() => {});
    }
  }

  return { checked: pending.length, uploaded, statuses };
}

async function loadDotEnvFallback(): Promise<Record<string, string>> {
  try {
    const text = await readFile(".env", "utf8");
    const env: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const idx = trimmed.indexOf("=");
      env[trimmed.slice(0, idx).trim()] = trimmed
        .slice(idx + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
    return env;
  } catch {
    return {};
  }
}

if (import.meta.main) {
  const manifest = JSON.parse(await readFile("src/manifest.json", "utf8")) as {
    browser_specific_settings?: { gecko?: { id?: string } };
  };
  const addonId = manifest?.browser_specific_settings?.gecko?.id;
  if (!addonId) {
    throw new Error("Missing browser_specific_settings.gecko.id in src/manifest.json");
  }

  const dotEnv = await loadDotEnvFallback();
  const amoIssuer = process.env.AMO_JWT_ISSUER || dotEnv.AMO_JWT_ISSUER || "";
  const amoSecret = process.env.AMO_JWT_SECRET || dotEnv.AMO_JWT_SECRET || "";
  let repo = process.env.GITHUB_REPOSITORY || "";
  if (!repo) {
    try {
      const remoteUrl = (await runCommand("git", ["remote", "get-url", "origin"])).trim();
      const match = remoteUrl.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/);
      if (match?.[1]) repo = match[1];
    } catch {
      // Fall through to missing repo error
    }
  }
  if (!repo) {
    throw new Error("Could not determine GitHub repository (set GITHUB_REPOSITORY).");
  }

  await collectSignedXpis({ repo, addonId, amoIssuer, amoSecret });
}
