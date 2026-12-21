import path from "path";
import { lstat, realpath } from "fs/promises";
import { CustomError } from "shared/models/exceptions/custom-error.class";

export const INVALID_VERSION_FOLDER_CODE = "InvalidVersionFolder";

function invalidVersionFolder(): CustomError {
    return new CustomError("Invalid version folder", INVALID_VERSION_FOLDER_CODE);
}

/**
 * Version folder names come from the version catalog, the renderer, imported folders and names the
 * user types, and the resulting path is deleted, renamed and written to.
 */
export function isValidVersionFolderName(name: unknown): name is string {
    return (
        typeof name === "string"
        && name.length > 0
        && name !== "."
        && name !== ".."
        && !/[/\\\0]/.test(name)
    );
}

export function isStrictlyInside(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Returns the path of the version folder `name` directly inside `versionsDirectory`, or throws an
 * InvalidVersionFolder CustomError. An existing entry may be a symlink or junction, so its real
 * path must stay inside the versions directory too; a dangling link is refused because writing
 * through it would create its target elsewhere.
 * This guards against hostile names and links from the catalog, the renderer or imported folders,
 * not against a local attacker who swaps the folder between this check and its use.
 */
export async function resolveVersionFolder(versionsDirectory: string, name: string): Promise<string> {
    if (!isValidVersionFolderName(name)) {
        throw invalidVersionFolder();
    }

    const root = path.resolve(versionsDirectory);
    const versionPath = path.join(root, name);
    if (path.dirname(versionPath) !== root) {
        throw invalidVersionFolder();
    }

    const exists = await lstat(versionPath).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") {
                return false;
            }
            throw error;
        }
    );
    if (!exists) {
        return versionPath;
    }

    const [realRoot, realVersionPath] = await Promise.all([realpath(root), realpath(versionPath)]).catch((): never => {
        throw invalidVersionFolder();
    });
    if (!isStrictlyInside(realRoot, realVersionPath)) {
        throw invalidVersionFolder();
    }

    return versionPath;
}
