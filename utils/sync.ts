import { readByok } from "./byok.ts";
import {
  accountDir,
  blobOid,
  cacheCatalog,
  commitFiles,
  initializeRepo,
  readCatalog,
  readSnapshot,
} from "./github.ts";
import { assertSameAccount, mergeCatalog, sameFields } from "./merge.ts";
import {
  DETECT_ACCOUNT_SOURCE,
  SCRAPE_SOURCE,
  articleKey,
  toCsv,
  type AccountInfo,
  type ScrapeResult,
} from "./scrape.ts";

export async function findMpTab() {
  const [focused] = await browser.tabs.query({
    active: true,
    currentWindow: true,
    url: ["https://mp.weixin.qq.com/*"],
  });
  if (focused) return focused;
  const tabs = await browser.tabs.query({
    url: ["https://mp.weixin.qq.com/*"],
  });
  return tabs[0] || null;
}

function extractTokenFromTab(tab: { url?: string }) {
  const m = String(tab.url || "").match(/[?&]token=([^&]+)/);
  return m ? decodeURIComponent(m[1]!) : "";
}

export async function detectAccount(tabId: number, retries = 3): Promise<AccountInfo> {
  let lastError = "无法识别当前公众号";
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const [injected] = await browser.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: async (code: string) => {
          const fn = (0, eval)(`(${code})`) as () => Promise<AccountInfo>;
          return await fn();
        },
        args: [DETECT_ACCOUNT_SOURCE],
      });
      const result = injected?.result as AccountInfo | undefined;
      if (!result?.id || !result.alias || !result.nickname) {
        throw new Error("设置页未解析到完整的「公众号ID + 名称」");
      }
      return result;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw new Error(`${lastError}。请确认已登录后台后重试。`);
}

async function runInPage(
  tabId: number,
  source: string,
  args: Record<string, unknown>,
) {
  const [injected] = await browser.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: async (code: string, opts: Record<string, unknown>) => {
      const fn = (0, eval)(`(${code})`) as (
        o: Record<string, unknown>,
      ) => Promise<ScrapeResult>;
      try {
        return await fn(opts);
      } catch (err) {
        return { error: err instanceof Error ? err.message : "读取发表记录失败，请重试" };
      }
    },
    args: [source, args],
  });
  const result = injected?.result as ScrapeResult | { error: string } | undefined;
  if (result && "error" in result) throw new Error(result.error);
  return result;
}

export type SyncSummary = {
  ok: true;
  mode: string;
  account: Omit<AccountInfo, "token" | "href">;
  committed: boolean;
  added: number;
  updated: number;
  total: number;
  stoppedEarly: boolean;
  pages: number;
  paths: { catalogPath: string; csvPath: string; metaPath: string };
  urls: {
    catalogJson: string;
    catalogCsv: string;
    metaJson: string;
    accountDir: string;
  };
  repo: string;
};

