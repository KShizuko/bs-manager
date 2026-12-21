import path from "path";
import { lstat, realpath, stat } from "fs/promises";
import { BSVersion } from "shared/bs-version.interface";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { isStrictlyInside } from "./version-folder.helpers";

// IPC arguments come from the renderer, which shows remote content (maps, mods, playlists) and must
// not be able to make main delete, write, link or open anything outside the folders main manages.

export const INVALID_IPC_ARGUMENT_CODE = "InvalidIpcArgument";

/** The message names the argument, never its value: values can be paths, URLs or file contents. */
export function invalidIpcArgument(argument: string): CustomError {
    return new CustomError(`Invalid IPC argument: ${argument}`, INVALID_IPC_ARGUMENT_CODE);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(item => typeof item === "string");
}

/**
 * True for an https URL without credentials whose host is one of `hosts` or a subdomain of one, on
 * the default port (any host and port when `hosts` is omitted).
 */
export function isHttpsUrl(value: unknown, hosts?: readonly string[]): value is string {
    if (typeof value !== "string") {
        return false;
    }

    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }

    if (url.protocol !== "https:" || url.username || url.password) {
        return false;
    }

    if (!hosts) {
        return true;
    }
    const host = url.hostname.toLowerCase();
    return !url.port && hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * Finds main's own entry for the installed version that the renderer's object refers to. The
 * renderer's object only selects: its BSVersion, folder name and store flags must match a version
 * main detected itself, and callers continue with main's entry, so no renderer field (name, path,
 * steam, oculus, BSManifest...) chooses a folder.
 */
export function findInstalledVersion(requested: unknown, installed: readonly BSVersion[]): BSVersion | undefined {
    if (!isRecord(requested) || typeof requested.BSVersion !== "string") {
        return undefined;
    }

    const name = requested.name ?? undefined;
    if (name !== undefined && typeof name !== "string") {
        return undefined;
    }

    const steam = requested.steam === true;
    const oculus = requested.oculus === true;

    return installed.find(version => (
        version.BSVersion === requested.BSVersion
        && (version.name ?? undefined) === name
        && !!version.steam === steam
        && !!version.oculus === oculus
    ));
}

function isAbsolutePathString(value: unknown): value is string {
    return typeof value === "string" && !value.includes("\0") && path.isAbsolute(value);
}

/**
 * Checks `candidate`, an absolute path from the renderer, before main deletes, writes, reads or
 * shows it: it must be an existing file or directory (not a link itself) whose real path is
 * strictly inside the real path of one of `roots`, the content folders main computed itself.
 * Resolving links first means neither `..` nor a link inside a root can lead out of it.
 * Returns `candidate` unchanged: as it isn't a link, it names the same entry as its real path.
 * Like resolveVersionFolder, this doesn't guard against a local attacker who swaps folders between
 * the check and the use.
 */
export async function resolvePathInRoots(candidate: unknown, roots: readonly (string | null | undefined)[], kind: "file" | "directory" | "any"): Promise<string> {
    if (!isAbsolutePathString(candidate)) {
        throw invalidIpcArgument("path");
    }

    const entry = await lstat(candidate).catch((): null => null);
    if (!entry || entry.isSymbolicLink() || (kind === "file" && !entry.isFile()) || (kind === "directory" && !entry.isDirectory())) {
        throw invalidIpcArgument("path");
    }

    const realCandidate = await realpath(candidate).catch((): null => null);
    const realRoots = await Promise.all(roots.filter((root): root is string => !!root).map(root => realpath(root).catch((): null => null)));

    if (!realCandidate || !realRoots.some(root => root && isStrictlyInside(root, realCandidate))) {
        throw invalidIpcArgument("path");
    }

    return candidate;
}

/**
 * Checks `relativeFolder`, a folder inside the version folder `root` that the renderer asks to link
 * or unlink, and returns it normalized. It must be relative, without `.` or `..` segments, and the
 * real path of its parent must stay inside the real version folder. The folder itself may already
 * be a link to the shared folder; the linker only ever removes such a link, not its target.
 */
export async function resolveRelativeFolder(root: string, relativeFolder: unknown): Promise<string> {
    if (typeof relativeFolder !== "string" || relativeFolder.includes("\0") || path.isAbsolute(relativeFolder) || path.win32.isAbsolute(relativeFolder)) {
        throw invalidIpcArgument("relativeFolder");
    }

    const segments = relativeFolder.split(/[\\/]+/).filter(segment => segment !== "");
    if (segments.length === 0 || segments.some(segment => segment === "." || segment === "..")) {
        throw invalidIpcArgument("relativeFolder");
    }

    const normalized = path.join(...segments);
    const [realRoot, realParent] = await Promise.all([
        realpath(root),
        realpath(path.dirname(path.join(root, normalized))),
    ]).catch((): never => {
        throw invalidIpcArgument("relativeFolder");
    });

    if (realParent !== realRoot && !isStrictlyInside(realRoot, realParent)) {
        throw invalidIpcArgument("relativeFolder");
    }

    return normalized;
}

/**
 * Keeps the paths of an import (files the user dropped or picked) that are existing regular files
 * with one of `extensions`, and leaves out the others, as the imports already skipped files they
 * don't handle. Imports only read these files; they are never deleted or overwritten.
 */
export async function filterUserPickedFiles(candidates: unknown, extensions: readonly string[]): Promise<string[]> {
    if (!Array.isArray(candidates)) {
        throw invalidIpcArgument("paths");
    }

    const accepted = await Promise.all(candidates.map(async candidate => {
        if (!isAbsolutePathString(candidate) || !extensions.includes(path.extname(candidate).toLowerCase())) {
            return null;
        }
        const stats = await stat(candidate).catch((): null => null);
        return stats?.isFile() ? candidate : null;
    }));

    return accepted.filter((candidate): candidate is string => candidate !== null);
}

/** What a dialog pick may be used for; a pick serves only the purpose the dialog was opened for. */
export type DialogPurpose = "export" | "import-version";

export const DIALOG_PURPOSES: readonly DialogPurpose[] = ["export", "import-version"];

/**
 * Paths the user just chose in main's own save and folder dialogs. Exports write only to such a
 * pick and import-version copies only from one, each pick is used once and only for its purpose,
 * and it expires soon, so the renderer can't make main write or import a path it named itself.
 */
export class DialogChoices {
    private static readonly MAX_CHOICES = 20;
    private static readonly TTL_MS = 2 * 60_000;

    private choices: { path: string; purpose: DialogPurpose; at: number }[] = [];

    public remember(paths: readonly string[], purpose: DialogPurpose, now = Date.now()): void {
        for (const chosen of paths) {
            if (isAbsolutePathString(chosen)) {
                this.choices.push({ path: path.resolve(chosen), purpose, at: now });
            }
        }
        this.choices.splice(0, Math.max(0, this.choices.length - DialogChoices.MAX_CHOICES));
    }

    /** Returns `candidate` and forgets it if the user just chose it for `purpose`; throws otherwise. */
    public take(candidate: unknown, purpose: DialogPurpose, now = Date.now()): string {
        this.choices = this.choices.filter(choice => now - choice.at <= DialogChoices.TTL_MS);
        const resolved = isAbsolutePathString(candidate) ? path.resolve(candidate) : undefined;
        const index = this.choices.findIndex(choice => choice.path === resolved && choice.purpose === purpose);
        if (index < 0) {
            throw invalidIpcArgument(purpose === "export" ? "destination" : "source");
        }
        return this.choices.splice(index, 1)[0].path;
    }
}

export const dialogChoices = new DialogChoices();
