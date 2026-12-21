import { BsOculusDownloaderService } from "../../services/bs-version-download/bs-oculus-downloader.service";
import { BsSteamDownloaderService } from "../../services/bs-version-download/bs-steam-downloader.service";
import { IpcService } from "../../services/ipc.service";
import { from, of, switchMap } from "rxjs";
import { stat } from "fs/promises";
import { BSLocalVersionService } from "../../services/bs-local-version.service";
import { dialogChoices, invalidIpcArgument, isRecord } from "../../helpers/ipc-arguments.helpers";
import { BsStore } from "shared/models/bs-store.enum";

const ipc = IpcService.getInstance();

ipc.on("import-version", (args, reply) => {
    const versionManager = BSLocalVersionService.getInstance();

    // Only the folder the user just picked for this in main's dialog, and it is only read (copied);
    // main derives the destination inside its versions directory from the version it detects there.
    reply(from((async () => {
        const raw: unknown = args;
        if (!isRecord(raw)) { throw invalidIpcArgument("args"); }
        if (!(Object.values(BsStore) as unknown[]).includes(raw.store)) { throw invalidIpcArgument("store"); }
        const fromPath = dialogChoices.take(raw.fromPath, "import-version");
        if (!(await stat(fromPath).catch((): null => null))?.isDirectory()) { throw invalidIpcArgument("fromPath"); }
        return { fromPath, store: args.store };
    })()).pipe(switchMap(options => versionManager.importVersion(options))));
});

// #region Steam

// The download IPCs pass the renderer's request on: the services resolve the version, build id and
// folder themselves (resolveDownloadVersion).
ipc.on("bs-steam-download", (args, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(steamDownloader.download(args));
});

ipc.on("bs-steam-download-respond", ({ downloadId, answer }, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(of(steamDownloader.respond(downloadId, answer)));
});

ipc.on("bs-steam-stop-download", (_, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(from(steamDownloader.stop()));
});

ipc.on("steam-session-exists", (_, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(from(steamDownloader.session.exists()));
});

ipc.on("steam-session-username", (_, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(from(steamDownloader.session.username()));
});

ipc.on("delete-steam-session", (_, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(from(steamDownloader.session.clear()));
});

ipc.on("import-legacy-steam-username", (username, reply) => {
    const steamDownloader = BsSteamDownloaderService.getInstance();
    reply(from(steamDownloader.session.importLegacyUsername(username)));
});

// #endregion

// #region Oculus

ipc.on("bs-oculus-download", (args, reply) => {
    const oculusDownloader = BsOculusDownloaderService.getInstance();
    reply(oculusDownloader.downloadVersion(args));
});

ipc.on("bs-oculus-stop-download", (_, reply) => {
    const oculusDownloader = BsOculusDownloaderService.getInstance();
    reply(of(oculusDownloader.stopDownload()));
});

ipc.on("login-with-meta", (stay, reply) => {
    const oculusDownloader = BsOculusDownloaderService.getInstance();
    reply(from(oculusDownloader.getUserTokenFromMetaAuth(stay)));
});

ipc.on("delete-meta-session", (_, reply) => {
    const oculusDownloader = BsOculusDownloaderService.getInstance();
    reply(from(oculusDownloader.clearAuthToken()));
});

ipc.on("meta-session-exists", (_, reply) => {
    const oculusDownloader = BsOculusDownloaderService.getInstance();
    reply(from(oculusDownloader.metaSessionExists()));
});

// #endregion
