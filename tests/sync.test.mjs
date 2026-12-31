import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { syncPublishCatalog } from "../utils/sync.ts";
import { SCRAPE_SOURCE } from "../utils/scrape.ts";

const account = { id: "demo", alias: "demo", nickname: "测试", raw_id: "gh_demo" };
const article = {
  content_url: "https://mp.weixin.qq.com/s/abc", title: "测试 🌱", urlKind: "short",
  item_show_type: 0, content_type_label: "图文", cover: null, author: null, digest: null,
};
const dir = "accounts/demo/";
const json = dir + "catalog.json";
const csv = dir + "catalog.csv";
const meta = dir + "meta.json";

function mock(t) {
  const calls = [], files = {}, cache = {};
  const state = { calls, files, articles: [article], account, cache };
  const browser = {
    storage: {
      local: { get: async () => ({ "gh-wpa-repo": "test/repo", "gh-wpa-token": "test" }) },
      session: { get: async () => cache, set: async data => Object.assign(cache, data) },
    },
    tabs: { query: async () => [{ id: 1, url: "https://mp.weixin.qq.com/home?token=test" }] },
    scripting: {
      executeScript: async ({ args: [, opts] }) => [{
        result: !opts ? { ...state.account, token: "test", href: "private", source: "settingpage" } : {
          articles: state.articles, mode: opts.mode, fetched_at: new Date().toISOString(),
          pages: 1, stoppedEarly: opts.mode !== "full", meta: { total_count: state.articles.length },
        },
      }],
    },
  };
  globalThis.browser = browser;
  t.after(() => { delete globalThis.browser; });
  function entry(path) {
    const text = files[path];
    if (text == null) return null;
    const oid = createHash("sha1").update("blob " + Buffer.byteLength(text) + "\0" + text).digest("hex");
    return { oid };
  }
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.includes("/contents/index.json")) {
      calls.push("initialize");
      assert.ok(state.empty);
      files["index.json"] = Buffer.from(JSON.parse(opts.body).content, "base64").toString();
      state.empty = false;
      return Response.json({});
    }
    if (url.includes("/contents/")) {
      assert.ok(url.endsWith(json + "?ref=head"));
      calls.push("read");
      return new Response(files[json]);
    }
    const { query, variables } = JSON.parse(opts.body);
    if (query.startsWith("query")) {
      calls.push("snapshot");
      assert.equal(variables.json, json);
      const index = files["index.json"];
      const target = {
        oid: "head", catalog: entry(json), csv: entry(csv), meta: entry(meta),
        index: index ? { object: { text: index, isTruncated: false } } : null,
      };
      const repository = state.empty ? { isEmpty: true } : { defaultBranchRef: { name: "master", target } };
      return Response.json({ data: { repository } });
    }
    const { input } = variables;
    assert.equal(input.expectedHeadOid, "head");
    assert.equal(input.branch.branchName, "master");
    calls.push("commit");
    if (state.conflict) return Response.json({ errors: [{ message: "head changed" }] });
    state.written = input.fileChanges.additions.map(({ path, contents }) => {
      files[path] = Buffer.from(contents, "base64").toString();
      return path;
    });
    return Response.json({ data: { createCommitOnBranch: { commit: { oid: "next" } } } });
  });
  return state;
}

test("新建目录一次提交，重复检查只读版本，切换全量不改时间戳", async t => {
  const s = mock(t);
  s.files["index.json"] = JSON.stringify({ accounts: [{ id: "other", nickname: "其他" }] });
  const first = await syncPublishCatalog();
  assert.equal(first.added, 1);
  assert.match(first.urls.catalogCsv, /blob\/master/);
  assert.ok(!("token" in first.account || "href" in first.account));
  assert.deepEqual(s.written, [json, csv, meta, "index.json"]);
  assert.equal(JSON.parse(s.files["index.json"]).accounts.length, 2);
  assert.match(s.files[csv], /测试 🌱/);
  s.calls.length = 0;
  s.articles = [Object.fromEntries(Object.entries(article).reverse())];
  for (const mode of ["incremental", "full"]) {
    const summary = await syncPublishCatalog({ mode });
    assert.equal(summary.updated, 0);
    assert.equal(summary.committed, false);
  }
  assert.deepEqual(s.calls, ["snapshot", "snapshot"]);
});

