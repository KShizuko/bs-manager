import { readJSON } from "fs-extra";
import path from "path";
import log from "electron-log";
import { Supporter } from "shared/models/supporters/supporter.interface";
import { UtilsService } from "./utils.service";

// Only the supporters list bundled with the release is shown: remote JSON is not fetched at runtime.
export class SupportersService {
    private readonly PATREONS_FILE = "patreons.json";

    private static instance: SupportersService;

    private cache: Supporter[];

    private readonly utilsService: UtilsService;

    public static getInstance(): SupportersService {
        if (!SupportersService.instance) {
            SupportersService.instance = new SupportersService();
        }
        return SupportersService.instance;
    }

    private constructor() {
        this.utilsService = UtilsService.getInstance();
    }

    private async getLocalSupporters(): Promise<Supporter[]> {
        const patreonsPath = path.join(this.utilsService.getAssestsJsonsPath(), this.PATREONS_FILE);
        return readJSON(patreonsPath);
    }

    private async loadSupporters(): Promise<Supporter[]> {
        if (!!this.cache && this.cache.length) {
            return this.cache;
        }

        this.cache = await this.getLocalSupporters().catch((error): Supporter[] => {
            log.error("Unable to load the bundled supporters list", error);
            return [];
        });
        return this.cache;
    }

    public getSupporters(): Promise<Supporter[]> {
        return this.loadSupporters();
    }
}
