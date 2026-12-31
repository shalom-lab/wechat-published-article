import { syncPublishCatalog } from "../utils/sync";
import { RECORD_KEY, type Mode, type SyncRecord } from "../utils/sync-record";

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  });

  // 快捷键与所有侧栏共享同一次任务。关闭侧栏也不会丢失最终日志。
  let current: SyncRecord | undefined;
  let task: Promise<SyncRecord> | undefined;
  function runSync(mode: Mode, expectedAccount?: string) {
    if (task) return task;
    task = executeSync(mode, expectedAccount).finally(() => {
      current = undefined;
      task = undefined;
    });
    return task;
  }

  async function executeSync(mode: Mode, expectedAccount?: string) {
    const record: SyncRecord = { mode, log: "" };
    current = record;
    function append(message: string) {
      record.log += `[${new Date().toLocaleTimeString()}] ${message}\n`;
    }
    function progress(message: string) {
      append(message);
      browser.runtime.sendMessage({ type: "wpa:progress", record }).catch(() => {});
    }
    progress(mode === "full" ? "开始全量刷新…" : "开始增量同步…");
    try {
      record.summary = await syncPublishCatalog({ mode, expectedAccount, onProgress: progress });
      record.finishedAt = Date.now();
    } catch (err) {
      record.error = err instanceof Error ? err.message : String(err);
      append("失败：" + record.error);
    }
    try {
      await browser.storage.local.set({ [RECORD_KEY]: record });
    } catch {
      append("无法保存本机同步记录");
    }
    browser.runtime.sendMessage({ type: "wpa:finished", record }).catch(() => {});
    return record;
  }

  browser.commands.onCommand.addListener(async command => {
    if (command !== "sync-publish-catalog") return;
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab?.windowId != null) await browser.sidePanel.open({ windowId: tab.windowId });
    } catch { /* 仍可在后台同步 */ }
    await runSync("incremental");
  });

  browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    const m = msg as { type?: string; mode?: string; expectedAccount?: string };
    if (m?.type === "wpa:current") {
      sendResponse(current ?? null);
    } else if (m?.type === "wpa:sync") {
      runSync(m.mode === "full" ? "full" : "incremental", m.expectedAccount).then(sendResponse);
      return true;
    }
    return undefined;
  });
});
