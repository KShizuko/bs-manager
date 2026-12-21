import path from "path";
import { LocalPlaylistsManagerService } from "../services/additional-content/local-playlists-manager.service";
import { IpcService } from "../services/ipc.service";
import { from, lastValueFrom, mergeMap, of, switchMap } from "rxjs";
import { LocalMapsManagerService } from "../services/additional-content/maps/local-maps-manager.service";
import { Progression } from "main/helpers/fs.helpers";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { dialogChoices, filterUserPickedFiles, invalidIpcArgument, isHttpsUrl, isRecord, isStringArray, resolvePathInRoots } from "main/helpers/ipc-arguments.helpers";
import { BSVersion } from "shared/bs-version.interface";
import { BPList } from "shared/models/playlists/playlist.interface";
import { LocalBPList } from "shared/models/playlists/local-playlist.models";
import { BsmLocalMap } from "shared/models/maps/bsm-local-map.interface";

const ipc = IpcService.getInstance();

const PLAYLIST_EXTENSIONS = [".bplist", ".json"];

/** A playlist file of `version` (or a shared one): a .bplist or .json file inside its playlists folder. */
async function checkPlaylistFile(candidate: unknown, version: BSVersion | undefined): Promise<string> {
    if (typeof candidate !== "string" || !PLAYLIST_EXTENSIONS.includes(path.extname(candidate).toLowerCase())) {
        throw invalidIpcArgument("playlist path");
    }
    const playlistsFolder = await LocalPlaylistsManagerService.getInstance().getPlaylistsFolder(version);
    return resolvePathInRoots(candidate, [playlistsFolder], "file");
}

/** Optional `dest` of a playlist write: only an existing playlist file of the same version is overwritten. */
async function checkPlaylistDest(dest: unknown, version: BSVersion | undefined): Promise<string | undefined> {
    return dest === undefined || dest === null ? undefined : checkPlaylistFile(dest, version);
}

/** The content main writes into a playlist file; main reads its title and songs. */
function checkBPList(bpList: unknown): BPList {
    if (!isRecord(bpList) || typeof bpList.playlistTitle !== "string" || !Array.isArray(bpList.songs) || !bpList.songs.every(isRecord)) {
        throw invalidIpcArgument("bplist");
    }
    return bpList as unknown as BPList;
}

/** A local playlist named for a delete or an export: only its path and its songs' hashes are used. */
function checkLocalBPList(bpList: unknown): LocalBPList {
    if (!isRecord(bpList) || typeof bpList.path !== "string" || (bpList.songs !== undefined && (!Array.isArray(bpList.songs) || !bpList.songs.every(isRecord)))) {
        throw invalidIpcArgument("bpList");
    }
    return bpList as unknown as LocalBPList;
}

/** A playlist to download comes from an https URL or from a playlist file, which is only read. */
async function checkPlaylistSource(source: unknown): Promise<string> {
    if (isHttpsUrl(source)) {
        return source;
    }
    const [file] = await filterUserPickedFiles([source], PLAYLIST_EXTENSIONS);
    if (!file) {
        throw invalidIpcArgument("downloadSource");
    }
    return file;
}

ipc.on("one-click-install-playlist", (args, reply) => {
    const mapsManager = LocalPlaylistsManagerService.getInstance();
    reply(mapsManager.oneClickInstallPlaylist(args));
});

ipc.on("register-playlists-deep-link", (args, reply) => {
    const maps = LocalPlaylistsManagerService.getInstance();
    reply(of(maps.enableDeepLinks()));
});

ipc.on("unregister-playlists-deep-link", (args, reply) => {
    const maps = LocalPlaylistsManagerService.getInstance();
    reply(of(maps.disableDeepLinks()));
});

ipc.on("is-playlists-deep-links-enabled", (args, reply) => {
    const maps = LocalPlaylistsManagerService.getInstance();
    reply(of(maps.isDeepLinksEnabled()));
});

ipc.on("download-playlist", (args, reply) => {
    const playlists = LocalPlaylistsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    return reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        const ignoreSongsHashs = args.ignoreSongsHashs ?? [];
        if (!isStringArray(ignoreSongsHashs)) { throw invalidIpcArgument("ignoreSongsHashs"); }
        return {
            bplistSource: await checkPlaylistSource(args.downloadSource),
            version,
            ignoreSongsHashs,
            dest: await checkPlaylistDest(args.dest, version),
        };
    })()).pipe(switchMap(checked => playlists.downloadPlaylist(checked))));

});

ipc.on("get-version-playlists-details", (args, reply) => {
    const playlists = LocalPlaylistsManagerService.getInstance();
    reply(playlists.getVersionPlaylistsDetails(args));
});

ipc.on("delete-playlist", (args, reply) => {
    const playlists = LocalPlaylistsManagerService.getInstance();
    const maps = LocalMapsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        const bpList = checkLocalBPList(args.bpList);
        // Deletes only a playlist file inside the playlists folder of that version.
        await checkPlaylistFile(bpList.path, version);
        const hashs = (bpList.songs ?? []).map(song => song.hash).filter(hash => typeof hash === "string");
        return { version, bpList, hashs };
    })()).pipe(switchMap(({ version, bpList, hashs }) => playlists.deletePlaylistFile(bpList).pipe(mergeMap(() => {
        if(args.deleteMaps === true){
            return maps.deleteMapsFromHashs(version, hashs);
        }
        return of({ current: 0, total: 0 } as Progression);
    })))));
});

ipc.on("export-playlists", (args, reply) => {
    const playlists = LocalPlaylistsManagerService.getInstance();
    const maps = LocalMapsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        // The zip is written only into a folder the user chose in main's folder dialog.
        const dest = dialogChoices.take(args.dest, "export");
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        if (!Array.isArray(args.bpLists)) { throw invalidIpcArgument("bpLists"); }
        if (args.playlistsMaps !== undefined && args.playlistsMaps !== null && !Array.isArray(args.playlistsMaps)) { throw invalidIpcArgument("playlistsMaps"); }

        // Only files of this version's playlists and maps folders go into the zip.
        const bpLists = await Promise.all(args.bpLists.map(async (bpList: unknown) => {
            const checked = checkLocalBPList(bpList);
            await checkPlaylistFile(checked.path, version);
            return checked;
        }));
        const mapsFolder = await maps.getMapsFolderPath(version);
        const playlistsMaps = await Promise.all((args.playlistsMaps ?? []).map(async (map: unknown) => {
            await resolvePathInRoots(isRecord(map) ? map.path : undefined, [mapsFolder], "directory");
            return map as BsmLocalMap;
        }));

        return { version, bpLists, dest, playlistsMaps };
    })()).pipe(switchMap(checked => playlists.exportPlaylists(checked))));
});

ipc.on("import-playlists", (args, reply) => {
    const playlists = LocalPlaylistsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const [paths, version] = await Promise.all([
            filterUserPickedFiles(args.paths, PLAYLIST_EXTENSIONS),
            versions.resolveOptionalInstalledVersion(args.version),
        ]);
        return { paths, version };
    })()).pipe(switchMap(checked => playlists.importPlaylists(checked))));
});

ipc.on("install-playlist-file", (args, reply) => {
    const playlists = LocalPlaylistsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    const promise = async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const bpList = checkBPList(args.bplist);
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        const dest = await checkPlaylistDest(args.dest, version);
        const playlist = await lastValueFrom(playlists.writeBPListFile({ bpList, version, dest }));
        return playlists.getLocalBPListDetails(playlist);
    }

    reply(from(promise()));
})
