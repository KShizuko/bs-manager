import { BSVersionLibService } from "./bs-version-lib.service";
import { BSVersion, BSVersionMetadata } from "shared/bs-version.interface";
import { InstallationLocationService } from "./installation-location.service";
import { SteamService } from "./steam.service";
import { BS_APP_ID, OCULUS_BS_BACKUP_DIR, OCULUS_BS_DIR } from "../constants";
import path from "path";
import { ConfigurationService } from "./configuration.service";
import { lstat, rename } from "fs/promises";
import log from "electron-log";
import { OculusService } from "./oculus.service";
import sanitize from "sanitize-filename";
import { Progression, copyDirectoryWithJunctions, deleteFolder, ensurePathNotAlreadyExist, getFoldersInFolder, rxCopy } from "../helpers/fs.helpers";
import { ReadStream, createReadStream, pathExists, pathExistsSync, readFile, writeFile } from "fs-extra";
import readline from "readline";
import { Observable, Subject, catchError, finalize, from, map, switchMap, throwError } from "rxjs";
import { BsStore } from "../../shared/models/bs-store.enum";
import { CustomError } from "../../shared/models/exceptions/custom-error.class";
import crypto from "crypto";
import { StaticConfigurationService } from "./static-configuration.service";
import { bsVersionTokenPattern, parseBSVersionCatalogEntry } from "../helpers/bs-version-catalog.helpers";
import { resolveVersionFolder } from "../helpers/version-folder.helpers";
import { findInstalledVersion } from "../helpers/ipc-arguments.helpers";

// Concurrent scans of a folder without metadata must not each write a different id (by folder path).
const pendingMetadataInits = new Map<string, Promise<BSVersionMetadata>>();

export class BSLocalVersionService {
    private static instance: BSLocalVersionService;

    private readonly CUSTOM_VERSIONS_KEY = "custom-versions";
    private readonly METADATA_FILE = "metadata.config";

    private readonly installLocationService: InstallationLocationService;
    private readonly steamService: SteamService;
    private readonly oculusService: OculusService;
    private readonly versionLibService: BSVersionLibService;
    private readonly configService: ConfigurationService;
    private readonly staticConfig: StaticConfigurationService;
    private readonly _loadedVersions$: Subject<BSVersion[]>;

    // IPC handlers resolve every version argument against the installed list. A scan reads every
    // version's globalgamemanagers, so concurrent and quick successive resolutions share one.
    private static readonly RESOLVE_CACHE_MS = 2000;
    // `at` is set when the scan has finished.
    private resolveCache: { at?: number; versions: Promise<BSVersion[]> } | null = null;
    private resolveCacheGeneration = 0;

    public static getInstance(): BSLocalVersionService {
        if (!BSLocalVersionService.instance) {
            BSLocalVersionService.instance = new BSLocalVersionService();
        }
        return BSLocalVersionService.instance;
    }

    private constructor() {
        this.installLocationService = InstallationLocationService.getInstance();
        this.steamService = SteamService.getInstance();
        this.oculusService = OculusService.getInstance();
        this.versionLibService = BSVersionLibService.getInstance();
        this.configService = ConfigurationService.getInstance();
        this.staticConfig = StaticConfigurationService.getInstance();

        this._loadedVersions$ = new Subject<BSVersion[]>();
    }

    private async getVersionFromGlobalGameManagerFile(versionFilePath: string): Promise<BSVersion> {

        if(!(await pathExists(versionFilePath))){
            log.info("globalgamemanagers file not found", versionFilePath);
            return null;
        }

        const versionsDict = [...(await this.versionLibService.getCachedVersions())].reverse().map(version => ({
            version,
            pattern: bsVersionTokenPattern(version.BSVersion),
        }));

        let stream: ReadStream;

        try{
            stream = createReadStream(versionFilePath);
            const rl = readline.createInterface({
                input: stream,
                crlfDelay: Infinity
            });

            for await (const line of rl) {
                for (const { version, pattern } of versionsDict) {
                    if (pattern.test(line)) {
                        stream.close();
                        // The cached catalog is shared, and callers add name, path and store flags to
                        // the result, so return a fresh copy in which catalog fields can't choose the
                        // folder or the store.
                        return parseBSVersionCatalogEntry(version);
                    }
                }
            }

        } catch(e) {
            log.error(e);
        } finally {
            stream?.close();
        }

        log.info("unable to get version from globalgamemanagers file", versionFilePath);

        return null;
    }

