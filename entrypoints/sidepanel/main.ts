import "./style.css";
import { clearByok, readByok, saveByok, validRepo } from "../../utils/byok";
import { detectAccount, findMpTab, type SyncSummary } from "../../utils/sync";
import { RECORD_KEY, type Mode, type SyncRecord } from "../../utils/sync-record";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const btn = (id: string) => el<HTMLButtonElement>(id);
const repo = el<HTMLInputElement>("repo");
const token = el<HTMLInputElement>("token");
const historyPanel = el<HTMLDetailsElement>("history");
const dialog = el<HTMLDialogElement>("dialog-root");
const sync = btn("btn-sync");
const full = btn("btn-full");
const log = el("log");
const status = el("mp-status");

let savedRepo = "";
let savedToken = "";
let account: { id: string; nickname: string } | undefined;
let hasTab = false;
let busy = false;
let saving = false;
let record: SyncRecord | undefined;
let revision = 0;
let lookup = 0;
let lastTab = "";

const queue: string[] = [];
function toast(message: string) {
  queue.push(message);
  if (queue.length > 1) return;
  function next() {
    el("toast").hidden = !queue.length;
    if (!queue.length) return;
    el("toast").querySelector("span")!.textContent = queue[0]!;
    window.setTimeout(() => { queue.shift(); next(); }, 2300);
  }
  next();
}

function confirmAction(title: string, body: string, action: string, danger = false) {
  el("dialog-title").textContent = title;
  el("dialog-body").textContent = body;
  btn("dialog-ok").textContent = action;
  btn("dialog-ok").classList.toggle("danger", danger);
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise<boolean>(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === "yes");
  });
}
dialog.onclick = e => { if (e.target === dialog) dialog.close(); };

function link(id: string, href?: string, title = "") {
  const a = el<HTMLAnchorElement>(id);
  a.hidden = !href?.startsWith("https://github.com/");
  if (a.hidden) a.removeAttribute("href");
  else a.href = href!;
  a.title = title;
}

function repoLink(id: string, value: string) {
  link(id, validRepo(value) ? "https://github.com/" + value : "", "打开 " + value);
}

function showResult(summary: SyncSummary, time?: number) {
  const { total, added, updated, urls } = summary;
  el("total").textContent = total.toLocaleString();
  el("added").textContent = added ? "+" + added.toLocaleString() : "0";
  el("updated").textContent = updated.toLocaleString();
  el("result").textContent = busy ? "同步中" : summary.committed === false ? "已是最新" : "同步成功";
  const date = time ? new Date(time) : undefined;
  const label = summary.mode === "full" ? "全量刷新" : "增量同步";
  el("sync-time").textContent = date
    ? "上次同步 " + date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    : "上次" + label;
  el("sync-time").title = label + (date ? " · " + date.toLocaleString() : "");
  link("directory", urls.accountDir, "accounts/" + summary.account.id + "/");
  link("catalog", urls.catalogJson);
  link("csv", urls.catalogCsv);
  link("meta", urls.metaJson);
}

function render() {
  const summary = record?.summary;
  const sameRepo = summary && summary.repo === savedRepo;
  const visible = sameRepo && (!account || account.id === summary.account.id);
  const shown = account ?? (visible ? summary.account : undefined);
  const ready = !!savedRepo && hasTab;
  status.classList.toggle("ok", !!account);
  status.textContent = account ? "公众号已连接" : visible ? "上次同步的公众号"
    : hasTab ? "后台已打开" : "后台未打开";
  const name = el("account-name");
  name.textContent = shown?.nickname || (ready ? "准备同步" : "同步公众号文章");
  name.title = name.textContent;
  const id = el("account-id");
  id.textContent = shown?.id || (ready ? "同步时核对公众号身份" : "将发表记录保存至 GitHub");
  id.title = id.textContent;
  el("metrics").hidden = !visible;
  el("links").hidden = !visible;
  if (visible) showResult(summary, record?.finishedAt);

  el("setup").hidden = ready || busy;
  el("actions").hidden = !ready && !busy;
  for (const [key, done, text] of [
    ["connect", !!savedRepo, "已连接"],
    ["open-mp", hasTab, account ? "已登录" : "已打开"],
  ] as const) {
    el(key).classList.toggle("done", done);
    el(key).querySelector("span")!.textContent = done ? text : "";
  }
  sync.disabled = full.disabled = btn("btn-clear-log").disabled = busy;
  btn("btn-save").disabled = btn("btn-clear").disabled = busy || saving;
  sync.querySelector("span")!.textContent = busy ? (record?.mode === "full" ? "刷新中…" : "同步中…") : "增量同步";
  el("shortcut").hidden = !ready || !shortcut;
  historyPanel.hidden = !record?.log;
  const progress = el("progress");
  progress.hidden = !record?.error;
  progress.classList.toggle("error", !!record?.error);
  progress.textContent = record?.error ?? "";
  el("log-state").textContent = busy ? "进行中" : record?.error ? "同步失败"
    : record?.summary ? (record.mode === "full" ? "全量" : "增量") + " · " + record.summary.pages + " 页" : "";
  el("log-state").classList.toggle("error", !!record?.error);
  if (log.textContent !== (record?.log ?? "")) {
    log.textContent = record?.log ?? "";
    if (historyPanel.open) log.scrollTop = log.scrollHeight;
  }
}

