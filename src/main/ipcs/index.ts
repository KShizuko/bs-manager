// Every module loads, including those of features the Frame build switches off (maps, playlists,
// models, OneClick, updater): IpcService.on registers no handler for their routes
// (shared/frame-features.ts), so their files stay as upstream has them and a static import never has
// to be made conditional. For the updater that is enough to keep electron-updater idle: it creates
// its autoUpdater on first access, and only the handlers' AutoUpdaterService accesses it.
import "./os-controls-ipcs";
import "./bs-installer-ipcs.ts";
import "./bs-launcher-ipcs";
import "./bs-version-ipcs";
import "./bs-uninstall-ipcs";
import "./supporters-ipcs";
import "./launcher-ipcs";
import "./window-manager-ipcs";
import "./bs-mods-ipcs";
import "./bs-maps-ipcs";
import "./beat-saver-ipcs";
import "./bs-playlist-ipcs";
import "./model-saber.ipcs";
import "./bs-model-ipcs";
import "./bs-version-download/bs-download-ipcs";
import "./static-configuration.ipcs";
import "./linux.ipcs.ts";
import "./oculus.ipcs";
import "./vr-runtime.ipcs";
import "./bs-arm64.ipcs";
