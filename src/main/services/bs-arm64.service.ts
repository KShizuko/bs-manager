import path from "node:path";
import crypto from "node:crypto";
import { app } from "electron";
import fs from "fs-extra";
import log from "electron-log";
import { Observable } from "rxjs";
import { BSVersion } from "shared/bs-version.interface";
import {
    BS_ARM64_RELEASE,
    BsArm64Error,
    BsArm64ModsUnavailable,
    BsArm64InstallOptions,
    BsArm64Progress,
    BsArm64Release,
    BsArm64Status,
    BsArm64Unsupported,
} from "shared/models/bs-arm64/bs-arm64.model";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { BSLaunchError } from "shared/models/bs-launch";
import { tryit } from "shared/helpers/error.helpers";
import { BsmShellLog, bsmSpawn } from "main/helpers/os.helpers";
import { IS_FLATPAK } from "main/constants";
import { BSLocalVersionService } from "./bs-local-version.service";
import { LinuxService } from "./linux.service";
import { UtilsService } from "./utils.service";
import { BsModsManagerService } from "./mods/bs-mods-manager.service";

// Written by the installer; present = the instance has the ARM64 files (bs-arm64 docs/INSTALL.md,
// "For launchers"). An imported instance can bring its own, so it only decides whether the bundled
// installer is asked, never what runs.
const INSTALLED_FILE = path.join(".bs-arm64", "installed");

// The part of `bs-arm64.sh status --json` BSManager uses (bs-arm64 docs/INSTALL.md, "For launchers")
export type BsArm64ScriptStatus = {
    installed: boolean;
    mods: boolean;
    // Launch works without installing again (Proton unchanged since install)
    ready: boolean;
    // Tag of the release that patched the instance; null when it's unknown
    installedRelease?: string | null;
    // Proton build the instance was patched for (null when it's unknown), and the selected one
    installedProton?: string | null;
    protonBuild?: string;
};

/** The `result` line of a `--json` run of the installer. */
export function parseBsArm64Result(lines: string[]): BsArm64ScriptStatus | undefined {
    for (const line of [...lines].reverse()) {
        try {
            const parsed = JSON.parse(line);
            if (parsed?.type === "result") {
                return parsed;
            }
        } catch {
            // not a JSON line
        }
    }
    return undefined;
}

// Proton's version file says e.g. "proton-11.0-2c-arm64" for the tag "proton-11.0-2c"
function isBuildOfProtonTag(protonBuild: string, protonTag: string): boolean {
    return protonBuild === protonTag || protonBuild.startsWith(`${protonTag}-`);
}

/** The bundled file to install for the given Proton build; undefined if the release has none for it. */
export function findBsArm64Artifact(release: BsArm64Release, protonBuild: string | undefined): string | undefined {
    if (!protonBuild) {
        return undefined;
    }
    return Object.entries(release.protonVersions).find(([protonTag]) => isBuildOfProtonTag(protonBuild, protonTag))?.[1];
}

/** Why mod support can't be installed: no BSIPA, or one the release wasn't tested with. */
export function bsArm64ModsUnavailable(release: BsArm64Release, bsipaVersion: string | undefined): BsArm64ModsUnavailable | undefined {
    if (!bsipaVersion) {
        return BsArm64ModsUnavailable.NO_BSIPA;
    }
    return release.bsipaVersions.includes(bsipaVersion) ? undefined : BsArm64ModsUnavailable.BSIPA_NOT_SUPPORTED;
}

/**
 * Whether BSIPA in this instance is (partly) its x64 build again, which the ARM64 game can't load.
 * Installing or updating BSIPA does that, and the installer's `status` doesn't look for it. The
 * rules are the installer's own: its winhttp.dll, and the MonoMod.Core builds it replaces.
 */
