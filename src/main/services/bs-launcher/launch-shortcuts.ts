import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import equal from "fast-deep-equal";
import { BSVersion } from "shared/bs-version.interface";
import { LaunchOption } from "shared/models/bs-launch";
import { LaunchMod, LaunchMods } from "shared/models/bs-launch/launch-option.interface";

// Shortcuts that BSManager creates start `BSManager --launch=<id>`. The id only names a record saved
// in userData when the shortcut was created, so whatever starts BSManager with an id can't choose a
// command, executable, path or environment value. Only the user's own Steam library entries and
// desktop files carry ids: BSManager no longer registers a URL scheme that would launch. A shortcut
// launch applies the launch command the user confirmed for that version (launch-commands.ts),
// read by main at launch time; the record never holds one.

export const LAUNCH_SHORTCUT_SWITCH = "--launch";

const ID_BYTES = 16;
const ID_PATTERN = /^[0-9a-f]{32}$/;
const BS_VERSION_PATTERN = /^\d{1,4}(\.\d{1,4}){1,3}[0-9A-Za-z]{0,8}$/;
const MAX_FOLDER_NAME_LENGTH = 255;
const FILE_SCHEMA = 1;

// The launch mods the version page and the shortcut dialog offer, and the only ones main accepts
// from the renderer for any launch. Launch commands and environment values are deliberately not
// shortcut options; skip_steam is a legacy option with no UI.
export const SHORTCUT_LAUNCH_MODS: readonly LaunchMod[] = [
    LaunchMods.OCULUS,
    LaunchMods.FPFC,
    LaunchMods.DEBUG,
    LaunchMods.EDITOR,
    LaunchMods.PROTON_LOGS,
    LaunchMods.PARALLEL_VIEWS,
];

export type LaunchShortcutRecord = {
    version: {
        BSVersion: string;
        name?: string;
        ino?: number;
        steam?: true;
        oculus?: true;
    };
    launchMods: LaunchMod[];
};

export type LaunchShortcutRequest = { requested: false } | { requested: true; id?: string };

export function newLaunchShortcutId(): string {
    return randomBytes(ID_BYTES).toString("hex");
}

export function isLaunchShortcutId(value: unknown): value is string {
    return typeof value === "string" && ID_PATTERN.test(value);
}

// One argv token, so Chromium's reordering of switches before loose arguments can't split it.
export function launchShortcutArgument(id: string): string {
    if (!isLaunchShortcutId(id)) { throw new Error("Invalid launch shortcut id"); }
    return `${LAUNCH_SHORTCUT_SWITCH}=${id}`;
}

export function findLaunchShortcutRequest(argv: readonly string[]): LaunchShortcutRequest {
    const values: string[] = [];
    argv.forEach((arg, index) => {
        if (typeof arg !== "string") { return; }
        if (arg === LAUNCH_SHORTCUT_SWITCH) {
            values.push(argv[index + 1] ?? "");
        } else if (arg.startsWith(`${LAUNCH_SHORTCUT_SWITCH}=`)) {
            values.push(arg.slice(LAUNCH_SHORTCUT_SWITCH.length + 1));
        }
    });

    if (!values.length) { return { requested: false }; }
    // Several ids are ambiguous: launch nothing rather than guess.
    if (values.length > 1 || !isLaunchShortcutId(values[0])) { return { requested: true }; }
    return { requested: true, id: values[0] };
}

// Shortcuts from older versions pass `bsmanager://launch?...`; they are ignored, never parsed.
export function isLegacyBsmLink(arg: string): boolean {
    return /^bsmanager:/i.test(arg);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        && Object.getPrototypeOf(value) === Object.prototype;
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
    return Object.keys(value).every(key => keys.includes(key));
}

function isFolderName(value: unknown): value is string {
    if (typeof value !== "string" || !value.length || value.length > MAX_FOLDER_NAME_LENGTH) { return false; }
    if (value === "." || value === "..") { return false; }
    return Array.from(value).every(char => {
        const code = char.codePointAt(0);
        return code > 0x1f && code !== 0x7f && char !== "/" && char !== "\\";
    });
}

/**
 * Validates a saved shortcut record. Only the keys below are accepted, so a record with a command,
 * environment, path or any other field is rejected as a whole. Returns a fresh copy.
 */
export function parseLaunchShortcutRecord(value: unknown): LaunchShortcutRecord | null {
    if (!isPlainObject(value) || !hasOnlyKeys(value, ["version", "launchMods"])) { return null; }

    const { version, launchMods } = value;
    if (!isPlainObject(version) || !hasOnlyKeys(version, ["BSVersion", "name", "ino", "steam", "oculus"])) { return null; }
    if (typeof version.BSVersion !== "string" || !BS_VERSION_PATTERN.test(version.BSVersion)) { return null; }
    if (version.name !== undefined && !isFolderName(version.name)) { return null; }
    if (version.ino !== undefined && !(Number.isSafeInteger(version.ino) && (version.ino as number) > 0)) { return null; }
    if (version.steam !== undefined && version.steam !== true) { return null; }
    if (version.oculus !== undefined && version.oculus !== true) { return null; }
    if (version.steam && version.oculus) { return null; }

    if (!Array.isArray(launchMods) || !launchMods.every(mod => SHORTCUT_LAUNCH_MODS.includes(mod))) { return null; }

    return {
        version: {
            BSVersion: version.BSVersion as string,
            ...(version.name !== undefined ? { name: version.name as string } : {}),
            ...(version.ino !== undefined ? { ino: version.ino as number } : {}),
            ...(version.steam ? { steam: true as const } : {}),
            ...(version.oculus ? { oculus: true as const } : {}),
        },
        launchMods: [...new Set(launchMods as LaunchMod[])],
    };
}

