import { UtilsService } from "./utils.service";
import path from "path";
import { BSVersion } from "shared/bs-version.interface";
import { readJSON } from "fs-extra";
import log from "electron-log";
import { Observable, defer } from "rxjs";

function isBSVersion(value: unknown): value is BSVersion {
    return (
        typeof value === "object"
        && value !== null
        && "BSVersion" in value
        && typeof value.BSVersion === "string"
        && value.BSVersion.length > 0
    );
}

function isBSVersionCatalog(value: unknown): value is BSVersion[] {
    return Array.isArray(value) && value.every(isBSVersion);
}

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

    // Only the list in the package: a copy an earlier BSManager stored in the user's data ("versions"
    // on Linux) is never refreshed anymore and would hide the versions a newer package adds.
    private async getLocalVersions(): Promise<unknown> {
        return readJSON(this.getVersionsFilePath());
    }

    public getCachedVersions(): Promise<BSVersion[]> {
        if (this.cachedVersions !== null) {
            return Promise.resolve(this.cachedVersions);
        }

        if (this.loadPromise === null) {
            this.loadPromise = this.getLocalVersions()
                .then(versions => {
                    if (!isBSVersionCatalog(versions)) {
                        log.error("Ignoring an invalid local Beat Saber versions catalog");
                        this.cachedVersions = [];
                        return this.cachedVersions;
                    }

                    this.cachedVersions = versions;
                    return this.cachedVersions;
                })
                .catch(error => {
                    log.error("Unable to load the local Beat Saber versions catalog", error);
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
