import { randomUUID } from "crypto";
import { app } from "electron";
import log from "electron-log";
import { BSVersion } from "shared/bs-version.interface";
import { BsStore } from "../../../shared/models/bs-store.enum";
import { BS_APP_ID, BS_DEPOT } from "../../constants";
import { BsDownloader } from "../../models/bs-downloader.class";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { BSLocalVersionService } from "../bs-local-version.service";
import { BSVersionLibService } from "../bs-version-lib.service";
import { InstallationLocationService } from "../installation-location.service";
import { resolveDownloadVersion } from "./download-version";
import { resolveSteamDownloadDestination } from "./steam-download-destination";
import { steamSessionStorage } from "./steam-download-session";
import { SteamDownloader } from "./steam-downloader";

export class BsSteamDownloaderService {
    private static instance: SteamDownloader;

    public static getInstance(): SteamDownloader {
        if (!BsSteamDownloaderService.instance) {
            BsSteamDownloaderService.instance = BsSteamDownloaderService.create();
        }
        return BsSteamDownloaderService.instance;
    }

    private static create(): SteamDownloader {
        const installLocation = InstallationLocationService.getInstance();
        const localVersions = BSLocalVersionService.getInstance();
        const versionsLib = BSVersionLibService.getInstance();

        const downloader = new SteamDownloader({
            createProcess: (options, version, onSession) => new BsDownloader({ app: Number(BS_APP_ID), depot: Number(BS_DEPOT), ...options }, version, log, onSession),
            resolveDestination: async request => {
                // The request comes from the renderer: main resolves the manifest and the folder itself.
                const isVerification = request?.isVerification === true;
                const bsVersion = await resolveDownloadVersion(request?.bsVersion, isVerification, {
                    catalogEntry: version => versionsLib.getVersionDetails(version),
                    installedVersions: () => localVersions.getInstalledVersions(),
                });
                if (!bsVersion.BSManifest) {
                    throw new CustomError("No Steam manifest for this version", "NoSteamManifest");
                }

                return resolveSteamDownloadDestination({ bsVersion, isVerification }, {
                    depot: BS_DEPOT,
                    versionPath: version => localVersions.getVersionPath(version),
                    versionsDirectory: () => installLocation.versionsDirectory(),
                });
            },
            commitVersion: version => localVersions.initVersionMetadata(version, { store: BsStore.STEAM }).then(() => localVersions.forgetResolveCache()),
            storage: steamSessionStorage,
            createId: () => randomUUID(),
            logger: log,
        });

        app.on("before-quit", () => {
            downloader.stop();
        });

        return downloader;
    }
}

export interface DownloadInfo {
    bsVersion: BSVersion;
    isVerification?: boolean;
    stay?: boolean;
}
