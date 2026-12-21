import { BsModsManagerService } from "../services/mods/bs-mods-manager.service";
import { IpcService } from "../services/ipc.service";
import { from, switchMap } from "rxjs";
import { BeatModsApiService } from "main/services/mods/beat-mods-api.service";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { filterUserPickedFiles, invalidIpcArgument, isRecord } from "main/helpers/ipc-arguments.helpers";
import { BbmFullMod } from "shared/models/mods/mod.interface";
import { getModsState } from "shared/helpers/mods-plan.helpers";

const ipc = IpcService.getInstance();

/**
 * Replaces the renderer's mods by main's own entries with the same ids, from `known`. The renderer's
 * objects carry the zip hash and the file paths that installing and uninstalling write and delete,
 * so only their ids are used. An unknown mod refuses the whole request.
 */
function resolveMods(requested: unknown, known: BbmFullMod[], matchVersion: boolean): BbmFullMod[] {
    if (!Array.isArray(requested)) {
        throw invalidIpcArgument("mods");
    }

    return requested.map((mod: unknown) => {
        const modId = isRecord(mod) && isRecord(mod.mod) ? mod.mod.id : undefined;
        const versionId = isRecord(mod) && isRecord(mod.version) ? mod.version.id : undefined;
        const found = typeof modId === "number" && known.find(candidate => (
            candidate.mod.id === modId && (!matchVersion || candidate.version.id === versionId)
        ));
        if (!found) {
            throw invalidIpcArgument("mods");
        }
        return found;
    });
}

ipc.on("bs-mods.get-available-mods", (args, reply) => {
    const modsManager = BsModsManagerService.getInstance();
    reply(from(modsManager.getAvailableMods(args)));
});

ipc.on("bs-mods.get-installed-mods", (args, reply) => {
    const modsManager = BsModsManagerService.getInstance();
    reply(from(modsManager.getInstalledMods(args)));
});

ipc.on("bs-mods.import-mods", (args, reply) => {
    const modsManager = BsModsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const [paths, version] = await Promise.all([
            filterUserPickedFiles(args.paths, [".zip", ".dll"]),
            versions.resolveInstalledVersion(args.version),
        ]);
        return { paths, version };
    })()).pipe(switchMap(({ paths, version }) => modsManager.importMods(paths, version))));
});

ipc.on("bs-mods.install-mods", (args, reply) => {
    const modsManager = BsModsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const version = await versions.resolveInstalledVersion(args.version);
        const [available, installed] = await Promise.all([modsManager.getAvailableMods(version), modsManager.getInstalledMods(version)]);
        // A reinstall may include an installed mod that BeatMods no longer lists for this version.
        const state = getModsState(available, installed);
        const mods = resolveMods(args.mods, [...state.mods, ...state.installed], true);
        return { mods, version };
    })()).pipe(switchMap(({ mods, version }) => modsManager.installMods(mods, version))));
});

ipc.on("bs-mods.uninstall-mods", (args, reply) => {
    const modsManager = BsModsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const version = await versions.resolveInstalledVersion(args.version);
        const [available, installed] = await Promise.all([modsManager.getAvailableMods(version), modsManager.getInstalledMods(version)]);
        // Uninstalls only what main finds installed, with the files main knows for it.
        const mods = resolveMods(args.mods, getModsState(available, installed).installed, false);
        return { mods, version };
    })()).pipe(switchMap(({ mods, version }) => modsManager.uninstallMods(mods, version))));
});

ipc.on("bs-mods.uninstall-all-mods", (args, reply) => {
    const modsManager = BsModsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();
    reply(from(versions.resolveInstalledVersion(args)).pipe(switchMap(version => modsManager.uninstallAllMods(version))));
});

ipc.on("bs-mods.beatmods-up", (_, reply) => {
    const beatMods = BeatModsApiService.getInstance();
    reply(from(beatMods.isUp()));
})
