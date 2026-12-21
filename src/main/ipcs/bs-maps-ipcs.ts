import { LocalMapsManagerService } from "../services/additional-content/maps/local-maps-manager.service";
import { IpcService } from "../services/ipc.service";
import { from, of, switchMap, throwError } from "rxjs";
import { tryit } from "shared/helpers/error.helpers";
import { SongDetailsCacheService } from "main/services/additional-content/maps/song-details-cache.service";
import { BsvMapDetail, SongDetails } from "shared/models/maps";
import { BsmLocalMap } from "shared/models/maps/bsm-local-map.interface";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { dialogChoices, filterUserPickedFiles, invalidIpcArgument, isHttpsUrl, isRecord, resolvePathInRoots } from "main/helpers/ipc-arguments.helpers";

const ipc = IpcService.getInstance();

// BeatSaver serves map zips from its own CDN subdomains (e.g. r2cdn.beatsaver.com).
const MAP_DOWNLOAD_HOSTS = ["beatsaver.com"];
const MAP_HASH = /^[0-9a-f]{40}$/i;
const MAP_ID = /^[0-9a-z]{1,16}$/i;

/** The fields of a BeatSaver map that downloadMap uses: the zip URL, its hash and the folder name. */
function checkMapDetail(map: unknown): BsvMapDetail {
    const latest = isRecord(map) && Array.isArray(map.versions) ? map.versions[0] : undefined;
    if (
        !isRecord(map) || typeof map.id !== "string" || !MAP_ID.test(map.id)
        || !isRecord(map.metadata) || typeof map.metadata.songName !== "string" || typeof map.metadata.levelAuthorName !== "string"
        || !isRecord(latest) || typeof latest.hash !== "string" || !MAP_HASH.test(latest.hash)
        || !isHttpsUrl(latest.downloadURL, MAP_DOWNLOAD_HOSTS)
    ) {
        throw invalidIpcArgument("map");
    }
    return map as unknown as BsvMapDetail;
}

/** The maps folders main manages: those of the installed versions and the shared one. */
async function managedMapsFolders(): Promise<string[]> {
    const maps = LocalMapsManagerService.getInstance();
    const versions = await BSLocalVersionService.getInstance().getInstalledVersions();
    const folders = await Promise.all(versions.map(version => maps.getMapsFolderPath(version).catch((): string => null)));
    return [...folders, await maps.getMapsFolderPath()].filter(Boolean);
}

ipc.on("load-version-maps", (args, reply) => {
    const localMaps = LocalMapsManagerService.getInstance();
    reply(localMaps.getMaps(args));
});

ipc.on("delete-maps", (args, reply) => {
    const maps = LocalMapsManagerService.getInstance();

    // Each map must be a folder inside one of main's maps folders; one invalid path refuses all.
    reply(from((async () => {
        if (!Array.isArray(args)) { throw invalidIpcArgument("maps"); }
        const roots = await managedMapsFolders();
        return Promise.all(args.map(async (map: unknown) => ({ path: await resolvePathInRoots(isRecord(map) ? map.path : undefined, roots, "directory") })));
    })()).pipe(switchMap(checked => maps.deleteMaps(checked))));
});

ipc.on("export-maps", (args, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        // The zip is written only where the user chose in main's save dialog.
        const outPath = dialogChoices.take(args.outPath, "export");
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        if (args.maps !== undefined && args.maps !== null && !Array.isArray(args.maps)) { throw invalidIpcArgument("maps"); }

        const mapsFolder = await maps.getMapsFolderPath(version);
        const exported = await Promise.all((args.maps ?? []).map(async (map: unknown) => ({
            ...(map as BsmLocalMap),
            path: await resolvePathInRoots(isRecord(map) ? map.path : undefined, [mapsFolder], "directory"),
        })));

        return maps.exportMaps(version, exported, outPath);
    })()).pipe(switchMap(progress$ => progress$)));
});

ipc.on("bs-maps.import-maps", (args, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const [paths, version] = await Promise.all([
            filterUserPickedFiles(args.paths, [".zip"]),
            versions.resolveOptionalInstalledVersion(args.version),
        ]);
        return { paths, version };
    })()).pipe(switchMap(({ paths, version }) => maps.importMaps(paths, version))));
})

ipc.on("bs-maps.download-map", (args, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const map = checkMapDetail(args.map);
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        return maps.downloadMap(map, version);
    })()));
});

ipc.on("last-downloaded-map", (_, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    reply(maps.lastDownloadedMap$);
})

ipc.on("one-click-install-map", (args, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    reply(from((async () => maps.oneClickDownloadMap(checkMapDetail(args)))()));
});

ipc.on("register-maps-deep-link", (_, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    const { error, result } = tryit(() => maps.enableDeepLinks());

    if(error) {
        return reply(throwError(() => error));
    }

    reply(of(result));
});

ipc.on("unregister-maps-deep-link", (_, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    const { error, result } = tryit(() => maps.disableDeepLinks());

    if(error) {
        return reply(throwError(() => error));
    }

    reply(of(result));
});

ipc.on("is-map-deep-links-enabled", (_, reply) => {
    const maps = LocalMapsManagerService.getInstance();
    const { error, result } = tryit(() => maps.isDeepLinksEnabled());

    if(error) {
        return reply(throwError(() => error));
    }

    reply(of(result));
});

ipc.on("get-maps-info-from-cache", (args, reply) => {
    const songsCache = SongDetailsCacheService.getInstance();

    const res = (args ?? []).reduce((acc, hash) => {
        const songDetails = songsCache.getSongDetails(hash);

        if(songDetails){
            acc.push(songDetails);
        }

        return acc;
    }, [] as SongDetails[]);

    reply(of(res));

})