export async function hasX64ModLoader(versionPath: string, releaseDir: string): Promise<boolean> {
    const readInstalled = (file: string) => fs.readFile(path.join(versionPath, file)).catch((): undefined => undefined);

    const doorstop = await readInstalled("winhttp.dll");
    if (!doorstop) {
        return false; // no BSIPA
    }
    if (!doorstop.equals(await fs.readFile(path.join(releaseDir, "winhttp.dll")))) {
        return true;
    }

    const monoMod = await readInstalled(path.join("Libs", "MonoMod.Core.dll"));
    const pins = await fs.readFile(path.join(releaseDir, "versions.env"), "utf8");
    const replaced = /^MONOMOD_CORE_MATCH="(.+)"$/m.exec(pins)?.[1];
    if (!replaced) {
        // A release that changed this rule needs a matching change here, not a check that always passes
        throw new Error("The bs-arm64 release doesn't say which MonoMod.Core builds it replaces");
    }
    return !!monoMod && new RegExp(replaced).test(monoMod.toString("latin1"));
}

// No shell: the paths (version folder, prefix, release) are plain arguments
function run(file: string, args: string[], progress: (p: BsArm64Progress) => void, input?: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = bsmSpawn(file, {
            args,
            log: BsmShellLog.Command,
            flatpak: { host: IS_FLATPAK },
        });
        let lastError = "";
        const forward = (data: Buffer, isError: boolean) => {
            for (const line of data.toString().split("\n").map(l => l.trimEnd()).filter(Boolean)) {
                if (isError) {
                    log.warn("bs-arm64:", line);
                    lastError = line;
                } else {
                    log.info("bs-arm64:", line);
                }
                progress({ log: line });
            }
        };
        child.stdout?.on("data", d => forward(d, false));
        child.stderr?.on("data", d => forward(d, true));
        child.once("error", reject);
        child.once("close", code => (code === 0 ? resolve() : reject(new Error(lastError || `exit code ${code}`))));
        if (input) {
            // A program that stops reading early (EPIPE) also exits with an error, which "close" reports
            child.stdin?.on("error", error => log.warn("bs-arm64:", file, error.message));
            child.stdin?.end(input);
        }
    });
}

/**
 * Checks a bundled release file against its pin and unpacks it into a new folder in `parent`,
 * replacing an earlier one. Returns the folder.
 */
export async function unpackBsArm64Release(tarball: string, sha256: string | undefined, parent: string): Promise<string> {
    const name = path.basename(tarball, ".tar.gz");
    const data = await fs.readFile(tarball).catch((error: Error) => {
        throw new CustomError(`BSManager's copy of ${name} can't be read: ${error.message}`, BsArm64Error.CHECKSUM_MISMATCH);
    });
    if (crypto.createHash("sha256").update(data).digest("hex") !== sha256) {
        throw new CustomError(`BSManager's copy of ${name} doesn't match its checksum`, BsArm64Error.CHECKSUM_MISMATCH);
    }

    const dir = path.join(parent, name);
    const staging = `${dir}.tmp`;
    await fs.remove(staging);
    await fs.ensureDir(staging, 0o700);
    try {
        // From memory, so exactly the bytes that were checked are unpacked
        await run("tar", ["-xzf", "-", "-C", staging], () => {}, data);
        await fs.remove(dir);
        await fs.move(path.join(staging, name), dir);
    } finally {
        await fs.remove(staging);
    }
    return dir;
}

/**
 * Installs the native ARM64 runtime from https://github.com/KShizuko/bs-arm64 into a Beat Saber
 * instance. BSManager bundles one release (BS_ARM64_RELEASE); its bs-arm64.sh does the work. Nothing
 * is downloaded here, and nothing found in an instance decides which script runs.
 */
export class BsArm64Service {
    private static instance: BsArm64Service;

    public static getInstance(): BsArm64Service {
        if (!BsArm64Service.instance) {
            BsArm64Service.instance = new BsArm64Service();
        }
        return BsArm64Service.instance;
    }

