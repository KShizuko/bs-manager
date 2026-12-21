const skipSigning = process.env.SKIP_SIGNING === "true";

const config = {
    extraResources: [
        "./assets/jsons/bs-versions.json",
        "./assets/jsons/patreons.json",
        "./assets/proto/song_details_cache_v1.proto"
    ],
    productName: "BSManager",
    appId: "io.bsmanager.bsmanager",
    asarUnpack: "**\\*.{node,dll}",
    files: [
        "dist/**/*",
        "node_modules",
        "package.json"
    ],
    afterSign: ".erb/scripts/notarize.js",
    afterPack: ".erb/scripts/after-pack.js",
    win: {
        signExecutable: !skipSigning,
        signtoolOptions: skipSigning
            ? null
            : {
                  signingHashAlgorithms: ["sha256"],
                  certificateSha1: "d55f8cda15bd9cba76ea796b9504860b16c7f46e",
              },
        target: [
            "nsis",
            "nsis-web"
        ],
        icon: "./build/icons/win/favicon.ico",
        extraResources: [
            "./build/icons/win",
            "./assets/scripts/*.exe"
        ],
    },
    linux: {
        syncDesktopName: true,
        target: [
            "deb",
            "rpm",
        ],
        icon: "./build/icons/png",
        category: "Utility;Game;",
        extraResources: [
            "./build/icons/png",
            "./assets/scripts/bs-downloader",
            // The pinned bs-arm64 release (.github/scripts/fetch-bs-arm64.sh). electron-builder skips a
            // pattern that matches nothing, so CI checks the packaged files.
            "./assets/bs-arm64/*.tar.gz"
        ],
        // No link schemes. bsmanager://: any web page could open it, and it used to start launches;
        // shortcuts start BSManager with --launch=<id> instead. The OneClick schemes (beatsaver,
        // bsplaylist, modelsaber, web+bsmap) belong to features the Frame build doesn't have
        // (src/shared/frame-features.ts); they go back here with oneClick.
    },
    deb: {
        fpm: ["--after-install=build/after-install.sh"],
    },
    flatpak: {
        // Version of org.electronjs.Electron2.BaseApp
        baseVersion: "24.08",
        // Version of org.freedesktop.Platform
        runtimeVersion: "24.08",
        finishArgs: [
            // Wayland/X11 Rendering
            "--socket=wayland",
            "--socket=x11",
            "--share=ipc",
            // Open GL
            "--device=dri",
            // Audio output
            "--socket=pulseaudio",
            // Read/write home directory access
            "--filesystem=~/BSManager:create", // Default BSManager installation folder
            "--filesystem=~/.steam/steam/steamapps:ro", // for the libraryfolders.vdf
            "--filesystem=~/.steam/steam/steamapps/common:create", // Steam game folder
            "--filesystem=~/.steam/steam/steamapps/common/Beat Saber:create", // For installing mods/maps to original Beat Saber version
            "--filesystem=~/Desktop", // allow writing shortcuts to desktop
            "--filesystem=~/.steam/steam/userdata", // allow writing steam shortcuts
            // Allow BSManager to create the compat folder if it does not exist
            "--filesystem=~/.steam/steam/steamapps/compatdata/620980:create",
            // Allow communication with network
            "--share=network",
            // System notifications with libnotify
            "--talk-name=org.freedesktop.Notifications",
            "--talk-name=org.freedesktop.Flatpak",
        ]
    },
    directories: {
        app: "release/app",
        buildResources: "assets",
        output: "release/build",
    },
    // No update feed (app-update.yml) in the packages: the Frame build has no updater
    // (src/shared/frame-features.ts). It has to be null: without the key electron-builder infers a
    // GitHub feed from package.json's repository or a token in the environment. With null,
    // `--publish always` uploads nothing, and the Windows nsis-web target can't be built, because
    // that installer downloads the app from the feed. It used to be
    // { provider: "github", owner: "Zagrios" }.
    publish: null,
    // No .bplist file association: opening a playlist file installs it, and the Frame build has no
    // playlists or OneClick (src/shared/frame-features.ts). It used to be
    // { ext: "bplist", description: "Beat Saber Playlist (BSManager)", icon: "./assets/bsm_file.ico", role: "Viewer" }.
};

module.exports = config;
