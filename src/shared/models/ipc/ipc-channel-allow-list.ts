import type { IpcChannels } from "./ipc-routes";

// The runtime copy of the routes in IpcChannelMapping, for the preload's allow-list and main's
// reply-channel check. Types don't exist at runtime, so the list is written out, but the
// annotation makes tsc fail when a route is added to IpcChannelMapping without being listed here
// (or listed here without a route), so the two can't drift apart.
const IPC_ROUTES: Record<IpcChannels, true> = {
    "import-version": true,
    "bs-steam-download": true,
    "bs-steam-download-respond": true,
    "bs-steam-stop-download": true,
    "steam-session-exists": true,
    "steam-session-username": true,
    "delete-steam-session": true,
    "import-legacy-steam-username": true,
    "bs-oculus-download": true,
    "bs-oculus-stop-download": true,
    "login-with-meta": true,
    "delete-meta-session": true,
    "meta-session-exists": true,
    "bsv-search-map": true,
    "bsv-get-map-details-from-hashs": true,
    "bsv-get-map-details-by-id": true,
    "bsv-search-playlist": true,
    "bsv-get-playlist-details-by-id": true,
    "bs-installer.folder-exists": true,
    "bs-installer.default-install-path": true,
    "bs-installer.install-path": true,
    "bs-installer.set-install-path": true,
    "create-launch-shortcut": true,
    "bs-launch.need-start-as-admin": true,
    "bs-launch.launch": true,
    "bs-launch.shortcut": true,
    "bs-launch.set-command": true,
    "bs-launch.get-command": true,
    "load-version-maps": true,
    "delete-maps": true,
    "export-maps": true,
    "bs-maps.import-maps": true,
    "bs-maps.download-map": true,
    "last-downloaded-map": true,
    "one-click-install-map": true,
    "register-maps-deep-link": true,
    "unregister-maps-deep-link": true,
    "is-map-deep-links-enabled": true,
    "get-maps-info-from-cache": true,
    "one-click-install-model": true,
    "register-models-deep-link": true,
    "unregister-models-deep-link": true,
    "is-models-deep-links-enabled": true,
    "download-model": true,
    "get-version-models": true,
    "export-models": true,
    "delete-models": true,
    "bs-mods.get-available-mods": true,
    "bs-mods.get-installed-mods": true,
    "bs-mods.import-mods": true,
    "bs-mods.install-mods": true,
    "bs-mods.uninstall-mods": true,
    "bs-mods.uninstall-all-mods": true,
    "bs-mods.beatmods-up": true,
    "one-click-install-playlist": true,
    "register-playlists-deep-link": true,
    "unregister-playlists-deep-link": true,
    "is-playlists-deep-links-enabled": true,
    "download-playlist": true,
    "get-version-playlists-details": true,
    "delete-playlist": true,
    "export-playlists": true,
    "import-playlists": true,
    "install-playlist-file": true,
    "bs.uninstall": true,
    "bs-version.get-version-dict": true,
    "bs-version.installed-versions": true,
    "bs-version.open-folder": true,
    "bs-version.edit": true,
    "bs-version.clone": true,
    "get-version-full-path": true,
    "full-version-path-to-relative": true,
    "get-linked-folders": true,
    "link-version-folder-action": true,
    "is-version-folder-linked": true,
    "relink-all-versions-folders": true,
    "get-shared-folder": true,
    "download-update": true,
    "check-update": true,
    "get-available-update": true,
    "install-update": true,
    "ms-get-model-by-id": true,
    "search-models": true,
    "new-window": true,
    "open-dialog": true,
    "choose-folder": true,
    "choose-file": true,
    "choose-image": true,
    "window.progression": true,
    "save-file": true,
    "current-version": true,
    "open-logs": true,
    "notify-system": true,
    "view-path-in-explorer": true,
    "restart-app": true,
    "get-supporters": true,
    "close-window": true,
    "maximise-window": true,
    "minimise-window": true,
    "unmaximise-window": true,
    "open-window-then-close-all": true,
    "open-window-or-focus": true,
    "static-configuration.get": true,
    "static-configuration.set": true,
    "static-configuration.delete": true,
    "linux.set-proton-folder": true,
    "linux.verify-proton-folder": true,
    "linux.get-wine-prefix-path": true,
    "bs-arm64.get-status": true,
    "bs-arm64.install": true,
    "bs-arm64.uninstall": true,
    "is-oculus-sideloaded-apps-enabled": true,
    "enable-oculus-sideloaded-apps": true,
    "vr-runtime.get-active": true,
    "shortcut-launch-options": true,
};

/** Fire-and-forget channel outside the typed routes: renderer errors for the main log. */
export const IPC_LOG_ERROR_CHANNEL = "log-error";

const ROUTE_NAMES: ReadonlySet<string> = new Set(Object.keys(IPC_ROUTES));

// The renderer's IpcService names each request's reply channel `<route>_responce_<uuid>` (the
// spelling is the protocol's), with crypto.randomUUID() (v4, lower case) as the id. Main streams
// on that channel and on `_error` and `_complete` variants; the renderer ends the stream early on
// `_teardown`. Nothing else is part of the protocol.
const REPLY_CHANNEL = /^(.+)_responce_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(_complete|_error|_teardown)?$/;

// Real reply channels are under 100 characters; the cap keeps hostile input away from the regex.
const MAX_REPLY_CHANNEL_LENGTH = 200;

function parseReplyChannel(channel: unknown): { route: string; suffix: string } | null {
    if (typeof channel !== "string" || channel.length > MAX_REPLY_CHANNEL_LENGTH) { return null; }
    const match = REPLY_CHANNEL.exec(channel);
    if (!match || !ROUTE_NAMES.has(match[1])) { return null; }
    return { route: match[1], suffix: match[2] ?? "" };
}

export function isIpcRoute(channel: unknown): channel is IpcChannels {
    return typeof channel === "string" && ROUTE_NAMES.has(channel);
}

/** The reply channel a request on `route` may ask main to stream on. */
export function isReplyChannelFor(route: string, channel: unknown): boolean {
    const reply = parseReplyChannel(channel);
    return reply !== null && reply.route === route && reply.suffix === "";
}

/** Channels the preload lets the renderer send on: requests, the error log and stream teardowns. */
export function isAllowedSendChannel(channel: unknown): boolean {
    if (isIpcRoute(channel) || channel === IPC_LOG_ERROR_CHANNEL) { return true; }
    return parseReplyChannel(channel)?.suffix === "_teardown";
}

/** Channels the preload lets the renderer listen on: a request's replies, errors and completion. */
export function isAllowedReceiveChannel(channel: unknown): boolean {
    const reply = parseReplyChannel(channel);
    return reply !== null && reply.suffix !== "_teardown";
}