    private readonly linux = LinuxService.getInstance();
    private readonly localVersions = BSLocalVersionService.getInstance();
    private readonly utils = UtilsService.getInstance();

    // Release files unpacked by this run of BSManager
    private readonly unpacked = new Map<string, Promise<string>>();

    private constructor() {}

    public async getStatus(version: BSVersion): Promise<BsArm64Status> {
        const status: BsArm64Status = { installed: false, mods: false, ready: false };

        if (process.platform !== "linux" || process.arch !== "arm64") {
            status.unsupported = BsArm64Unsupported.NOT_LINUX_ARM64;
            return status;
        }

        // Known even when a check below fails: an instance with the ARM64 files doesn't launch then, so
        // the tab must still offer to uninstall them
        const versionPath = await this.localVersions.getVersionPath(version);
        status.installed = await this.isInstalled(versionPath);
        // Unknown until the installer is asked, and unknown counts as with mods: the tab preselects
        // this, and the next install must not drop the mod support unasked
        status.mods = status.installed;

        status.protonVersion = this.linux.getProtonBuild();
        if (!tryit(() => this.linux.isArm64Wine()).result) {
            status.unsupported = BsArm64Unsupported.PROTON_NOT_ARM64;
            return status;
        }
        if (!findBsArm64Artifact(BS_ARM64_RELEASE, status.protonVersion)) {
            status.unsupported = BsArm64Unsupported.NO_RELEASE;
            return status;
        }

        status.supportedVersions = BS_ARM64_RELEASE.bsVersions;
        if (!status.supportedVersions.includes(version.BSVersion)) {
            status.unsupported = BsArm64Unsupported.VERSION_NOT_SUPPORTED;
            return status;
        }

        if (status.installed) {
            // When the installer can't tell, the tab must still offer to reinstall or uninstall
            const state = await this.inspect(versionPath).catch((error): undefined => {
                log.error("Could not read the native ARM64 state of", versionPath, error);
                return undefined;
            });
            status.mods = state?.script?.mods ?? status.mods;
            status.ready = !!state?.ready;
            status.installedRelease = state?.script?.installedRelease ?? undefined;
        }

        status.bsipaVersion = await BsModsManagerService.getInstance().getBsipaVersion(version).catch((): undefined => undefined);
        status.modsUnavailable = bsArm64ModsUnavailable(BS_ARM64_RELEASE, status.bsipaVersion);
        return status;
    }

    public install(version: BSVersion, options: BsArm64InstallOptions): Observable<BsArm64Progress> {
        return this.runOnVersion(version, "install", () => this.requireArtifact(), options.mods ? [] : ["--no-mods"]);
    }

    public uninstall(version: BSVersion): Observable<BsArm64Progress> {
        // Putting the x64 files back doesn't depend on Proton, so it must also work after a Proton
        // update the bundled release has no files for: any of its files does
        return this.runOnVersion(version, "uninstall", () => this.findArtifact() ?? Object.keys(BS_ARM64_RELEASE.artifacts)[0]);
    }

    /**
     * The bundled bs-arm64.sh, which launches this native ARM64 instance; undefined if the instance
     * isn't one. Throws if the instance needs a reinstall first: Proton changed since the install (or
     * is one the bundled release has no files for), another release patched it, or BSIPA put its x64
     * files back.
     */
    public async getLaunchScript(versionPath: string): Promise<string | undefined> {
        if (!(await this.isInstalled(versionPath))) {
            return undefined;
        }
        const state = await this.inspect(versionPath).catch((error): undefined => {
            log.error("Could not read the native ARM64 state of", versionPath, error);
            return undefined;
        });
        if (!state?.ready) {
            throw new CustomError("The native ARM64 instance needs a reinstall", BSLaunchError.BS_ARM64_OUTDATED);
        }
        return path.join(state.dir, "bs-arm64.sh");
    }

    // === Release === //

    private findArtifact(): string | undefined {
        return findBsArm64Artifact(BS_ARM64_RELEASE, this.linux.getProtonBuild());
    }