/**
 * Builds the record for a shortcut. The command and any other launch option field are dropped,
 * and launch mods outside the allow-list are left out.
 */
export function launchShortcutRecordFrom(launchOption: LaunchOption): LaunchShortcutRecord | null {
    if (!launchOption?.version) { return null; }
    const { version } = launchOption;

    return parseLaunchShortcutRecord({
        version: {
            BSVersion: version.BSVersion,
            ...(version.name ? { name: version.name } : {}),
            ...(Number.isSafeInteger(version.ino) && version.ino > 0 ? { ino: version.ino } : {}),
            ...(version.steam === true ? { steam: true } : {}),
            ...(version.oculus === true ? { oculus: true } : {}),
        },
        launchMods: (Array.isArray(launchOption.launchMods) ? launchOption.launchMods : [])
            .filter(mod => SHORTCUT_LAUNCH_MODS.includes(mod)),
    });
}

/**
 * Picks the installed version a record refers to, from the versions main found on disk. The record
 * itself never becomes a path. Returns null when the version is no longer installed.
 */
export function resolveLaunchShortcut(record: LaunchShortcutRecord, installedVersions: readonly BSVersion[]): LaunchOption | null {
    const { version } = record;

    const installed = (() => {
        if (version.steam) { return installedVersions.find(v => v.steam); }
        if (version.oculus) { return installedVersions.find(v => v.oculus); }

        const managed = installedVersions.filter(v => !v.steam && !v.oculus);
        const folder = version.name ?? version.BSVersion;
        // The inode finds a version folder that was renamed after the shortcut was created.
        return managed.find(v => (v.name ?? v.BSVersion) === folder)
            ?? (version.ino ? managed.find(v => v.ino === version.ino) : undefined);
    })();

    if (!installed) { return null; }
    return { version: installed, launchMods: [...record.launchMods] };
}

export async function writeAtomically(destination: string, data: string): Promise<void> {
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
        const file = await open(temporary, "wx", 0o600);
        try {
            await file.writeFile(data);
            // On disk before the rename, so a crash can't leave an empty file in its place
            await file.sync();
        } finally {
            await file.close();
        }
        await rename(temporary, destination);
    } finally {
        await rm(temporary, { force: true });
    }
}

type SavedShortcuts = {
    shortcuts: Map<string, LaunchShortcutRecord>;
    // False when the file exists but couldn't be read entirely: corrupt, empty, a newer format, or
    // records this version rejects. Such a file is set aside before writing, never overwritten.
    intact: boolean;
};

export class LaunchShortcutStore {

    private writes: Promise<unknown> = Promise.resolve();

    public constructor(private readonly filePath: string) {}

    public async get(id: string): Promise<LaunchShortcutRecord | null> {
        if (!isLaunchShortcutId(id)) { return null; }
        return (await this.read()).shortcuts.get(id) ?? null;
    }

    /** Saves a record and returns its id; an identical saved record keeps its existing id. */
    public add(record: LaunchShortcutRecord): Promise<string> {
        const added = this.writes.then(async () => {
            const valid = parseLaunchShortcutRecord(record);
            if (!valid) { throw new Error("Invalid launch shortcut record"); }

            const { shortcuts, intact } = await this.read();
            const existing = Array.from(shortcuts).find(([, saved]) => equal(saved, valid));
            if (existing && intact) { return existing[0]; }

            if (!intact) {
                const aside = `${this.filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
                await rename(this.filePath, aside);
                log.warn("Moved an unreadable launch shortcut file aside to", aside);
            }

            const id = existing?.[0] ?? newLaunchShortcutId();
            shortcuts.set(id, valid);

            await writeAtomically(this.filePath, JSON.stringify({
                schema: FILE_SCHEMA,
                shortcuts: Object.fromEntries(shortcuts),
            }, null, 2));
            return id;
        });
        this.writes = added.catch(() => undefined);
        return added;
    }

    private async read(): Promise<SavedShortcuts> {
        const shortcuts = new Map<string, LaunchShortcutRecord>();

        let raw: string;
        try {
            raw = await readFile(this.filePath, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === "ENOENT") { return { shortcuts, intact: true }; }
            throw error;
        }

        let saved: unknown;
        try {
            saved = JSON.parse(raw);
        } catch {
            log.error("Launch shortcut file is not valid JSON; its shortcuts are ignored");
            return { shortcuts, intact: false };
        }

        if (!isPlainObject(saved) || saved.schema !== FILE_SCHEMA || !isPlainObject(saved.shortcuts)) {
            log.error("Launch shortcut file has an unknown format; its shortcuts are ignored");
            return { shortcuts, intact: false };
        }

        let intact = true;
        for (const [id, value] of Object.entries(saved.shortcuts)) {
            const record = parseLaunchShortcutRecord(value);
            if (isLaunchShortcutId(id) && record) {
                shortcuts.set(id, record);
            } else {
                intact = false;
            }
        }
        if (!intact) { log.error("Launch shortcut file has invalid records; they are ignored"); }

        return { shortcuts, intact };
    }
}