test("空仓初始化、文章更名、删除、转私密和新发文", async t => {
  const s = mock(t);
  s.empty = true;
  await syncPublishCatalog();
  assert.deepEqual(s.calls, ["snapshot", "initialize", "snapshot", "commit"]);
  for (const change of [{ title: "更名" }, { is_deleted: true }, { private_type: 1 }]) {
    s.articles = [{ ...s.articles[0], ...change }];
    assert.equal((await syncPublishCatalog()).updated, 1);
    assert.deepEqual(JSON.parse(s.files[json]).articles[0], s.articles[0]);
  }
  s.articles.unshift({ ...article, content_url: article.content_url + "2" });
  const result = await syncPublishCatalog();
  assert.equal(result.added, 1);
  assert.equal(result.total, 2);
});

test("远端变动使缓存失效，账号不匹配拒绝写入", async t => {
  const s = mock(t);
  await syncPublishCatalog();
  s.files[json] = s.files[json].replace("gh_demo", "gh_wrong");
  s.calls.length = 0;
  await assert.rejects(syncPublishCatalog(), /防串台/);
  assert.deepEqual(s.calls, ["snapshot", "read"]);
});

test("文章没变化也会修复残缺副本，损坏的索引不覆盖", async t => {
  const s = mock(t);
  await syncPublishCatalog();
  delete s.files[csv];
  s.files[meta] = "{}";
  delete s.files["index.json"];
  await syncPublishCatalog();
  assert.deepEqual(s.written, [csv, meta, "index.json"]);
  s.files["index.json"] = "{}";
  await assert.rejects(syncPublishCatalog(), /账号列表/);
});

test("分支冲突不覆盖，不缓存未提交的内容", async t => {
  const s = mock(t);
  await syncPublishCatalog();
  const old = structuredClone(s.files);
  s.articles = [{ ...article, title: "新标题" }];
  s.conflict = true;
  await assert.rejects(syncPublishCatalog(), /head changed/);
  assert.deepEqual(s.files, old);
  s.conflict = false;
  assert.equal((await syncPublishCatalog()).updated, 1);
});

test("真实分页解析，增量遇整页已知早停，全量继续，切账号或异常空页停止", async t => {
  globalThis.location = new URL("https://mp.weixin.qq.com/home?token=test");
  t.after(() => { delete globalThis.location; });
  const scrape = (0, eval)("(" + SCRAPE_SOURCE + ")");
  let broken = false;
  t.mock.method(globalThis, "fetch", async url => {
    const begin = Number(new URL(url).searchParams.get("begin"));
    const item = { publish_type: 1, publish_info: { appmsg_info: [{
      title: "A &amp; B", content_url: article.content_url + begin, item_show_type: 0,
    }] } };
    const page = { total_count: 3, publish_list: broken ? [] : [item] };
    return new Response("publish_page = " + JSON.stringify(page) + ";");
  });
  const opts = { count: 1, delayMs: 1, knownKeys: ["url:" + article.content_url + "1"] };
  const partial = await scrape(opts);
  assert.equal(partial.pages, 2);
  assert.equal(partial.articles[0].title, "A & B");
  assert.equal((await scrape({ ...opts, mode: "full" })).pages, 3);
  await assert.rejects(scrape({ token: "other" }), /切换/);
  broken = true;
  await assert.rejects(scrape(), /不完整/);
});

test("列表位置变化不计入更新，仍保存新位置，标题修改计入更新", async t => {
  const s = mock(t);
  s.articles = [{ ...article, group_index: 0, position: 0 }];
  await syncPublishCatalog();
  s.articles = [{ ...article, group_index: 3, position: 1 }];
  assert.equal((await syncPublishCatalog()).updated, 0);
  assert.equal(JSON.parse(s.files[json]).articles[0].group_index, 3);
  s.articles = [{ ...article, group_index: 5, position: 1, title: "新标题" }];
  assert.equal((await syncPublishCatalog()).updated, 1);
});