// 切换标签时只在后台页面发生变化后读取一次账号。正式同步会再次校验身份。
async function refreshAccount(force = false) {
  const tab = await findMpTab().catch(() => null);
  const key = tab?.id ? tab.id + ":" + tab.url : "";
  if (!force && key === lastTab && hasTab === !!tab?.id) return;
  const request = ++lookup;
  lastTab = key;
  hasTab = !!tab?.id;
  account = undefined;
  render();
  if (!tab?.id || !savedRepo) return;
  if (busy) { lastTab = ""; return; }
  const info = await detectAccount(tab.id, 1).catch(() => null);
  if (request !== lookup || busy) return;
  if (info) account = { id: info.id, nickname: info.nickname };
  render();
}

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    if (!document.hidden) void refreshAccount();
  }, 160);
}
browser.tabs.onActivated.addListener(scheduleRefresh);
browser.tabs.onRemoved.addListener(scheduleRefresh);
browser.tabs.onUpdated.addListener((_id, change, tab) => {
  if ((change.url || change.status === "complete") && (tab.url?.startsWith("https://mp.weixin.qq.com/") || lastTab.startsWith(_id + ":"))) {
    lastTab = "";
    scheduleRefresh();
  }
});
document.addEventListener("visibilitychange", scheduleRefresh);
window.addEventListener("focus", scheduleRefresh);

function displayRecord(next: SyncRecord | undefined, running: boolean) {
  ++revision;
  if (running && !busy) historyPanel.open = false;
  busy = running;
  record = running && next && record?.summary
    ? { ...next, summary: record.summary, finishedAt: record.finishedAt }
    : next;
  if (next?.error) historyPanel.open = true;
  render();
}

browser.runtime.onMessage.addListener(msg => {
  const m = msg as { type?: string; record?: SyncRecord };
  if (m?.type === "wpa:progress") displayRecord(m.record, true);
  if (m?.type === "wpa:finished" && m.record) {
    const { summary } = m.record;
    if (summary) {
      account = summary.account;
      toast(summary.committed ? "同步完成 · 共 " + summary.total + " 篇" : "目录已是最新");
    }
    displayRecord(m.record, false);
    void refreshAccount(!!m.record.error);
  }
});

async function start(mode: Mode) {
  if (busy || dialog.open) return;
  const all = mode === "full";
  const expectedAccount = account?.id;
  const source = account ? "「" + account.nickname + "」" : "当前公众号";
  const ok = await confirmAction(all ? "全量刷新？" : "增量同步？",
    (all ? "重新检查" + source + "的全部发表记录，可能需要较长时间。" : "检查" + source + "的最新发表记录。") +
    "\n保存到 " + savedRepo, all ? "开始刷新" : "开始同步");
  if (!ok || busy) return;
  sync.disabled = full.disabled = true;
  try {
    const before = revision;
    const response = await browser.runtime.sendMessage({ type: "wpa:sync", mode, expectedAccount }) as SyncRecord;
    if (!response) throw new Error("后台未响应，请重试");
    if (revision === before || busy) displayRecord(response, false);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    displayRecord({ mode, error, log: "同步失败：" + error }, false);
  }
}
sync.onclick = () => start("incremental");
full.onclick = () => start("full");

btn("btn-clear-log").onclick = async () => {
  if (!await confirmAction("清空同步记录？", "将清除本机的统计、日志和文件链接。GitHub 仓库中的文件会保留。", "清空", true) || busy) return;
  await browser.storage.local.remove(RECORD_KEY);
  displayRecord(undefined, false);
  toast("已清空同步记录");
};

