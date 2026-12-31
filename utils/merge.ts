import {
  articleKey,
  type AccountInfo,
  type ArticleRow,
  type ScrapeResult,
} from "./scrape.ts";

export type Catalog = {
  updated_at: string;
  source: string;
  account: {
    id: string;
    alias: string;
    nickname: string;
    raw_id: string | null;
  };
  meta: ScrapeResult["meta"];
  scrape: {
    mode: string;
    stoppedEarly: boolean;
    pages: number;
    fetched_at: string;
  };
  article_count: number;
  short_url_count: number;
  deleted_count: number;
  articles: ArticleRow[];
};

// 字段均为标量。浏览器传回的属性顺序可能和 JSON 不同。
export function sameFields(a: object | null, b: object | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && Reflect.get(a, key) === Reflect.get(b, key));
}

export function assertSameAccount(
  existing: Catalog | null | undefined,
  account: AccountInfo,
) {
  if (!existing?.account) return;
  const prev = existing.account;
  if (!account.id || !account.alias) {
    throw new Error("当前账号缺少公众号ID，拒绝写入以免串台。");
  }
  if (prev.id && prev.id !== account.id) {
    throw new Error(
      `防串台：目录是「${prev.nickname}」(${prev.id})，当前是「${account.nickname}」(${account.id})。已停止。`,
    );
  }
  if (prev.alias && prev.alias !== account.alias) {
    throw new Error(
      `防串台：目录 alias=${prev.alias}，当前 alias=${account.alias}。已停止。`,
    );
  }
  if (prev.raw_id && account.raw_id && prev.raw_id !== account.raw_id) {
    throw new Error("防串台：公众号原始 ID 与仓库不一致，已停止同步。");
  }
}

export function mergeCatalog(
  existing: Catalog | null | undefined,
  scraped: ScrapeResult | null | undefined,
  account: AccountInfo,
) {
  if (!scraped || !Array.isArray(scraped.articles)) {
    throw new Error("抓取结果为空，请确认已打开发表记录且登录有效后重试");
  }
  assertSameAccount(existing, account);

  const prevArticles = Array.isArray(existing?.articles) ? existing!.articles : [];
  const map = new Map<string, ArticleRow>();
  for (const a of prevArticles) {
    map.set(articleKey(a), a);
  }

  let added = 0;
  let updated = 0;
  let moved = false;
  for (const raw of scraped.articles) {
    const row = { ...raw };
    const key = row._key || articleKey(row);
    delete row._key;
    if (!map.has(key)) {
      map.set(key, row);
      added += 1;
    } else {
      const old = map.get(key)!;
      const merged = {
        ...old,
        ...row,
        title: row.title || old.title,
        content_url:
          row.urlKind === "short" || !old.content_url
            ? row.content_url
            : old.content_url,
        cover: row.cover || old.cover || null,
        digest: row.digest || old.digest || null,
        author: row.author || old.author || null,
        item_show_type:
          row.item_show_type != null ? row.item_show_type : old.item_show_type ?? null,
        content_type_label:
          row.content_type_label || old.content_type_label || "",
      };
      if (!sameFields(old, merged)) {
        map.set(key, merged);
        // 新文章会把整页旧文章推到后面。仍保存位置，但不把位移算成内容修改。
        const { group_index, position, ...fields } = merged;
        const { group_index: oldGroup, position: oldPosition, ...oldFields } = old;
        if (group_index !== oldGroup || position !== oldPosition) moved = true;
        if (!sameFields(oldFields, fields)) updated += 1;
      }
    }
  }

  if (existing && !added && !updated && !moved && map.size === prevArticles.length &&
      existing.article_count === prevArticles.length &&
      existing.account.alias === account.alias && existing.account.nickname === account.nickname &&
      (!account.raw_id || existing.account.raw_id === account.raw_id) &&
      (!scraped.meta || sameFields(existing.meta, scraped.meta)) &&
      existing.short_url_count === prevArticles.filter(a => a.urlKind === "short").length &&
      existing.deleted_count === prevArticles.filter(a => a.is_deleted).length) {
    return { catalog: existing, added, updated };
  }

  const articles = [...map.values()].sort((a, b) => {
    const ta = String(a.publishedAt || "");
    const tb = String(b.publishedAt || "");
    if (ta !== tb) return tb.localeCompare(ta);
    return String(b.msgid || "").localeCompare(String(a.msgid || ""));
  });

  const catalog: Catalog = {
    updated_at: new Date().toISOString(),
    source: "mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list",
    account: {
      id: account.id,
      alias: account.alias,
      nickname: account.nickname,
      raw_id: account.raw_id ?? existing?.account.raw_id ?? null,
    },
    meta: scraped.meta || existing?.meta || null,
    scrape: {
      mode: scraped.mode,
      stoppedEarly: !!scraped.stoppedEarly,
      pages: scraped.pages,
      fetched_at: scraped.fetched_at,
    },
    article_count: articles.length,
    short_url_count: articles.filter((a) => a.urlKind === "short").length,
    deleted_count: articles.filter((a) => a.is_deleted).length,
    articles,
  };

  return { catalog, added, updated };
}
