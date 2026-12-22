import { readJSON } from "fs-extra";
import path from "path";
import { Supporter } from "shared/models/supporters/supporter.interface";
import { UtilsService } from "./utils.service";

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

        this.cache = await this.getLocalSupporters();
        return this.cache;
    }

    public getSupporters(): Promise<Supporter[]> {
        return this.loadSupporters();
    }
}
