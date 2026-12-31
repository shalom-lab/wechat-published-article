import type { Catalog } from "./merge.ts";

function headers(token: string) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export function accountDir(accountId: string) {
  return `accounts/${accountId}`;
}

export type IndexData = {
  updatedAt: string | null;
  accounts: Array<{
    id: string;
    nickname: string;
    fakeid?: string | null;
    updatedAt?: string;
    article_count?: number | null;
  }>;
};

type Entry = { oid: string } | null;
type Snapshot = {
  oid: string;
  catalog: Entry;
  csv: Entry;
  meta: Entry;
  index: { object: { text: string | null; isTruncated: boolean } } | null;
};

async function graphql<T>(token: string, query: string, variables: object): Promise<T> {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    headers: { ...headers(token), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json() as {
    data?: T;
    errors?: { message: string }[];
    message?: string;
  };
  if (!res.ok || body.errors?.length || !body.data) {
    throw new Error(body.errors?.[0]?.message || body.message || `GitHub 请求失败（${res.status}）`);
  }
  return body.data;
}

// 在同一提交下读取四个文件的版本，避免同步时混入其他人的更新。
export async function readSnapshot(repo: string, token: string, dir: string) {
  const [owner, name] = repo.split("/");
  const { repository } = await graphql<{
    repository: {
      isEmpty: boolean;
      defaultBranchRef: { name: string; target: Snapshot } | null;
    } | null;
  }>(token, `query Snapshot($owner: String!, $name: String!, $json: String!, $csv: String!, $meta: String!) {
    repository(owner: $owner, name: $name) {
      isEmpty
      defaultBranchRef {
        name
        target {
          oid
          ... on Commit {
            catalog: file(path: $json) { oid }
            csv: file(path: $csv) { oid }
            meta: file(path: $meta) { oid }
            index: file(path: "index.json") { object { ... on Blob { text isTruncated } } }
          }
        }
      }
    }
  }`, { owner, name, json: dir + "/catalog.json", csv: dir + "/catalog.csv", meta: dir + "/meta.json" });
  if (repository?.isEmpty) return null;
  const ref = repository?.defaultBranchRef;
  if (!ref?.target?.oid || !("catalog" in ref.target) || !("index" in ref.target)) {
    throw new Error("无法读取仓库默认分支，请检查仓库和访问权限");
  }
  const { index, ...head } = ref.target;
  if (index && (index.object?.isTruncated || !index.object?.text)) {
    throw new Error("无法完整读取 index.json，已停止同步");
  }
  const data: IndexData = index ? JSON.parse(index.object.text!) : { updatedAt: null, accounts: [] };
  if (!Array.isArray(data?.accounts)) throw new Error("index.json 缺少账号列表，已停止同步");
  return { ...head, branch: ref.name, index: data };
}

// 仅缓存本次浏览器会话最近一次目录。缓存不可用、超出配额或版本变化时按提交重读。
const CACHE_KEY = "wpa-catalog-v1";

export async function cacheCatalog(oid: string, text: string) {
  try {
    await browser.storage.session.set({ [CACHE_KEY]: { oid, text } });
  } catch { /* 缓存不影响同步结果 */ }
}

export async function readCatalog(
  repo: string, token: string, path: string, head: string, oid: string,
): Promise<Catalog> {
  let text: string | undefined;
  try {
    const cached = (await browser.storage.session.get(CACHE_KEY))[CACHE_KEY] as
      { oid: string; text: string } | undefined;
    if (cached?.oid === oid) text = cached.text;
  } catch { /* 未命中 */ }
  const cacheMiss = !text;
  if (!text) {
    const res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}?ref=${head}`, {
      signal: AbortSignal.timeout(30000),
      headers: { ...headers(token), Accept: "application/vnd.github.raw+json" },
    });
    if (!res.ok) throw new Error(`读取 ${path} 失败（${res.status}）`);
    text = await res.text();
  }
  const catalog: Catalog = JSON.parse(text);
  if (!catalog?.account?.id || !Array.isArray(catalog.articles)) {
    throw new Error("仓库文章目录不完整，已停止同步");
  }
  if (cacheMiss) await cacheCatalog(oid, text);
  return catalog;
}

// Git blob 的对象 ID 包含 UTF-8 字节长度，用来核对 CSV 和元信息，无需下载全文。
export async function blobOid(text: string) {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(text);
  const prefix = encoder.encode(`blob ${bytes.length}\0`);
  const blob = new Uint8Array(prefix.length + bytes.length);
  blob.set(prefix);
  blob.set(bytes, prefix.length);
  const digest = await crypto.subtle.digest("SHA-1", blob);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function encodeContent(text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}

// 空仓库还没有可提交的分支，先创建空索引。省略 sha 确保不会覆盖现有索引。
export async function initializeRepo(repo: string, token: string) {
  const res = await fetch(`https://api.github.com/repos/${repo}/contents/index.json`, {
    method: "PUT",
    signal: AbortSignal.timeout(30000),
    headers: { ...headers(token), "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "chore(wpa): initialize account index",
      content: encodeContent('{"updatedAt":null,"accounts":[]}\n'),
    }),
  });
  if (!res.ok) throw new Error(`初始化空仓库失败（${res.status}），请检查写入权限后重试`);
}

export async function commitFiles(
  repo: string, token: string, branch: string, head: string,
  headline: string, files: Record<string, string>,
) {
  const data = await graphql<{ createCommitOnBranch: { commit: { oid: string } } }>(
    token, `mutation Sync($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) { commit { oid } }
    }`, {
      input: {
        branch: { repositoryNameWithOwner: repo, branchName: branch },
        expectedHeadOid: head,
        message: { headline },
        fileChanges: {
          additions: Object.entries(files).map(([path, text]) => ({ path, contents: encodeContent(text) })),
        },
      },
    },
  );
  if (!data.createCommitOnBranch?.commit?.oid) throw new Error("未收到 GitHub 提交确认，请重新同步");
}