function mask(hidden: boolean) {
  token.type = hidden ? "password" : "text";
  btn("reveal").title = hidden ? "显示令牌" : "隐藏令牌";
  btn("reveal").setAttribute("aria-label", btn("reveal").title);
  btn("reveal").setAttribute("aria-pressed", String(!hidden));
}

function settings(open: boolean) {
  if (open) {
    repo.value = repo.defaultValue;
    token.value = savedToken;
    repoLink("repo-github-link", repo.value);
    el("connected").hidden = !savedRepo;
  }
  el("view-sync").hidden = el("logo").hidden = btn("tab-settings").hidden = open;
  el("view-settings").hidden = btn("tab-sync").hidden = !open;
  document.querySelector("h1")!.textContent = open ? "连接设置" : "发表记录同步";
  el("byok-status").hidden = true;
  mask(true);
  window.scrollTo(0, 0);
}
btn("tab-settings").onclick = btn("connect").onclick = () => settings(true);
btn("tab-sync").onclick = () => settings(false);
btn("reveal").onclick = () => mask(token.type === "text");
repo.oninput = token.oninput = () => {
  repoLink("repo-github-link", repo.value.trim());
  el("connected").hidden = !savedRepo || repo.value !== repo.defaultValue || token.value !== savedToken;
  el("byok-status").hidden = true;
};

function configure(value: string, secret: string) {
  savedRepo = secret && validRepo(value) ? value : "";
  repo.value = repo.defaultValue = value;
  token.value = savedToken = secret;
  repoLink("repo-link", savedRepo);
  repoLink("repo-github-link", value);
  el("connected").hidden = btn("btn-clear").hidden = !savedRepo;
  void refreshAccount(true);
  render();
}

function settingsError(err: unknown) {
  const message = el("byok-status");
  message.textContent = err instanceof Error ? err.message : String(err);
  message.hidden = false;
}
el<HTMLFormElement>("settings-form").onsubmit = async event => {
  event.preventDefault();
  if (busy || saving) return;
  saving = true;
  el("byok-status").hidden = true;
  btn("btn-save").textContent = "正在验证…";
  repo.disabled = token.disabled = btn("tab-sync").disabled = true;
  render();
  try {
    const result = await saveByok({ repo: repo.value, token: token.value });
    configure(result.repo, result.token);
    settings(false);
    toast("GitHub 仓库已连接");
  } catch (err) {
    settingsError(err);
  } finally {
    saving = false;
    repo.disabled = token.disabled = btn("tab-sync").disabled = false;
    btn("btn-save").textContent = "验证并保存";
    render();
  }
};
btn("btn-clear").onclick = async () => {
  if (!await confirmAction("清除本机配置？", "将移除本机保存的仓库地址和访问令牌。GitHub 仓库中的文件会保留。", "清除", true) || busy) return;
  try {
    await clearByok();
    configure("", "");
    mask(true);
    el("byok-status").hidden = true;
    toast("已清除本机配置");
  } catch (err) {
    settingsError(err);
  }
};

let shortcut = "";
async function init() {
  const before = revision;
  const [config, stored, current, commands] = await Promise.all([
    readByok(), browser.storage.local.get(RECORD_KEY),
    browser.runtime.sendMessage({ type: "wpa:current" }).catch(() => null) as Promise<SyncRecord | null>,
    browser.commands.getAll(),
  ]);
  shortcut = commands.find(c => c.name === "sync-publish-catalog")?.shortcut || "";
  el("shortcut").querySelector("kbd")!.textContent = shortcut.replaceAll("+", " + ");
  configure(config.repo, config.token);
  const saved = stored[RECORD_KEY] as SyncRecord | undefined;
  const legacy = localStorage.getItem("wpa-last-summary");
  const legacyLog = localStorage.getItem("wpa-last-log");
  let previous = saved;
  if (!saved && (legacy || legacyLog)) {
    previous = { mode: "incremental", log: legacyLog ?? "" };
    try {
      const old: SyncSummary = JSON.parse(legacy ?? "null");
      if (old?.account && old.urls?.catalogJson && old.repo && Number.isFinite(old.total)) {
        const { id, alias, nickname, raw_id, source } = old.account;
        previous.summary = { ...old, account: { id, alias, nickname, raw_id, source }, updated: old.updated ?? 0 };
        previous.mode = old.mode === "full" ? "full" : "incremental";
      }
    } catch { /* 保留可读日志 */ }
    if (before === revision) await browser.storage.local.set({ [RECORD_KEY]: previous });
  }
  localStorage.removeItem("wpa-last-summary");
  localStorage.removeItem("wpa-last-log");
  if (revision === before) displayRecord(current ?? previous, !!current);
}
void init();
