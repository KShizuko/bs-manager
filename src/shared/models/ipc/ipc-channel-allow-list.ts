import type { IpcChannels } from "./ipc-routes";
import { FrameFeature, isFrameFeatureEnabled } from "shared/frame-features";

// The Frame build features (shared/frame-features.ts) each route needs; a route is open only while
// all of them are on. Core routes need none.
const CORE: readonly FrameFeature[] = [];
const MAPS: readonly FrameFeature[] = ["maps"];
// The playlists handlers and service use the maps services too.
const PLAYLISTS: readonly FrameFeature[] = ["maps", "playlists"];
const MODELS: readonly FrameFeature[] = ["models"];
const MAPS_ONE_CLICK: readonly FrameFeature[] = ["maps", "oneClick"];
const PLAYLISTS_ONE_CLICK: readonly FrameFeature[] = ["maps", "playlists", "oneClick"];
const MODELS_ONE_CLICK: readonly FrameFeature[] = ["models", "oneClick"];
const UPDATER: readonly FrameFeature[] = ["updater"];

// The runtime copy of the routes in IpcChannelMapping, for the preload's allow-list and main's
// registration and reply-channel checks. Types don't exist at runtime, so the list is written out,
// but the annotation makes tsc fail when a route is added to IpcChannelMapping without being listed
// here (or listed here without a route), so the two can't drift apart and every route is classified.
export const IPC_ROUTES: Readonly<Record<IpcChannels, readonly FrameFeature[]>> = {
    "import-version": CORE,
    "bs-steam-download": CORE,
    "bs-steam-download-respond": CORE,
    "bs-steam-stop-download": CORE,
    "steam-session-exists": CORE,
    "steam-session-username": CORE,
    "delete-steam-session": CORE,
    "import-legacy-steam-username": CORE,
    "bs-oculus-download": CORE,
    "bs-oculus-stop-download": CORE,
    "login-with-meta": CORE,
    "delete-meta-session": CORE,
    "meta-session-exists": CORE,
    "bsv-search-map": MAPS,
    "bsv-get-map-details-from-hashs": MAPS,
    "bsv-get-map-details-by-id": MAPS,
    "bsv-search-playlist": PLAYLISTS,
    "bsv-get-playlist-details-by-id": PLAYLISTS,
    "bs-installer.folder-exists": CORE,
    "bs-installer.default-install-path": CORE,
    "bs-installer.install-path": CORE,
    "bs-installer.set-install-path": CORE,
    "create-launch-shortcut": CORE,
    "bs-launch.need-start-as-admin": CORE,
    "bs-launch.launch": CORE,
    "bs-launch.shortcut": CORE,
    "bs-launch.set-command": CORE,
    "bs-launch.get-command": CORE,
    "load-version-maps": MAPS,
    "delete-maps": MAPS,
    "export-maps": MAPS,
    "bs-maps.import-maps": MAPS,
    "bs-maps.download-map": MAPS,
    "last-downloaded-map": MAPS,
    "one-click-install-map": MAPS_ONE_CLICK,
    "register-maps-deep-link": MAPS_ONE_CLICK,
    "unregister-maps-deep-link": MAPS_ONE_CLICK,
    "is-map-deep-links-enabled": MAPS_ONE_CLICK,
    "get-maps-info-from-cache": MAPS,
    "one-click-install-model": MODELS_ONE_CLICK,
    "register-models-deep-link": MODELS_ONE_CLICK,
    "unregister-models-deep-link": MODELS_ONE_CLICK,
    "is-models-deep-links-enabled": MODELS_ONE_CLICK,
    "download-model": MODELS,
    "get-version-models": MODELS,
    "export-models": MODELS,
    "delete-models": MODELS,
    "bs-mods.get-available-mods": CORE,
    "bs-mods.get-installed-mods": CORE,
    "bs-mods.import-mods": CORE,
    "bs-mods.install-mods": CORE,
    "bs-mods.uninstall-mods": CORE,
    "bs-mods.uninstall-all-mods": CORE,
    "bs-mods.beatmods-up": CORE,
    "one-click-install-playlist": PLAYLISTS_ONE_CLICK,
    "register-playlists-deep-link": PLAYLISTS_ONE_CLICK,
    "unregister-playlists-deep-link": PLAYLISTS_ONE_CLICK,
    "is-playlists-deep-links-enabled": PLAYLISTS_ONE_CLICK,
    "download-playlist": PLAYLISTS,
    "get-version-playlists-details": PLAYLISTS,
    "delete-playlist": PLAYLISTS,
    "export-playlists": PLAYLISTS,
    "import-playlists": PLAYLISTS,
    "install-playlist-file": PLAYLISTS,
    "bs.uninstall": CORE,
    "bs-version.get-version-dict": CORE,
    "bs-version.installed-versions": CORE,
    "bs-version.open-folder": CORE,
    "bs-version.edit": CORE,
    "bs-version.clone": CORE,
    "get-version-full-path": CORE,
    "full-version-path-to-relative": CORE,
    "get-linked-folders": CORE,
    "link-version-folder-action": CORE,
    "is-version-folder-linked": CORE,
    "relink-all-versions-folders": CORE,
    "get-shared-folder": CORE,
    "download-update": UPDATER,
    "check-update": UPDATER,
    "get-available-update": UPDATER,
    "install-update": UPDATER,
    "ms-get-model-by-id": MODELS,
    "search-models": MODELS,
    "new-window": CORE,
    "open-dialog": CORE,
    "choose-folder": CORE,
    "choose-file": CORE,
    "choose-image": CORE,
    "window.progression": CORE,
    "save-file": CORE,
    "current-version": CORE,
    "open-logs": CORE,
    "notify-system": CORE,
    "view-path-in-explorer": CORE,
    "restart-app": CORE,
    "get-supporters": CORE,
    "close-window": CORE,
    "maximise-window": CORE,
    "minimise-window": CORE,
    "unmaximise-window": CORE,
    "open-window-then-close-all": CORE,
    "open-window-or-focus": CORE,
    "static-configuration.get": CORE,
    "static-configuration.set": CORE,
    "static-configuration.delete": CORE,
    "linux.set-proton-folder": CORE,
    "linux.verify-proton-folder": CORE,
    "linux.get-wine-prefix-path": CORE,
    "bs-arm64.get-status": CORE,
    "bs-arm64.install": CORE,
    "bs-arm64.uninstall": CORE,
    "is-oculus-sideloaded-apps-enabled": CORE,
    "enable-oculus-sideloaded-apps": CORE,
    "vr-runtime.get-active": CORE,
    "shortcut-launch-options": CORE,
};

/** Fire-and-forget channel outside the typed routes: renderer errors for the main log. */
export const IPC_LOG_ERROR_CHANNEL = "log-error";

// Only the routes of features this build has; the rest don't exist as far as the preload and main
// are concerned, reply channels included.
const ROUTE_NAMES: ReadonlySet<string> = new Set(
    (Object.keys(IPC_ROUTES) as IpcChannels[]).filter(route => isFrameFeatureEnabled(...IPC_ROUTES[route]))
);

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

/** A typed route of a feature this build has (see shared/frame-features.ts). */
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
