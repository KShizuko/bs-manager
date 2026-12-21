import { readFile } from "node:fs/promises";
import log from "electron-log";
import { BSVersion } from "shared/bs-version.interface";
import { hasHiddenCharacters } from "main/helpers/displayable-text.helpers";
import { writeAtomically } from "./launch-shortcuts";

// The free-form launch command of the Launch tab can set environment values and start any program,
// so main owns it: it is saved per version only after the user confirmed its exact text in a main
// dialog, and every launch (Play and shortcuts) reads it from here. No launch IPC accepts one.

export const MAX_LAUNCH_COMMAND_LENGTH = 1000;
const MAX_KEY_LENGTH = 300;
const FILE_SCHEMA = 1;

/**
 * The key of a version's command: the installed version main found (never a renderer path), by
 * store or by its folder name. A renamed folder loses its command until it is confirmed again.
 */
export function launchCommandKey(version: BSVersion): string {
    if (version.steam) { return "steam"; }
    if (version.oculus) { return "oculus"; }
    return `folder:${version.name ?? version.BSVersion}`;
}

function isLaunchCommandKey(value: string): boolean {
    return value.length <= MAX_KEY_LENGTH
        && (value === "steam" || value === "oculus" || (value.startsWith("folder:") && value.length > "folder:".length));
}

/**
 * Whether a command can be saved. It is refused, rather than cleaned, when it holds a character the
 * confirmation dialog would hide, so what the user confirms is exactly what is saved.
 */
export function isStorableLaunchCommand(value: unknown): value is string {
    return typeof value === "string"
        && value.length <= MAX_LAUNCH_COMMAND_LENGTH
        && value === value.trim()
        && !hasHiddenCharacters(value);
}

export class LaunchCommandStore {

    private writes: Promise<unknown> = Promise.resolve();

    public constructor(private readonly filePath: string) {}

    public async get(key: string): Promise<string | undefined> {
        await this.writes;
        return (await this.read()).get(key);
    }

    /** Saves the confirmed command of a version; an empty command removes it. */
    public set(key: string, command: string): Promise<void> {
        const saved = this.writes.then(async () => {
            if (!isLaunchCommandKey(key) || !isStorableLaunchCommand(command)) {
                throw new Error("Invalid launch command");
            }

            const commands = await this.read();
            if (command) {
                commands.set(key, command);
            } else {
                commands.delete(key);
            }

            await writeAtomically(this.filePath, JSON.stringify({
                schema: FILE_SCHEMA,
                commands: Object.fromEntries(commands),
            }, null, 2));
        });
        this.writes = saved.catch(() => undefined);
        return saved;
    }

    // An unreadable file or entry counts as no command: the user confirms the command again.
    private async read(): Promise<Map<string, string>> {
        const commands = new Map<string, string>();

        let raw: string;
        try {
            raw = await readFile(this.filePath, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === "ENOENT") { return commands; }
            throw error;
        }

        let saved: unknown;
        try {
            saved = JSON.parse(raw);
        } catch {
            log.error("Launch command file is not valid JSON; its commands are ignored");
            return commands;
        }

        const isObject = (value: unknown): value is Record<string, unknown> => (
            typeof value === "object" && value !== null && !Array.isArray(value)
        );
        if (!isObject(saved) || saved.schema !== FILE_SCHEMA || !isObject(saved.commands)) {
            log.error("Launch command file has an unknown format; its commands are ignored");
            return commands;
        }

        for (const [key, command] of Object.entries(saved.commands)) {
            if (isLaunchCommandKey(key) && isStorableLaunchCommand(command) && command) {
                commands.set(key, command);
            } else {
                log.error("Ignored an invalid entry in the launch command file");
            }
        }
        return commands;
    }
}