    /** The bundled file for the selected Proton build; throws if there is none. */
    private requireArtifact(): string {
        const artifact = this.findArtifact();
        if (!artifact) {
            const protonBuild = this.linux.getProtonBuild();
            throw new CustomError(`No bs-arm64 release for ${protonBuild}`, BsArm64Error.NO_MATCHING_RELEASE, protonBuild);
        }
        return artifact;
    }

    /**
     * The folder with an unpacked bundled file. Unpacked anew by every run of BSManager, into its own
     * data folder: a folder left from an earlier run is never trusted, and the AppImage's mount, where
     * the bundled file is, is gone once BSManager quits.
     */
    private prepareRelease(artifact: string): Promise<string> {
        const pending = this.unpacked.get(artifact);
        if (pending) {
            return pending;
        }
        const unpacking = unpackBsArm64Release(
            this.utils.getAssetsPath(path.join("bs-arm64", artifact)),
            BS_ARM64_RELEASE.artifacts[artifact],
            path.join(app.getPath("userData"), "bs-arm64")
        ).catch(error => {
            // A failure that can pass, such as a full disk, must not last until BSManager restarts
            this.unpacked.delete(artifact);
            throw error;
        });
        this.unpacked.set(artifact, unpacking);
        return unpacking;
    }

    // === Installer === //

    private prefixArgs(): string[] {
        const proton = this.linux.getProtonFolder();
        return ["--prefix", this.linux.getCompatDataPath(), ...(proton ? ["--proton", proton] : [])];
    }

    private runOnVersion(version: BSVersion, command: "install" | "uninstall", artifact: () => string, options: string[] = []): Observable<BsArm64Progress> {
        return new Observable<BsArm64Progress>(obs => {
            (async () => {
                const versionPath = await this.localVersions.getVersionPath(version);
                const dir = await this.prepareRelease(artifact());
                obs.next({ log: `Using bs-arm64 ${BS_ARM64_RELEASE.tag}` });
                await this.runInstaller(dir, [command, versionPath, ...this.prefixArgs(), ...options], msg => obs.next(msg));
            })().then(() => obs.complete(), err => obs.error(err));
        });
    }

    private async runInstaller(dir: string, args: string[], progress: (p: BsArm64Progress) => void): Promise<void> {
        try {
            await run("bash", [path.join(dir, "bs-arm64.sh"), ...args], progress);
        } catch (error) {
            throw CustomError.fromError(error as Error, BsArm64Error.INSTALLER_FAILED, (error as Error)?.message);
        }
    }

    // === State === //

    private isInstalled(versionPath: string): Promise<boolean> {
        return fs.pathExists(path.join(versionPath, INSTALLED_FILE));
    }

    /** The state of an instance that has the ARM64 files, and the bundled release that works on it. */
    private async inspect(versionPath: string): Promise<{ dir: string; script: BsArm64ScriptStatus | undefined; ready: boolean }> {
        const dir = await this.prepareRelease(this.requireArtifact());
        const script = await this.scriptStatus(versionPath, dir);
        const ready = !!script?.ready
            // Files of another release may not work with this release's launcher
            && script.installedRelease === BS_ARM64_RELEASE.tag
            // The installer's `ready` looks at the Wine prefix, which all versions share: after a Proton
            // update, reinstalling one version would make the others look ready too
            && !!script.installedProton && script.installedProton === script.protonBuild
            && !(script.mods && await hasX64ModLoader(versionPath, dir));
        return { dir, script, ready };
    }

    /** The installer's view of the instance. */
    private async scriptStatus(versionPath: string, dir: string): Promise<BsArm64ScriptStatus | undefined> {
        const lines: string[] = [];
        await this.runInstaller(dir, ["status", versionPath, ...this.prefixArgs(), "--json"],
            p => p.log && lines.push(p.log));
        return parseBsArm64Result(lines);
    }
}
