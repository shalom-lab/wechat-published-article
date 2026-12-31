import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const root = mkdtempSync(join(tmpdir(), "wpa-ui-"));
const screenshots = ".output/preview";
mkdirSync(screenshots, { recursive: true });
execFileSync("tar", ["-xf", ".output/wechat-published-article-" + version + "-chrome.zip", "-C", root]);
const context = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROMIUM_PATH, channel: "chromium", headless: true,
  viewport: { width: 368, height: 704 }, deviceScaleFactor: 1.5, locale: "zh-CN",
  args: ["--disable-lcd-text","--disable-extensions-except=" + root, "--load-extension=" + root],
});
const errors = [];
let pg;
try {
  context.setDefaultTimeout(12000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const url = new URL("sidepanel.html", worker.url()).href;
  const open = async () => {
    pg = await context.newPage();
    pg.on("pageerror", e => errors.push(e.message));
    await pg.goto(url);
  };
  const wait = (selector, state = "visible") => pg.locator(selector).waitFor({state});
  const click = selector => pg.locator(selector).click();
  const shot = async name => {
    await wait("#toast", "hidden");
    await pg.mouse.move(1,1);
    await pg.screenshot({ path: screenshots + "/" + name + ".png", animations: "disabled", fullPage: true });
  };
  const fit = async width => {
    await pg.setViewportSize({ width, height: 704 });
    const size = await pg.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    assert.ok(size[0] <= width, "overflow " + width + " -> " + size);
    console.log("viewport", width, "content", size);
  };
  let alias = "epi-stats";
  let count = 305;
  let failure = false;
  let delay = 0;
  await context.route("https://mp.weixin.qq.com/**", async route => {
    const req = new URL(route.request().url());
    let body = "测试后台";
    if (req.pathname.endsWith("settingpage")) {
      body = '<div class="weui-desktop-setting__item"><span class="weui-desktop-setting__item__label">名称</span><span class="weui-desktop-setting__item__info">' +
        (alias === "epi-stats" ? "R语言与可视化" : "另一个公众号") + '</span></div><span class="js_setting_alias">' + alias + '</span>';
    } else if (req.pathname.endsWith("appmsgpublish")) {
      if (failure) return route.fulfill({status: 503, body:"测试"});
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const begin = Number(req.searchParams.get("begin"));
      const publish_list = Array.from({length: Math.min(count-begin,20)}, (_,i) => {
        const n = count - begin - i;
        return { publish_type:1, publish_info:{ msgid:n, sent_info:{time:1700000000 + n},
          appmsg_info:[{content_url:"https://mp.weixin.qq.com/s/test"+n, title:"文章"+n+(count===308 && [295,301].includes(n)?"改":""), item_show_type:0}] } };
      });
      body = "publish_page = " + JSON.stringify({total_count:count, publish_count:count, masssend_count:0, publish_list}) + ";";
    }
    await route.fulfill({status:200,contentType:"text/html; charset=utf-8",body});
  });
  await context.route("https://api.github.com/**", route => route.fulfill({
    status: route.request().headers().authorization === "Bearer invalid" ? 403 : 200,
    json: { message:"访问令牌无效，请检查后重试" },
  }));
  await worker.evaluate(() => {
    self.calls = [];
    const files = {};
    self.fetch = async (url, opts) => {
      if (url.includes("/contents/")) return new Response(files["accounts/epi-stats/catalog.json"].object.text);
      if (url !== "https://api.github.com/graphql") throw Error("unexpected endpoint");
      const { variables } = JSON.parse(opts.body);
      if (variables.input) {
        self.calls.push("commit");
        for (const { path, contents } of variables.input.fileChanges.additions) {
          const raw = Uint8Array.from(atob(contents), c => c.charCodeAt(0));
          const blob = new Blob(["blob " + raw.length + "\0", raw]);
          const hash = await crypto.subtle.digest("SHA-1",await blob.arrayBuffer());
          const oid = [...new Uint8Array(hash)].map(v=>v.toString(16).padStart(2,"0")).join("");
          files[path] = { oid, object: {text: new TextDecoder().decode(raw)} };
        }
        return Response.json({data:{createCommitOnBranch:{commit:{oid:"next"}}}});
      }
      self.calls.push("snapshot");
      const {json,csv,meta}=variables;
      const target={oid:"head",catalog:files[json]||null,csv:files[csv]||null,meta:files[meta]||null,index:files["index.json"]||null};
      return Response.json({data:{repository:{defaultBranchRef:{name:"main",target}}}});
    };
  });
  await open();
  await wait("#connect");
  const sizes = await pg.evaluate(async () => {
    const manifest = chrome.runtime.getManifest();
    await document.querySelector("#logo").decode();
    return Promise.all(Object.entries(manifest.action.default_icon).map(async ([size, path]) => {
      const img = new Image();
      img.src = chrome.runtime.getURL(path);
      await img.decode();
      if (manifest.icons[size] !== path || img.naturalWidth !== +size || img.naturalHeight !== +size) {
        throw Error("图标尺寸或路径错误 " + size);
      }
      return Number(size);
    }));
  });
  assert.deepEqual(sizes, [16, 32, 48, 128]);
  await shot("welcome");
  await pg.setViewportSize({width:280,height:570});
  assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= 280));
  await click("#connect");
  assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= 280));
  await fit(368);
  await pg.fill("#repo","shalom-lab/wechat-mp-articles");
  await pg.fill("#token","invalid");
  await click("#btn-save");
  await wait("#byok-status");
  await pg.fill("#token","example-test-placeholder");
  await click("#reveal");
  assert.equal(await pg.getAttribute("#token","type"), "text");
  await click("#reveal");
  await click("#btn-save");
  await wait("#repo-link");
  await wait("#open-mp");
  const mp = await context.newPage();
  await mp.goto("https://mp.weixin.qq.com/home?token=test-demo");
  await pg.bringToFront();
  await wait("#mp-status.ok");
  await wait("#btn-sync");
  await shot("ready");
  await click("#tab-settings");
  await shot("settings");
  await click("#tab-sync");
  await click("#btn-sync");
  await pg.keyboard.press("Escape");
  await wait("#dialog-root","hidden");
  assert.deepEqual(await worker.evaluate(()=>self.calls),[]);
  const start = async selector => { await click(selector); await click("#dialog-ok"); };
  await start("#btn-full");
  await wait("#metrics");
  assert.equal(await pg.textContent("#total"),"305");
  count = 308;
  await start("#btn-sync");
  await pg.waitForFunction(() => document.querySelector("#total").textContent === "308");
  await wait("#metrics");
  assert.equal(await pg.textContent("#added"),"+3");
  assert.equal(await pg.textContent("#updated"),"2");
  assert.equal(await pg.locator("#links a").count(),4);
  await shot("sync");
  await click("summary");
  await shot("log");
  await click("summary");
  for (const w of [280,300,320,360,400,480]) {
    await fit(w);
    if (w === 320) await shot("narrow");
  }
  await pg.setViewportSize({width:320,height:650});
  assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= 320));
  await shot("compact");
  await fit(368);
  await click("#btn-full");
  await shot("confirm");
  await click("#dialog-cancel");
  await pg.reload();
  await wait("#metrics");
  await wait("#mp-status.ok");
  assert.equal(await pg.textContent("#added"),"+3");
  console.log("initial, settings, full and incremental sync, saved summary, cancel passed");
  delay = 1400;
  await start("#btn-sync");
  await wait("#btn-sync:disabled");
  await pg.close();
  await open();
  await wait("#metrics");
  await wait("#btn-sync:enabled");
  assert.equal(await pg.textContent("#result"),"已是最新");
  assert.deepEqual(await worker.evaluate(()=>self.calls),["snapshot","commit","snapshot","commit","snapshot"]);
  console.log("reopen during sync passed");
  delay = 0;
  failure = true;
  await start("#btn-sync");
  await wait("#progress.error");
  await wait("#history[open]");
  assert.match(await pg.textContent("#progress"),/稍后重试/);
  await shot("failure");
  failure = false;
  await wait("#mp-status.ok");
  await click("#btn-sync");
  alias = "different";
  await click("#dialog-ok");
  await pg.waitForFunction(() => document.querySelector("#progress").textContent.includes("切换"));
  await pg.waitForFunction(() => document.querySelector("#account-name").textContent === "另一个公众号");
  await wait("#metrics","hidden");
  assert.equal(await worker.evaluate(()=>self.calls.filter(c=>c==="commit").length),2);
  await click("#btn-clear-log");
  await click("#dialog-cancel");
  await wait("#history");
  await click("#btn-clear-log");
  await click("#dialog-ok");
  await wait("#history","hidden");
  await click("#tab-settings");
  await click("#btn-clear");
  await click("#dialog-ok");
  await wait("#repo-link","hidden");
  assert.equal(await pg.inputValue("#token"),"");
  assert.equal(await pg.evaluate(()=>localStorage.getItem("gh-wpa-token")),null);
  assert.equal(await worker.evaluate(async()=>Object.keys(await chrome.storage.local.get()).length),0);
  assert.ok(mp.url().includes("/home?"));
  await click("#tab-sync");
  await mp.goto("about:blank");
  await pg.waitForFunction(() => document.querySelector("#mp-status").textContent === "后台未打开");
  await pg.evaluate(() => {
    localStorage.setItem("wpa-last-log","原有日志");
    localStorage.setItem("wpa-last-summary",JSON.stringify({repo:"test/demo",mode:"full",total:10,account:{
      id:"demo",nickname:"升级测试",token:"secret",href:"private"
    },urls:{catalogJson:"https://github.com/test/demo"}}));
  });
  await pg.reload();
  await wait("#history");
  const migrated = await worker.evaluate(async () => (await chrome.storage.local.get("wpa-last-record"))["wpa-last-record"]);
  assert.equal(migrated.log,"原有日志");
  assert.equal(migrated.summary.total,10);
  assert.ok(!("token" in migrated.summary.account || "href" in migrated.summary.account));
  console.log("failure, account change, clearing passed",errors);
  assert.deepEqual(errors,[]);
} catch (e) {
  console.error(errors,await pg?.locator("body").innerText({timeout:1500}).catch(()=>null));
  throw e;
} finally {
  await context.close();
  rmSync(root,{recursive:true,force:true});
}
