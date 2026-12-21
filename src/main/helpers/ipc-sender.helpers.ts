import { BrowserWindow, IpcMainEvent } from "electron";
import log from "electron-log";
import path from "path";
import { fileURLToPath } from "url";
import { resolveHtmlPath } from "../util";

/**
 * Whether `url` is a page of the app's own renderer bundle: under the packaged `renderer/` folder
 * (file://) or, in development, on the dev server. That is where WindowManagerService loads every
 * window that gets the preload.
 */
export function isAppPageUrl(url: unknown, appRootUrl: string = resolveHtmlPath(""), platform: NodeJS.Platform = process.platform): boolean {
    if (typeof url !== "string") { return false; }

    let page: URL;
    let root: URL;
    try {
        page = new URL(url);
        root = new URL(appRootUrl);
    } catch {
        return false;
    }

    if (page.protocol !== root.protocol || page.host !== root.host) { return false; }

    if (page.protocol === "file:") {
        return isFileUrlUnder(page, root, platform);
    }

    // URL parsing has already resolved "." and ".." segments (also percent-encoded ones), so the
    // prefix can't be escaped.
    const rootPath = root.pathname.endsWith("/") ? root.pathname : `${root.pathname}/`;
    return page.pathname.startsWith(rootPath);
}

// Compared as file system paths, not URL text: Chromium and Node may spell the same path
// differently (percent-encoding, drive-letter case on Windows).
function isFileUrlUnder(page: URL, root: URL, platform: NodeJS.Platform): boolean {
    const windows = platform === "win32";
    const pathApi = windows ? path.win32 : path.posix;
    try {
        // Throws on an encoded separator (%2F, %5C), which could otherwise smuggle in a "..".
        let pagePath = fileURLToPath(page, { windows });
        let rootPath = fileURLToPath(root, { windows });
        if (windows) {
            pagePath = pagePath.toLowerCase();
            rootPath = rootPath.toLowerCase();
        }
        const relative = pathApi.relative(rootPath, pagePath);
        return relative !== ""
            && relative !== ".."
            && !relative.startsWith(`..${pathApi.sep}`)
            && !pathApi.isAbsolute(relative);
    } catch {
        return false;
    }
}

/**
 * Whether an IPC message comes from the main frame of one of the app's windows showing one of its
 * own pages. Subframes (such as the map preview iframe), remote windows (the Meta login) and any
 * other web contents are refused, even though none of them should have the preload.
 */
export function isAppIpcSender(event: Pick<IpcMainEvent, "sender" | "senderFrame">): boolean {
    try {
        // senderFrame is null once the frame has navigated away or been destroyed, and a disposed
        // frame throws on access: both count as refused.
        const frame = event?.senderFrame;
        if (!frame || !event.sender || frame !== event.sender.mainFrame) { return false; }
        if (!BrowserWindow.fromWebContents(event.sender)) { return false; }
        return isAppPageUrl(frame.url);
    } catch {
        return false;
    }
}

// A hostile page could send in a loop: log the first drop per channel, reason and origin, then
// only every DROP_LOG_INTERVAL-th, and track a bounded number of keys.
const DROP_LOG_INTERVAL = 1000;
const MAX_TRACKED_DROPS = 500;
const OVERFLOW_KEY = "further senders";
const dropCounts = new Map<string, number>();

function describeOrigin(event?: Pick<IpcMainEvent, "senderFrame">): string {
    try {
        const { protocol, host } = new URL(event?.senderFrame?.url);
        return `${protocol}//${host}`;
    } catch {
        return "unknown origin";
    }
}

/** Logs a dropped message by channel and sender origin only: its content may be hostile. */
export function logDroppedIpc(channel: string, reason: string, event?: Pick<IpcMainEvent, "senderFrame">): void {
    const label = `"${channel}" (${reason}) from ${describeOrigin(event)}`;
    const key = dropCounts.has(label) || dropCounts.size < MAX_TRACKED_DROPS ? label : OVERFLOW_KEY;
    const count = (dropCounts.get(key) ?? 0) + 1;
    dropCounts.set(key, count);

    if (count !== 1 && count % DROP_LOG_INTERVAL !== 0) { return; }
    const what = key === OVERFLOW_KEY ? "IPC messages from further senders" : `an IPC message on ${label}`;
    log.warn(`Dropped ${what}${count > 1 ? ` (${count} so far)` : ""}`);
}
