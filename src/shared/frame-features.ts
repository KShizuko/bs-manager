// The features the Steam Frame build switches off, and why. This is the one place that decides it.
//
// Only the entry points read it; the feature code itself stays as upstream has it, so upstream
// changes keep merging cleanly and a feature comes back by setting its flag to true here. The
// entry points:
// - shared/models/ipc/ipc-channel-allow-list.ts: every IPC route names its feature. The preload
//   refuses the routes of a disabled feature, and main's IpcService doesn't register them.
// - main/main.ts: the services of a disabled feature aren't created at startup (their constructors
//   add the OneClick and .bplist handlers, and the song-details cache starts its download), and
//   OneClick links and .bplist files on the command line are ignored without oneClick.
// - renderer: the version viewer's tabs, the shared contents page and its nav bar item
//   (windows/App.tsx, nav-bar.component.tsx, pages/), and the OneClick section of the settings and
//   its startup reminder.
// Not derived from this file, so they stay as they are or change by hand:
// - electron-builder.config.js: the link schemes (`protocols`) and the .bplist `fileAssociations`
//   go back with oneClick; the song_details_cache_v1.proto extraResource stays packaged and is only
//   used with maps.
// - electron.vite.config.mts: the oneclick-download-*.html pages are still built; only oneClick
//   opens them.
// - scripts/install-steam-frame.sh: registers no schemes and removes old OneClick registrations.

export type FrameFeature = "maps" | "playlists" | "models" | "oneClick";

export const FRAME_FEATURES: Readonly<Record<FrameFeature, boolean>> = {
    // The map browser and manager: BeatSaver search and download, the installed maps list, delete,
    // import and export, the ArcViewer preview, and the song-details cache, which is downloaded from
    // a moving branch (Zagrios/beat-saber-scraped-maps, master) that nothing here pins.
    // Before turning it on: stop taking the cache from that branch (bundle it or pin it by SHA-256;
    // open finding in CLAUDE.md). Turn on together with playlists: the maps panel always shows the
    // playlists tab.
    maps: false,
    // Playlists (BeatSaver browser, install, delete, import and export). Their routes need maps too,
    // because the playlists service uses the maps services.
    // Before turning it on: a PlaylistManager plugin for the supported game version (there is none
    // for 1.44.1 yet), and maps on.
    playlists: false,
    // ModelSaber browsing and download, and the installed models list.
    // Before turning it on: no open finding; check ModelSaber downloads against the trust model in
    // CLAUDE.md first.
    models: false,
    // beatsaver://, bsplaylist://, modelsaber:// and web+bsmap:// links, and opening .bplist files.
    // Any web page can open such a link, and a bsplaylist:// link makes BSManager fetch any URL it
    // names once the user confirms. Each link's routes also need its content feature.
    // Before turning it on: restrict what a bsplaylist:// link may fetch (open finding in CLAUDE.md),
    // turn on maps, playlists and models (the settings section lists all three kinds), and add the
    // schemes back to electron-builder.config.js and scripts/install-steam-frame.sh.
    // (BSManager's own --launch=<id> shortcuts aren't OneClick links and stay.)
    oneClick: false,
};

/** Whether this build has all of the given features (true for none: core functionality). */
export function isFrameFeatureEnabled(...features: FrameFeature[]): boolean {
    return features.every(feature => FRAME_FEATURES[feature] === true);
}