    public async getVersionOfBSFolder(
        bsPath: string,
        options?: {
            steam?: boolean;
            oculus?: boolean;
        }
    ): Promise<BSVersion>{

        log.info("getVersionOfBSFolder", bsPath, options);

        if(!bsPath){ return null; }

        const versionFilePath = path.join(bsPath, 'Beat Saber_Data', 'globalgamemanagers');
        const folderVersion = await this.getVersionFromGlobalGameManagerFile(versionFilePath);
        if(!folderVersion){ return null; }

        folderVersion.path = bsPath;

        if(options?.steam || options?.oculus){
            return {...folderVersion, ...options};
        }

        if(folderVersion.BSVersion !== path.basename(bsPath)){
            folderVersion.name = path.basename(bsPath);
        }

        const folderStats = await lstat(bsPath);
        if(folderStats.ino){
            folderVersion.ino = folderStats.ino;
        }


        let metadata = await this.getAllVersionMetadata(folderVersion);

        // Will be removed in future version. It just to prepare future features
        if(!metadata?.id){
            let init = pendingMetadataInits.get(bsPath);
            if(!init){
                const missing = metadata;
                // Read again inside the lock: another scan may have written it since our read.
                init = this.getAllVersionMetadata(folderVersion)
                    .then(current => (current?.id ? current : this.initVersionMetadata(folderVersion, missing ?? { store: BsStore.STEAM })))
                    .finally(() => pendingMetadataInits.delete(bsPath));
                pendingMetadataInits.set(bsPath, init);
            }
            metadata = await init;
        }
        folderVersion.metadata = metadata;

        const customVersion = this.getCustomVersions().find(customVersion => {
            return customVersion.BSVersion === folderVersion.BSVersion && customVersion.name === folderVersion.name;
        });

        folderVersion.color = customVersion?.color;

        return folderVersion;
    }

    private async writeVersionMetadata(version: BSVersion, metadata: BSVersionMetadata): Promise<void>{
        const versionPath = await this.getVersionPath(version);
        const metadataPath = path.join(versionPath, this.METADATA_FILE);
        return writeFile(metadataPath, JSON.stringify(metadata));
    }

    public initVersionMetadata(version: BSVersion, metadata: Omit<BSVersionMetadata, "id">): Promise<BSVersionMetadata>{
        const firstMetadata = { id: crypto.randomUUID(), ...metadata };
        return this.writeVersionMetadata(version, firstMetadata).then(() => firstMetadata).catch(err => {
            log.error("initVersionMetadata error", err);
            return firstMetadata;
        });
    }

    public getAllVersionMetadata(version: BSVersion): Promise<BSVersionMetadata>{
        return (async () => {
            const versionPath = await this.getVersionPath(version);
            const contents = await readFile(path.join(versionPath, this.METADATA_FILE), "utf-8");
            return JSON.parse(contents);
        })().catch(e => {
            log.warn("Error getAllVersionMetadata", e);
        });
    }

    private setCustomVersions(versions: BSVersion[]): void{
        this.configService.set(this.CUSTOM_VERSIONS_KEY, versions);
    }

    private addCustomVersion(version: BSVersion): void{
        this.setCustomVersions([...this.getCustomVersions() ?? [], version]);
    }

    private updateLastVersionLaunched(version: BSVersion, editedVersion: BSVersion): void {
        const lastVersion = this.staticConfig.get("last-version-launched");
        if (!lastVersion) {
            return;
        }

        if (
            version.BSVersion !== lastVersion.BSVersion
            || version.name !== lastVersion.name
            || version.steam !== lastVersion.steam
            || version.oculus !== lastVersion.oculus
        ) {
            return;
        }

        this.staticConfig.set("last-version-launched", editedVersion);
    }

    private getCustomVersions(): BSVersion[]{
        return this.configService.get<BSVersion[]>(this.CUSTOM_VERSIONS_KEY) || [];
    }

    private deleteCustomVersion(version: BSVersion): void{
        const customVersions = this.getCustomVersions() || [];
        this.setCustomVersions(customVersions.filter(v => (v.name !== version.name || v.BSVersion !== version.BSVersion || v.color !== version.color)));
    }


    /**
     * Return path of a version even if it's not installed.
     * @param {BSVersion} version
     * @returns {Promise<string>}
     */
    public async getVersionPath(version: BSVersion): Promise<string>{
        if(version.steam){ return this.steamService.getGameFolder(BS_APP_ID, "Beat Saber") }
        if(version.oculus){ return this.oculusService.tryGetGameFolder([OCULUS_BS_DIR, OCULUS_BS_BACKUP_DIR]); }

        // Throws InvalidVersionFolder for a name that could leave the versions directory, so a
        // hostile name can't be deleted, renamed, written to or opened outside it.
        return resolveVersionFolder(
            this.installLocationService.versionsDirectory(),
            this.getVersionFolder(version)
        );
    }

