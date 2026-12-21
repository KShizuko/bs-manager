import { UtilsService } from "./utils.service";
import path from "path";
import { BSVersion } from "shared/bs-version.interface";
import { readJSON } from "fs-extra";
import log from "electron-log";
import { Observable, defer } from "rxjs";
import { parseBSVersionCatalog } from "../helpers/bs-version-catalog.helpers";

// The version catalog decides which builds are downloaded and which folders versions live in,
// so only the copy bundled with the release is used: it is never fetched or rewritten at runtime.
export class BSVersionLibService {
    private readonly VERSIONS_FILE: string = "bs-versions.json";

    private static instance: BSVersionLibService;

    private readonly utilsService: UtilsService;

    private cachedVersions: BSVersion[] | null = null;
    private loadPromise: Promise<BSVersion[]> | null = null;

    private constructor() {
        this.utilsService = UtilsService.getInstance();
    }

    public static getInstance(): BSVersionLibService {
        if (!BSVersionLibService.instance) {
            BSVersionLibService.instance = new BSVersionLibService();
        }
        return BSVersionLibService.instance;
    }

    private getVersionsFilePath(): string {
        return path.join(this.utilsService.getAssestsJsonsPath(), this.VERSIONS_FILE);
    }

    private getLocalVersions(): Promise<unknown> {
        return readJSON(this.getVersionsFilePath());
    }

    public getCachedVersions(): Promise<BSVersion[]> {
        if (this.cachedVersions !== null) {
            return Promise.resolve(this.cachedVersions);
        }

        if (this.loadPromise === null) {
            this.loadPromise = this.getLocalVersions()
                .then(catalog => {
                    const versions = parseBSVersionCatalog(catalog);
                    if (versions === null) {
                        log.error("Ignoring an invalid bundled Beat Saber versions catalog");
                        this.cachedVersions = [];
                        return this.cachedVersions;
                    }

                    const refused = (catalog as unknown[]).length - versions.length;
                    if (refused > 0) {
                        log.error(`Ignoring ${refused} invalid or duplicate entries of the bundled Beat Saber versions catalog`);
                    }

                    this.cachedVersions = versions;
                    return this.cachedVersions;
                })
                .catch(error => {
                    log.error("Unable to load the bundled Beat Saber versions catalog", error);
                    this.cachedVersions = [];
                    return this.cachedVersions;
                })
                .finally(() => {
                    this.loadPromise = null;
                });
        }

        return this.loadPromise;
    }

    public getAvailableVersions$(): Observable<BSVersion[]> {
        return defer(() => this.getCachedVersions());
    }

    public async getVersionDetails(version: string): Promise<BSVersion> {
        const versions = await this.getCachedVersions();
        return versions.find(v => v.BSVersion === version);
    }
}
