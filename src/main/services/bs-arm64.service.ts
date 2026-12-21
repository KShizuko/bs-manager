import path from "node:path";
import crypto from "node:crypto";
import { app } from "electron";
import fs from "fs-extra";
import log from "electron-log";
import { lastValueFrom, Observable } from "rxjs";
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

function isLinuxArm64(): boolean {
    return process.platform === "linux" && process.arch === "arm64";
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

    // Settles once every install or uninstall started so far has ended. They take turns: two at once
    // would write the same files, and all instances share one Wine prefix.
    private lastRun: Promise<void> = Promise.resolve();
    private pendingRuns = 0;

    private constructor() {}

    public async getStatus(version: BSVersion): Promise<BsArm64Status> {
        const status: BsArm64Status = { installed: false, mods: false, ready: false };

        if (!isLinuxArm64()) {
            status.unsupported = BsArm64Unsupported.NOT_LINUX_ARM64;
            return status;
        }

        // Halfway through a run, e.g. the one after a BSIPA install, the tab would ask for a reinstall
        await this.lastRun;

        // Known even when a check below fails: an instance with the ARM64 files doesn't launch then, so
        // the tab must still offer to uninstall them
        const versionPath = await this.localVersions.getVersionPath(version);
        status.installed = await this.isInstalled(versionPath);
        // Unknown until the installer is asked, and unknown counts as with mods: the tab preselects
        // this, and the next install must not drop the mod support unasked
        status.mods = status.installed;

        status.protonVersion = this.linux.getProtonBuild();
        status.supportedVersions = BS_ARM64_RELEASE.bsVersions;
        status.unsupported = this.findUnsupported(version);
        if (status.unsupported) {
            return status;
        }

        if (status.installed) {
            // When the installer can't tell, the tab must still offer to reinstall or uninstall
            const state = await this.tryInspect(versionPath);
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
     * Runs the bundled installer again for an instance that needs it: after BSIPA put its x64 files
     * back, a Proton update, or with another bundled release. The user doesn't have to do it, because
     * they would get the same release from the ARM64 tab. Mod support stays as it was installed.
     *
     * Leaves the decision to the user (the launch and the tab ask for the reinstall) if:
     * - it's Steam's own copy. Started from Steam it runs in another Wine prefix, so the installer
     *   doesn't see that it's running;
     * - the game was updated since the install: the installer's backups are from the older version;
     * - BSIPA is installed in a version that is unknown or that the release wasn't tested with:
     *   reinstalling may then mean giving up the mods.
     */
    public async reinstallIfNeeded(version: BSVersion, onStart?: () => void): Promise<void> {
        await this.lastRun;
        const versionPath = await this.localVersions.getVersionPath(version);
        if (version.steam || this.findUnsupported(version) || !(await this.isInstalled(versionPath))) {
            return;
        }
        const { script, ready } = await this.inspect(versionPath);
        if (ready || !script?.installed) {
            return;
        }
        const installedFor = (await fs.readFile(path.join(versionPath, INSTALLED_FILE), "utf8")).trim();
        if (installedFor !== version.BSVersion) {
            log.warn("The native ARM64 build isn't reinstalled: it was installed into Beat Saber", installedFor);
            return;
        }
        if (script.mods && await fs.pathExists(path.join(versionPath, "winhttp.dll"))) {
            const bsipaVersion = await BsModsManagerService.getInstance().getInstalledBsipaVersion(version);
            if (bsArm64ModsUnavailable(BS_ARM64_RELEASE, bsipaVersion)) {
                log.warn("The native ARM64 build isn't reinstalled: not tested with BSIPA", bsipaVersion ?? "(unknown version)");
                return;
            }
        }
        log.info("The native ARM64 files are outdated, reinstalling them in", versionPath);
        onStart?.();
        await lastValueFrom(this.install(version, { mods: script.mods }));
    }

    /**
     * The bundled bs-arm64.sh, which launches this native ARM64 instance; undefined if the instance
     * isn't one. Waits for running installs and reinstalls an outdated instance first; `onWait` is
     * called once when either takes time. Throws if the instance is still outdated then: the bundled
     * release has no files for the selected Proton, reinstallIfNeeded left it to the user, or the
     * installer failed.
     */
    public async getLaunchScript(version: BSVersion, versionPath: string, onWait?: () => void): Promise<string | undefined> {
        let told = false;
        const tellWaiting = () => {
            if (!told) {
                told = true;
                onWait?.();
            }
        };

        let reinstalled = false;
        for (;;) {
            // The game must not start while its files are being replaced
            if (this.pendingRuns > 0) {
                tellWaiting();
            }
            const run = this.lastRun;
            await run;

            const state = await this.isInstalled(versionPath) ? await this.tryInspect(versionPath) : null;
            if (run !== this.lastRun) {
                continue; // another run started meanwhile, and what was just read may not hold any more
            }
            if (state === null) {
                return undefined;
            }
            if (state?.ready) {
                return path.join(state.dir, "bs-arm64.sh");
            }
            if (reinstalled) {
                throw new CustomError("The native ARM64 instance needs a reinstall", BSLaunchError.BS_ARM64_OUTDATED);
            }
            reinstalled = true;
            await this.reinstallIfNeeded(version, tellWaiting)
                .catch(error => log.error("Could not reinstall the native ARM64 build before the launch", error));
        }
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
            const turn = this.lastRun.then(async () => {
                const versionPath = await this.localVersions.getVersionPath(version);
                const dir = await this.prepareRelease(artifact());
                obs.next({ log: `Using bs-arm64 ${BS_ARM64_RELEASE.tag}` });
                await this.runInstaller(dir, [command, versionPath, ...this.prefixArgs(), ...options], msg => obs.next(msg));
            });
            this.pendingRuns += 1;
            // A failed run must not block the next one
            this.lastRun = turn.catch(() => {}).then(() => {
                this.pendingRuns -= 1;
            });
            turn.then(() => obs.complete(), err => obs.error(err));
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

    /** Like inspect, but undefined when the state can't be read. */
    private tryInspect(versionPath: string) {
        return this.inspect(versionPath).catch((error): undefined => {
            log.error("Could not read the native ARM64 state of", versionPath, error);
            return undefined;
        });
    }

    /** Why the bundled release can't be installed for this version here. */
    private findUnsupported(version: BSVersion): BsArm64Unsupported | undefined {
        if (!isLinuxArm64()) {
            return BsArm64Unsupported.NOT_LINUX_ARM64;
        }
        if (!tryit(() => this.linux.isArm64Wine()).result) {
            return BsArm64Unsupported.PROTON_NOT_ARM64;
        }
        if (!this.findArtifact()) {
            return BsArm64Unsupported.NO_RELEASE;
        }
        return BS_ARM64_RELEASE.bsVersions.includes(version.BSVersion) ? undefined : BsArm64Unsupported.VERSION_NOT_SUPPORTED;
    }

    /** The installer's view of the instance. */
    private async scriptStatus(versionPath: string, dir: string): Promise<BsArm64ScriptStatus | undefined> {
        const lines: string[] = [];
        await this.runInstaller(dir, ["status", versionPath, ...this.prefixArgs(), "--json"],
            p => p.log && lines.push(p.log));
        return parseBsArm64Result(lines);
    }
}
