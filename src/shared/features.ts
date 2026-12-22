// Features the Steam Frame build doesn't use. Their code stays as upstream has it; only the places
// that show or start a feature read these flags.
export const FEATURES = {
    // Maps, playlists and models: one flag, because they share the "Shared contents" page and
    // playlists need the maps services. Sharing a version's CustomLevels folder doesn't need it.
    content: false,
    // OneClick links and .bplist files. Needs `content`, and the link schemes and file association
    // in electron-builder.config.js.
    oneClick: false,
    // BSManager's own updates. Needs `publish` in electron-builder.config.js.
    updater: false,
};
