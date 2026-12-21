import { BSVersion } from "shared/bs-version.interface";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { findInstalledVersion, invalidIpcArgument, isRecord } from "../../helpers/ipc-arguments.helpers";

export interface DownloadVersionSources {
    /** The entry of main's bundled catalog (BSVersionLibService.getVersionDetails). */
    catalogEntry(bsVersion: string): Promise<BSVersion | undefined>;
    /** The versions main detected itself (BSLocalVersionService.getInstalledVersions). */
    installedVersions(): Promise<BSVersion[]>;
}

/**
 * Resolves the version the renderer asks to download or verify. The renderer only names it:
 * the build ids (BSManifest, OculusBinaryId) come from main's bundled catalog, the store flags are
 * never taken over, and a verification targets only a version main finds installed in its versions
 * directory, under main's own folder name. A new download has no name, so its folder is derived
 * from BSVersion inside the versions directory (resolveVersionFolder).
 *
 * Verifying an official install (Steam's or Oculus' own folder) is refused: it would write the
 * catalog's build into a folder that store manages, possibly over a newer build it installed there.
 * Its own "verify integrity" is the right tool for it.
 */
export async function resolveDownloadVersion(requested: unknown, isVerification: boolean, sources: DownloadVersionSources): Promise<BSVersion> {
    if (!isRecord(requested) || typeof requested.BSVersion !== "string") {
        throw invalidIpcArgument("bsVersion");
    }

    if (isVerification && (requested.steam === true || requested.oculus === true)) {
        throw new CustomError("Official installs are verified by their store", "CantVerifyOfficialVersion");
    }

    const catalogEntry = await sources.catalogEntry(requested.BSVersion);
    if (!catalogEntry) {
        throw new CustomError("Unknown Beat Saber version", "UnknownVersion");
    }

    // A copy: the catalog cache is shared, and callers add a name and metadata to the result.
    const version: BSVersion = { ...catalogEntry };
    if (!isVerification) {
        return version;
    }

    const installed = findInstalledVersion({ BSVersion: requested.BSVersion, name: requested.name }, await sources.installedVersions());
    if (!installed) {
        throw new CustomError("Version not found", "VersionNotFound");
    }

    return installed.name ? { ...version, name: installed.name } : version;
}