    /**
     * Return path of an installed version. Returns null if not found.
     * @param {BSVersion} version
     * @returns {Promise<string>}
     */
    public async getInstalledVersionPath(version: BSVersion): Promise<string>{
        const versionPath = await this.getVersionPath(version);
        if(await pathExists(versionPath)){ return versionPath; }

        const versionFolders = await getFoldersInFolder(this.installLocationService.versionsDirectory());

        for(const folder of versionFolders){
            const stats = await lstat(folder);
            if(stats.ino === version.ino){
                // The listing includes links to folders, so the match must stay inside the
                // versions directory as well.
                return resolveVersionFolder(this.installLocationService.versionsDirectory(), path.basename(folder));
            }
        }

        return null;
    }

    public getVersionFolder(version: BSVersion): string{
        return version.name ?? version.BSVersion;
    }

    private async getSteamVersion(): Promise<BSVersion> {
        const steamBsFolder = await this.steamService.getGameFolder(BS_APP_ID, "Beat Saber");

        if (!steamBsFolder) {
            throw new Error("No Beat Saber Steam version found");
        }

        if (!(await pathExists(steamBsFolder))) {
            throw new Error(`Beat Saber Steam version not found in "${steamBsFolder}"`);
        }

        return this.getVersionOfBSFolder(steamBsFolder, { steam: true });
    }

    private async getOculusVersion(): Promise<BSVersion> {
        const oculusBsFolder = await this.oculusService.tryGetGameFolder([OCULUS_BS_DIR, OCULUS_BS_BACKUP_DIR]);

        if (!oculusBsFolder) {
            return null;
        }

        return this.getVersionOfBSFolder(oculusBsFolder, { oculus: true });
    }

    public async getInstalledVersions(): Promise<BSVersion[]> {
        const versions: BSVersion[] = [];
        const generation = this.resolveCacheGeneration;

        const steamVersion = await this.getSteamVersion().catch(e => {
            log.error("Unable to get original Steam version", e);
            return null;
        });

        if (steamVersion) {
            versions.push(steamVersion);
        }

        const oculusVersion = await this.getOculusVersion().catch(e => {
            log.error("unable to get original Oculus version", e);
        });

        if (oculusVersion) {
            versions.push(oculusVersion);
        }

        if (!(await pathExists(this.installLocationService.versionsDirectory()))) {
            return versions;
        }

        const folderInInstallation = await getFoldersInFolder(this.installLocationService.versionsDirectory());

        log.info("Finded versions folders", folderInInstallation);

        for (const f of folderInInstallation) {

            // Checked before the folder is read: one whose name or link target leaves the versions
            // directory is never read, written to (metadata) or listed.
            const confined = await resolveVersionFolder(this.installLocationService.versionsDirectory(), path.basename(f)).then(() => true, e => {
                log.warn("Ignoring version folder outside the versions directory", f, e);
                return false;
            });
            if(!confined){ continue; }

            const version = await this.getVersionOfBSFolder(f).catch(e => {
                log.error("unable to get version of folder", f, e);
            });

            if(!version){ continue; }

            versions.push(version);
        };

        this.setCustomVersions(versions.filter(v => !!v.color));

        this._loadedVersions$.next(versions);

        // The freshest list, e.g. the renderer's refresh after a download, serves later resolutions,
        // unless the folders changed while it was scanned.
        if(generation === this.resolveCacheGeneration){
            this.resolveCache = { at: Date.now(), versions: Promise.resolve([...versions]) };
        }

        return versions;
    }

    private installedVersionsForResolve(): Promise<BSVersion[]> {
        const cached = this.resolveCache;
        // A running scan is shared however long it takes; a finished one serves for RESOLVE_CACHE_MS.
        if(cached && (cached.at === undefined || Date.now() - cached.at <= BSLocalVersionService.RESOLVE_CACHE_MS)){
            return cached.versions;
        }

        const entry: { at?: number; versions: Promise<BSVersion[]> } = { versions: null };
        entry.versions = this.getInstalledVersions().then(list => {
            entry.at = Date.now();
            return [...list];
        });
        this.resolveCache = entry;
        entry.versions.catch(() => {
            if(this.resolveCache === entry){ this.resolveCache = null; }
        });
        return entry.versions;
    }

    /**
     * Called after every change to the version folders (uninstall, rename, clone, import, download,
     * installation folder moved), so no resolution sees the old list.
     */
    public forgetResolveCache(): void {
        this.resolveCacheGeneration++;
        this.resolveCache = null;
    }

    /**
     * Main's own entry for the installed version an IPC argument refers to (see findInstalledVersion),
     * so IPC handlers never act on the renderer's object. Throws VersionNotFound otherwise.
     */
    public async resolveInstalledVersion(requested: unknown): Promise<BSVersion> {
        const version = findInstalledVersion(requested, await this.installedVersionsForResolve());
        if(!version){ throw new CustomError("Version not found", "VersionNotFound"); }
        return version;
    }