function githubBlobUrl(repo: string, path: string, branch: string) {
  return `https://github.com/${repo}/blob/${branch}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

function githubTreeUrl(repo: string, path: string, branch: string) {
  return `https://github.com/${repo}/tree/${branch}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

export async function syncPublishCatalog(options: {
  mode?: "incremental" | "full";
  expectedAccount?: string;
  onProgress?: (msg: string) => void;
} = {}): Promise<SyncSummary> {
  const mode = options.mode === "full" ? "full" : "incremental";
  const log = options.onProgress || (() => {});

  const { repo, token: ghToken } = await readByok();
  if (!repo || !ghToken) {
    throw new Error("请先在侧栏「设置」填写 GitHub 仓库和 Token（BYOK）");
  }

  log("查找公众号后台标签页…");
  const tab = await findMpTab();
  if (!tab?.id) throw new Error("请先打开并登录 https://mp.weixin.qq.com");

  log("从设置页读取「公众号ID + 名称」…");
  const account = await detectAccount(tab.id);
  if (options.expectedAccount && account.id !== options.expectedAccount) {
    throw new Error("公众号已切换，请核对账号后重新同步");
  }
  log(
    `当前账号：${account.nickname} · 公众号ID=${account.alias}` +
      (account.raw_id ? ` · 原始ID=${account.raw_id}` : "") +
      ` · 目录=accounts/${account.id}/`,
  );

  const mpToken = account.token || extractTokenFromTab(tab);
  if (!mpToken) {
    throw new Error("缺少后台 token，请打开任意带 token 的公众号后台页");
  }

  const dir = accountDir(account.id);
  const catalogPath = `${dir}/catalog.json`;
  const csvPath = `${dir}/catalog.csv`;
  const metaPath = `${dir}/meta.json`;

  log(`核对仓库目录：${catalogPath}`);
  let snapshot = await readSnapshot(repo, ghToken, dir);
  const existing = snapshot?.catalog
    ? await readCatalog(repo, ghToken, catalogPath, snapshot.oid, snapshot.catalog.oid)
    : null;
  assertSameAccount(existing, account);

  const knownKeys =
    mode === "full" ? [] : (existing?.articles || []).map((a) => articleKey(a));

  log(
    mode === "full"
      ? "全量抓取发表记录…"
      : `增量抓取（已有 ${knownKeys.length} 条）…`,
  );
  const scraped = await runInPage(tab.id, SCRAPE_SOURCE, {
    mode,
    knownKeys,
    count: 20,
    delayMs: 100,
    token: mpToken,
  });
  if (!scraped || !Array.isArray(scraped.articles)) {
    throw new Error("未能读取发表记录，请刷新公众号后台后重试");
  }

  const { catalog, added, updated } = mergeCatalog(existing, scraped, account);
  if (!snapshot) {
    await initializeRepo(repo, ghToken);
    snapshot = await readSnapshot(repo, ghToken, dir);
    if (!snapshot || snapshot.catalog) throw new Error("仓库初始化后状态已变，请重新同步");
  }
  const { branch, index } = snapshot;
  const meta = {
    ...catalog.account,
    identity_source: account.source,
    updatedAt: catalog.updated_at,
    article_count: catalog.article_count,
    short_url_count: catalog.short_url_count,
    deleted_count: catalog.deleted_count,
    last_scrape: catalog.scrape,
  };
  const previous = index.accounts.find(row => row.id === account.id);
  const entry = {
    ...previous,
    id: account.id,
    nickname: account.nickname,
    fakeid: catalog.account.raw_id,
    updatedAt: catalog.updated_at,
    article_count: catalog.article_count,
  };

  const files: Record<string, string> = {};
  if (catalog !== existing) files[catalogPath] = jsonText(catalog);

  // 即使文章未变，也检查并修复上次中断留下的副本和索引。
  const csv = toCsv(catalog.articles);
  const metaJson = jsonText(meta);
  const [csvOid, metaOid] = await Promise.all([blobOid(csv), blobOid(metaJson)]);
  if (snapshot.csv?.oid !== csvOid) files[csvPath] = csv;
  if (snapshot.meta?.oid !== metaOid) files[metaPath] = metaJson;
  if (!previous || !sameFields(previous, entry)) {
    const accounts = index.accounts.filter(row => row.id !== account.id);
    accounts.push(entry);
    accounts.sort((a, b) => (a.nickname || a.id).localeCompare(b.nickname || b.id, "zh"));
    files["index.json"] = jsonText({ ...index, updatedAt: new Date().toISOString(), accounts });
  }

  const committed = Object.keys(files).length > 0;
  if (committed) {
    log(`正在提交 ${Object.keys(files).length} 个文件…`);
    await commitFiles(repo, ghToken, branch, snapshot.oid,
      `chore(wpa): sync ${account.alias} (+${added}, ~${updated})`, files);
    const json = files[catalogPath];
    if (json) await cacheCatalog(await blobOid(json), json);
  }

  const urls = {
    catalogJson: githubBlobUrl(repo, catalogPath, branch),
    catalogCsv: githubBlobUrl(repo, csvPath, branch),
    metaJson: githubBlobUrl(repo, metaPath, branch),
    accountDir: githubTreeUrl(repo, dir, branch),
  };

  const summary: SyncSummary = {
    ok: true,
    mode,
    account: { ...catalog.account, source: account.source },
    committed,
    added,
    updated,
    total: catalog.article_count,
    stoppedEarly: scraped.stoppedEarly,
    pages: scraped.pages,
    paths: { catalogPath, csvPath, metaPath },
    urls,
    repo,
  };
  log(
    (committed ? `已提交：新增 ${added}，更新 ${updated}` : "目录已是最新，未提交") +
      `，合计 ${catalog.article_count} 篇（检查 ${scraped.pages} 页）`,
  );
  return summary;
}

function jsonText(data: unknown) {
  return JSON.stringify(data, null, 2) + "\n";
}