    /** Like resolveInstalledVersion, but no version (null or undefined) means the shared content. */
    public async resolveOptionalInstalledVersion(requested: unknown): Promise<BSVersion | undefined> {
        return requested === undefined || requested === null ? undefined : this.resolveInstalledVersion(requested);
    }

    public async deleteVersion(version: BSVersion): Promise<void>{
        if(version.steam || version.oculus){ throw new CustomError("BSManager is not able to delete official Beat Saber versions", "CantDeleteOfficialVersion"); }
        const versionFolder = await this.getVersionPath(version);
        if(!(await pathExists(versionFolder))){ throw new CustomError("Version not found", "VersionNotFound"); }

        return deleteFolder(versionFolder).finally(() => this.forgetResolveCache());
    }

    public async editVersion(version: BSVersion, name: string, color: string): Promise<BSVersion>{
        if(version.steam || version.oculus){ throw new CustomError("Do not edit official Beat Saber versions", "CantEditSteam") }
        const oldPath = await this.getVersionPath(version);
        const editedVersion: BSVersion = version.BSVersion === name
            ? {...version, name: undefined, color}
            : {...version, name: sanitize(name), color};
        const newPath = await this.getVersionPath(editedVersion);

        if(oldPath === newPath){
            this.deleteCustomVersion(version);
            this.addCustomVersion(editedVersion);
            this.updateLastVersionLaunched(version, editedVersion);
            this.forgetResolveCache();
            return editedVersion;
        }

        if(pathExistsSync(newPath)){
            throw new CustomError("Unable to edit the version, path already exist", "VersionAlreadExist");
        }

        return rename(oldPath, newPath).then(() => {
            this.deleteCustomVersion(version);
            this.addCustomVersion(editedVersion);
            this.updateLastVersionLaunched(version, editedVersion);
            this.forgetResolveCache();
            return editedVersion;
        }).catch((err: Error) => {
            this.forgetResolveCache();
            log.error("edit version error", err, version, name, color);
            throw CustomError.fromError(err, "CantRename");
        });
    }

    public async cloneVersion(version: BSVersion, name: string, color: string): Promise<BSVersion>{
        const originPath = await this.getVersionPath(version);
        const cloneVersion: BSVersion = version.BSVersion === name
            ? {...version, name: undefined, color, steam: false, oculus: false}
            : {...version, name: sanitize(name), color, steam: false, oculus: false};
        const newPath = await this.getVersionPath(cloneVersion);

        if(pathExistsSync(newPath)){
            throw new CustomError("Unable to clone the version, path already exist", "VersionAlreadExist");
        }

        if(originPath === newPath){
            this.deleteCustomVersion(version);
            this.addCustomVersion(cloneVersion);
        }

        return copyDirectoryWithJunctions(originPath, newPath).then(() => {
            this.addCustomVersion(cloneVersion);
            this.forgetResolveCache();
            return cloneVersion;
        }).catch((err: Error) => {
            // A partial copy may be in the versions directory.
            this.forgetResolveCache();
            log.error("Error occured while cloning the version", err, version, name, color);
            throw CustomError.fromError(err, "CantClone");
        })
    }

    public importVersion(opt: ImportVersionOptions): Observable<Progression<BSVersion>>{
        const { fromPath, store } = opt;

        let failed = false;
        let versionDest:  {version: BSVersion, dest: string} = null;

        return from(this.getVersionOfBSFolder(fromPath)).pipe(
            map(version => version || CustomError.throw(new Error("Unable to get BS version of path"), "NOT_BS_FOLDER")),
            switchMap(version => this.getVersionPath(version).then(dest => ({version, dest}))),
            switchMap(({version, dest}) => ensurePathNotAlreadyExist(dest).then(uniquePath => {
                const res = dest === uniquePath ? {version, dest} : {version: {...version, name: path.basename(uniquePath)}, dest: uniquePath} as {version: BSVersion, dest: string};
                versionDest = res;
                return res;
            })),
            switchMap(({version, dest}) => rxCopy(fromPath, dest, { dereference: true }).pipe(
                map(progress => ({...progress, data: version}))
            )),
            catchError(err => {
                failed = true;
                return throwError(() => err);
            }),
            finalize(async () => {
                if(!failed){
                    await this.initVersionMetadata(versionDest.version, { store });
                }
                // Also after a failure: a partial copy may be in the versions directory.
                this.forgetResolveCache();
            })
        );
    }

    public get loadedVersions$(): Observable<BSVersion[]>{
        return this._loadedVersions$.asObservable();
    }
}

export interface ImportVersionOptions {
    fromPath: string;
    store: BsStore
}
