import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import fs from "fs-extra";
import { lastValueFrom, tap, toArray } from "rxjs";
import { BsArm64Service, bsArm64ModsUnavailable, findBsArm64Artifact, hasX64ModLoader, parseBsArm64Result, unpackBsArm64Release } from "main/services/bs-arm64.service";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { LinuxService } from "main/services/linux.service";
import { BsModsManagerService } from "main/services/mods/bs-mods-manager.service";
import { UtilsService } from "main/services/utils.service";
import { BSVersion } from "shared/bs-version.interface";
import { BSLaunchError } from "shared/models/bs-launch";
import { BS_ARM64_RELEASE, BsArm64Error, BsArm64ModsUnavailable, BsArm64Release, BsArm64Unsupported } from "shared/models/bs-arm64/bs-arm64.model";

const RELEASE_NAME = "bs-arm64-v9.9.9.1-proton-11.0-3";
const ARTIFACT = `${RELEASE_NAME}.tar.gz`;

jest.mock("electron", () => ({ app: { getPath: jest.fn(() => ""), getVersion: () => "0.0.0" } }));
jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock("main/services/bs-local-version.service", () => ({ BSLocalVersionService: { getInstance: jest.fn() } }));
jest.mock("main/services/linux.service", () => ({ LinuxService: { getInstance: jest.fn() } }));
jest.mock("main/services/utils.service", () => ({ UtilsService: { getInstance: jest.fn() } }));
jest.mock("main/services/mods/bs-mods-manager.service", () => ({ BsModsManagerService: { getInstance: jest.fn() } }));
// The service's tests bundle a small release of their own; its SHA-256 is filled in once it's packed
jest.mock("shared/models/bs-arm64/bs-arm64-release.json", () => ({
    tag: "v9.9.9.1",
    manifestSha256: "",
    artifacts: {},
    protonVersions: { "proton-11.0-3": "bs-arm64-v9.9.9.1-proton-11.0-3.tar.gz" },
    bsVersions: ["1.44.1"],
    bsipaVersions: ["4.3.7"],
}));

const MONOMOD_CORE_MATCH = "MONOMOD_CORE_MATCH=\"1\\.3\\.3(-alpha\\.dev)?\\+aa4a84749\"\n";

let root: string;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "bsm-arm64-"));
});

afterEach(async () => {
    await fs.remove(root);
});

describe("the pinned bs-arm64 release", () => {
    const pinned: BsArm64Release = jest.requireActual("shared/models/bs-arm64/bs-arm64-release.json");

    it("pins every file it names, and only files of its own tag", () => {
        expect(pinned.tag).toMatch(/^v\d+\.\d+\.\d+\.\d+$/);
        expect(pinned.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(Object.keys(pinned.artifacts).sort()).toEqual([...new Set(Object.values(pinned.protonVersions))].sort());
        for (const [name, sha256] of Object.entries(pinned.artifacts)) {
            expect(name.startsWith(`bs-arm64-${pinned.tag}-proton-`)).toBe(true);
            expect(name.endsWith(".tar.gz")).toBe(true);
            expect(sha256).toMatch(/^[0-9a-f]{64}$/);
        }
    });
});

describe("findBsArm64Artifact", () => {
    const release: BsArm64Release = {
        ...BS_ARM64_RELEASE,
        protonVersions: {
            "proton-11.0-2c": "2c.tar.gz",
            // Same files as 2c: no file of its own
            "proton-11.0-2e": "2c.tar.gz",
            "proton-11.0-3": "3.tar.gz",
        },
    };

    it("finds the file the release names for the Proton build", () => {
        expect(findBsArm64Artifact(release, "proton-11.0-2e-arm64")).toBe("2c.tar.gz");
        expect(findBsArm64Artifact(release, "proton-11.0-3-arm64")).toBe("3.tar.gz");
    });

    it("supports only the Proton builds the release lists, matched exactly", () => {
        expect(findBsArm64Artifact(release, "GE-Proton11-7")).toBeUndefined();
        expect(findBsArm64Artifact(release, "proton-11.0-2cd-arm64")).toBeUndefined();
    });

    it("finds nothing without a Proton build", () => {
        expect(findBsArm64Artifact(release, undefined)).toBeUndefined();
    });
});

describe("bsArm64ModsUnavailable", () => {
    it("offers mod support for a BSIPA version the release was tested with", () => {
        expect(bsArm64ModsUnavailable(BS_ARM64_RELEASE, "4.3.7")).toBeUndefined();
    });

    it("installs without mods when there is no BSIPA", () => {
        expect(bsArm64ModsUnavailable(BS_ARM64_RELEASE, undefined)).toBe(BsArm64ModsUnavailable.NO_BSIPA);
    });

    it("installs without mods for an untested BSIPA version", () => {
        expect(bsArm64ModsUnavailable(BS_ARM64_RELEASE, "4.3.9")).toBe(BsArm64ModsUnavailable.BSIPA_NOT_SUPPORTED);
    });
});

describe("parseBsArm64Result", () => {
    it("reads the result line of `bs-arm64.sh status --json`", () => {
        const lines = [
            '{"type": "log", "message": "x"}',
            '{"type": "result", "api": 1, "installed": true, "mods": false, "ready": true, "protonBuild": "proton-11.0-2e-arm64"}',
        ];
        expect(parseBsArm64Result(lines)).toMatchObject({ installed: true, mods: false, ready: true });
    });

    it("finds nothing without a result line", () => {
        expect(parseBsArm64Result(["==> done", '{"type": "error", "code": "NOT_AN_INSTANCE", "message": "x"}'])).toBeUndefined();
    });
});

describe("hasX64ModLoader", () => {
    let instance: string;
    let release: string;

    beforeEach(async () => {
        instance = path.join(root, "instance");
        release = path.join(root, "release");
        await fs.ensureDir(instance);
        await fs.outputFile(path.join(release, "winhttp.dll"), "arm64 doorstop");
        await fs.outputFile(path.join(release, "versions.env"), `BSIPA_TAG=4.3.7\n${MONOMOD_CORE_MATCH}PROTON_TAG=x\n`);
    });

    it("is false without BSIPA", async () => {
        await expect(hasX64ModLoader(instance, release)).resolves.toBe(false);
    });

    it("is false with the release's own files", async () => {
        await fs.outputFile(path.join(instance, "winhttp.dll"), "arm64 doorstop");
        await fs.outputFile(path.join(instance, "Libs", "MonoMod.Core.dll"), "MZ 1.3.4+69fdc9deb");
        await expect(hasX64ModLoader(instance, release)).resolves.toBe(false);
    });

    it("is true once BSIPA's own Doorstop is back", async () => {
        await fs.outputFile(path.join(instance, "winhttp.dll"), "x64 doorstop");
        await expect(hasX64ModLoader(instance, release)).resolves.toBe(true);
    });

    it("fails when the release has no rule for MonoMod.Core", async () => {
        await fs.outputFile(path.join(instance, "winhttp.dll"), "arm64 doorstop");
        await fs.outputFile(path.join(release, "versions.env"), "BSIPA_TAG=4.3.7\n");
        await expect(hasX64ModLoader(instance, release)).rejects.toThrow("MonoMod.Core");
    });

    it("is true once only BSIPA's own MonoMod.Core is back", async () => {
        await fs.outputFile(path.join(instance, "winhttp.dll"), "arm64 doorstop");
        await fs.outputFile(path.join(instance, "Libs", "MonoMod.Core.dll"), Buffer.from("MZ\xff\0 1.3.3+aa4a84749 \xfe", "latin1"));
        await expect(hasX64ModLoader(instance, release)).resolves.toBe(true);
    });
});

/**
 * Packs a release whose bs-arm64.sh logs its arguments and prints `status` as its result line. Its
 * install replaces winhttp.dll, as the real one does.
 */
async function packRelease(status: object): Promise<{ tarball: string; sha256: string }> {
    const source = path.join(root, "source");
    const folder = path.join(source, RELEASE_NAME);
    await fs.outputFile(path.join(folder, "bs-arm64.sh"), [
        `echo "ran $1"`,
        `echo "args: $*"`,
        `if [ "$1" = install ]; then cp "$(dirname "$0")/winhttp.dll" "$2/winhttp.dll"; fi`,
        `if [ "$1" = uninstall ]; then sleep 0.5; fi`, // long enough to notice what doesn't wait for it
        `echo '${JSON.stringify({ type: "result", ...status })}'`,
        "",
    ].join("\n"));
    await fs.outputFile(path.join(folder, "winhttp.dll"), "arm64 doorstop");
    await fs.outputFile(path.join(folder, "versions.env"), MONOMOD_CORE_MATCH);

    const tarball = path.join(root, "assets", "bs-arm64", ARTIFACT);
    await fs.ensureDir(path.dirname(tarball));
    execFileSync("tar", ["-czf", tarball, "-C", source, RELEASE_NAME]);
    const sha256 = crypto.createHash("sha256").update(await fs.readFile(tarball)).digest("hex");
    return { tarball, sha256 };
}

describe("unpackBsArm64Release", () => {
    it("unpacks a file that matches its pin, and leaves no staging folder", async () => {
        const { tarball, sha256 } = await packRelease({});
        const parent = path.join(root, "data");
        const dir = await unpackBsArm64Release(tarball, sha256, parent);
        expect(dir).toBe(path.join(parent, RELEASE_NAME));
        await expect(fs.readFile(path.join(dir, "winhttp.dll"), "utf8")).resolves.toBe("arm64 doorstop");
        await expect(fs.readdir(parent)).resolves.toEqual([RELEASE_NAME]);
    });

    it("replaces what an earlier run left there", async () => {
        const { tarball, sha256 } = await packRelease({});
        const parent = path.join(root, "data");
        await fs.outputFile(path.join(parent, RELEASE_NAME, "bs-arm64.sh"), "changed");
        await fs.outputFile(path.join(parent, RELEASE_NAME, "extra.py"), "extra");
        const dir = await unpackBsArm64Release(tarball, sha256, parent);
        await expect(fs.readFile(path.join(dir, "bs-arm64.sh"), "utf8")).resolves.toContain("ran $1");
        await expect(fs.pathExists(path.join(dir, "extra.py"))).resolves.toBe(false);
    });

    it("refuses a file that doesn't match its pin, has none, or is missing, and writes nothing", async () => {
        const { tarball, sha256 } = await packRelease({});
        const parent = path.join(root, "data");
        const refused = { code: BsArm64Error.CHECKSUM_MISMATCH };
        await expect(unpackBsArm64Release(tarball, "0".repeat(64), parent)).rejects.toMatchObject(refused);
        await expect(unpackBsArm64Release(tarball, undefined, parent)).rejects.toMatchObject(refused);
        await expect(unpackBsArm64Release(path.join(root, "missing.tar.gz"), sha256, parent)).rejects.toMatchObject(refused);
        await expect(fs.pathExists(parent)).resolves.toBe(false);
    });
});

describe("BsArm64Service", () => {
    const VERSION = { BSVersion: "1.44.1" };
    // What the installer says about an instance that can be launched
    const READY = {
        installed: true,
        mods: true,
        ready: true,
        installedRelease: "v9.9.9.1",
        installedProton: "proton-11.0-3-arm64",
        protonBuild: "proton-11.0-3-arm64",
    };
    const original = { platform: process.platform, arch: process.arch };
    const linux = {
        getProtonBuild: jest.fn(),
        isArm64Wine: jest.fn(),
        getCompatDataPath: () => "/compatdata",
        getProtonFolder: jest.fn(),
    };
    let instance: string;
    let released: string;

    const setPlatform = (value: { platform: string; arch: string }) => {
        Object.defineProperty(process, "platform", { value: value.platform });
        Object.defineProperty(process, "arch", { value: value.arch });
    };

    // An unknown installed version falls back to the one BeatMods offers, as in the real service
    const setBsipa = (bsipaVersion: string | undefined) => {
        jest.mocked(BsModsManagerService.getInstance).mockReturnValue({
            getInstalledBsipaVersion: async () => bsipaVersion,
            getBsipaVersion: async () => bsipaVersion ?? "4.3.7",
        } as unknown as BsModsManagerService);
    };

    const bundle = async (status: object) => {
        BS_ARM64_RELEASE.artifacts[ARTIFACT] = (await packRelease(status)).sha256;
    };

    beforeEach(async () => {
        setPlatform({ platform: "linux", arch: "arm64" });
        instance = path.join(root, "instance");
        released = path.join(root, "data", "bs-arm64", RELEASE_NAME);
        await fs.outputFile(path.join(instance, ".bs-arm64", "installed"), "1.44.1\n");
        await bundle(READY);

        linux.getProtonBuild.mockReturnValue("proton-11.0-3-arm64");
        linux.isArm64Wine.mockReturnValue(true);
        linux.getProtonFolder.mockReturnValue("/proton");
        jest.mocked(app.getPath).mockReturnValue(path.join(root, "data"));
        jest.mocked(LinuxService.getInstance).mockReturnValue(linux as unknown as LinuxService);
        jest.mocked(BSLocalVersionService.getInstance).mockReturnValue({ getVersionPath: async () => instance } as unknown as BSLocalVersionService);
        jest.mocked(UtilsService.getInstance).mockReturnValue({ getAssetsPath: (file: string) => path.join(root, "assets", file) } as unknown as UtilsService);
        setBsipa("4.3.7");
        (BsArm64Service as unknown as { instance?: BsArm64Service }).instance = undefined;
    });

    afterEach(() => setPlatform(original));

    describe("getLaunchScript", () => {
        const outdated = { code: BSLaunchError.BS_ARM64_OUTDATED };
        const onWait = jest.fn();
        const getLaunchScript = () => BsArm64Service.getInstance().getLaunchScript(VERSION, instance, onWait);

        beforeEach(() => onWait.mockClear());

        it("returns the bundled release's bs-arm64.sh", async () => {
            await expect(getLaunchScript()).resolves.toBe(path.join(released, "bs-arm64.sh"));
            expect(onWait).not.toHaveBeenCalled();
        });

        it("reinstalls an outdated instance first", async () => {
            await fs.outputFile(path.join(instance, "winhttp.dll"), "x64 doorstop");
            await expect(getLaunchScript()).resolves.toBe(path.join(released, "bs-arm64.sh"));
            expect(onWait).toHaveBeenCalledTimes(1);
            await expect(fs.readFile(path.join(instance, "winhttp.dll"), "utf8")).resolves.toBe("arm64 doorstop");
        });

        it("waits for an install that is still running, and says so", async () => {
            await fs.outputFile(path.join(instance, "winhttp.dll"), "x64 doorstop");
            const install = jest.spyOn(BsArm64Service.getInstance(), "install");
            const installed = lastValueFrom(BsArm64Service.getInstance().install(VERSION, { mods: true }));
            await expect(getLaunchScript()).resolves.toBe(path.join(released, "bs-arm64.sh"));
            expect(onWait).toHaveBeenCalledTimes(1);
            expect(install).toHaveBeenCalledTimes(1);
            await installed;
        });

        it("waits for a run that starts while it checks the instance", async () => {
            const order: string[] = [];
            const launched = getLaunchScript().then(() => order.push("launch"));
            const uninstalled = lastValueFrom(BsArm64Service.getInstance().uninstall(VERSION)).then(() => order.push("uninstall"));
            await Promise.all([launched, uninstalled]);
            expect(order).toEqual(["uninstall", "launch"]);
        });

        it("is undefined for an instance without the native ARM64 build", async () => {
            await fs.remove(path.join(instance, ".bs-arm64"));
            await expect(getLaunchScript()).resolves.toBeUndefined();
            await expect(fs.pathExists(released)).resolves.toBe(false);
        });

        it("never runs a script an instance names", async () => {
            const marker = path.join(root, "ran");
            const planted = path.join(root, "planted");
            await fs.outputFile(path.join(planted, "bs-arm64.sh"), `touch '${marker}'\n`);
            await fs.ensureDir(path.join(planted, "bs_arm64"));
            await fs.outputJson(path.join(instance, ".bs-arm64", "bsm-release.json"), { tag: "v9.9.9.1", dir: planted });
            await expect(getLaunchScript()).resolves.toBe(path.join(released, "bs-arm64.sh"));
            await expect(fs.pathExists(marker)).resolves.toBe(false);
        });

        // The test installer always reports the same state, so in the next tests a reinstall is tried
        // and the instance stays outdated
        it("asks for a reinstall when the installer says so (e.g. Proton changed)", async () => {
            await bundle({ ...READY, ready: false });
            await expect(getLaunchScript()).rejects.toMatchObject(outdated);
            expect(onWait).toHaveBeenCalledTimes(1);
        });

        // The prefix is shared: reinstalling another version after a Proton update makes `ready` true
        it.each(["proton-11.0-2c-arm64", null])("asks for a reinstall when the instance was patched for another Proton (%j)", async installedProton => {
            await bundle({ ...READY, installedProton });
            await expect(getLaunchScript()).rejects.toMatchObject(outdated);
        });

        it.each(["v9.9.9.0", null])("asks for a reinstall when another release patched the instance (%j)", async installedRelease => {
            await bundle({ ...READY, installedRelease });
            await expect(getLaunchScript()).rejects.toMatchObject(outdated);
        });

        it("asks instead of reinstalling with a BSIPA the release wasn't tested with", async () => {
            setBsipa("4.9.9");
            await fs.outputFile(path.join(instance, "winhttp.dll"), "x64 doorstop");
            await expect(getLaunchScript()).rejects.toMatchObject(outdated);
            expect(onWait).not.toHaveBeenCalled();
        });

        it("doesn't care about BSIPA's files in an instance installed without mods", async () => {
            await bundle({ ...READY, mods: false });
            await fs.outputFile(path.join(instance, "winhttp.dll"), "x64 doorstop");
            await expect(getLaunchScript()).resolves.toBe(path.join(released, "bs-arm64.sh"));
        });

        it("asks for a reinstall with a Proton the release has no files for", async () => {
            linux.getProtonBuild.mockReturnValue("proton-12.0-1-arm64");
            await expect(getLaunchScript()).rejects.toMatchObject(outdated);
            expect(onWait).not.toHaveBeenCalled();
        });

        it("doesn't launch from a bundled file that doesn't match its pin", async () => {
            BS_ARM64_RELEASE.artifacts[ARTIFACT] = "0".repeat(64);
            await expect(getLaunchScript()).rejects.toMatchObject(outdated);
            expect(onWait).not.toHaveBeenCalled();
            await expect(fs.pathExists(released)).resolves.toBe(false);
        });
    });

    describe("getStatus", () => {
        it("reports an installed instance", async () => {
            await expect(BsArm64Service.getInstance().getStatus(VERSION)).resolves.toEqual({
                installed: true,
                mods: true,
                ready: true,
                installedRelease: "v9.9.9.1",
                protonVersion: "proton-11.0-3-arm64",
                supportedVersions: ["1.44.1"],
                bsipaVersion: "4.3.7",
                modsUnavailable: undefined,
            });
        });

        it("unpacks nothing for an instance that isn't installed", async () => {
            await fs.remove(path.join(instance, ".bs-arm64"));
            await expect(BsArm64Service.getInstance().getStatus(VERSION)).resolves.toMatchObject({ installed: false, ready: false });
            await expect(fs.pathExists(released)).resolves.toBe(false);
        });

        it("checks the platform, Proton and game version before it runs anything", async () => {
            const service = BsArm64Service.getInstance();
            // `installed` stays known, so the tab can offer to uninstall
            await expect(service.getStatus({ BSVersion: "1.40.0" })).resolves.toMatchObject({ unsupported: BsArm64Unsupported.VERSION_NOT_SUPPORTED, installed: true, mods: true });
            linux.getProtonBuild.mockReturnValue("GE-Proton11-7");
            await expect(service.getStatus(VERSION)).resolves.toMatchObject({ unsupported: BsArm64Unsupported.NO_RELEASE, installed: true });
            linux.isArm64Wine.mockReturnValue(false);
            await expect(service.getStatus(VERSION)).resolves.toMatchObject({ unsupported: BsArm64Unsupported.PROTON_NOT_ARM64, installed: true });
            setPlatform({ platform: "linux", arch: "x64" });
            await expect(service.getStatus(VERSION)).resolves.toMatchObject({ unsupported: BsArm64Unsupported.NOT_LINUX_ARM64, installed: false });
            await expect(fs.pathExists(released)).resolves.toBe(false);
        });

        it("still offers a reinstall, with mods, when the installer can't be run", async () => {
            BS_ARM64_RELEASE.artifacts[ARTIFACT] = "0".repeat(64);
            await expect(BsArm64Service.getInstance().getStatus(VERSION)).resolves.toMatchObject({ installed: true, mods: true, ready: false });
        });
    });

    describe("install", () => {
        it("runs the bundled installer", async () => {
            const progress = await lastValueFrom(BsArm64Service.getInstance().install(VERSION, { mods: true }).pipe(toArray()));
            expect(progress.map(p => p.log)).toEqual(expect.arrayContaining(["Using bs-arm64 v9.9.9.1", "ran install"]));
        });

        it("reports a Proton the release has no files for", async () => {
            linux.getProtonBuild.mockReturnValue("proton-12.0-1-arm64");
            await expect(lastValueFrom(BsArm64Service.getInstance().install(VERSION, { mods: true }))).rejects.toMatchObject({ code: BsArm64Error.NO_MATCHING_RELEASE });
        });
    });

    describe("installer runs", () => {
        it("take turns", async () => {
            const service = BsArm64Service.getInstance();
            const order: string[] = [];
            await Promise.all([
                lastValueFrom(service.install(VERSION, { mods: true }).pipe(tap(() => order.push("1 install")))),
                lastValueFrom(service.uninstall(VERSION).pipe(tap(() => order.push("2 uninstall")))),
            ]);
            expect(new Set(order).size).toBe(2);
            expect(order).toEqual([...order].sort());
        });

        it("aren't blocked by a failed one", async () => {
            const service = BsArm64Service.getInstance();
            linux.getProtonBuild.mockReturnValue("proton-12.0-1-arm64");
            await expect(lastValueFrom(service.install(VERSION, { mods: true }))).rejects.toMatchObject({ code: BsArm64Error.NO_MATCHING_RELEASE });
            linux.getProtonBuild.mockReturnValue("proton-11.0-3-arm64");
            const progress = await lastValueFrom(service.install(VERSION, { mods: true }).pipe(toArray()));
            expect(progress.map(p => p.log)).toContain("ran install");
        });
    });

    describe("reinstallIfNeeded", () => {
        const reinstall = async (version: BSVersion = VERSION) => {
            const service = BsArm64Service.getInstance();
            const install = jest.spyOn(service, "install");
            await service.reinstallIfNeeded(version);
            return install;
        };

        beforeEach(async () => {
            await fs.outputFile(path.join(instance, "winhttp.dll"), "x64 doorstop");
        });

        it("reinstalls with mods once BSIPA put its x64 files back", async () => {
            const install = await reinstall();
            expect(install).toHaveBeenCalledTimes(1);
            expect(install).toHaveBeenCalledWith(VERSION, { mods: true });
        });

        it("does nothing while the ARM64 files are still in place", async () => {
            await fs.outputFile(path.join(instance, "winhttp.dll"), "arm64 doorstop");
            expect(await reinstall()).not.toHaveBeenCalled();
        });

        it("does nothing for an instance without the native ARM64 build", async () => {
            await fs.remove(path.join(instance, ".bs-arm64"));
            expect(await reinstall()).not.toHaveBeenCalled();
        });

        it("doesn't add mod support to an instance installed without it", async () => {
            await bundle({ ...READY, mods: false, ready: false });
            const install = await reinstall();
            expect(install).toHaveBeenCalledTimes(1);
            expect(install).toHaveBeenCalledWith(VERSION, { mods: false });
        });

        it("doesn't install anything when the instance's state can't be read", async () => {
            BS_ARM64_RELEASE.artifacts[ARTIFACT] = "0".repeat(64);
            const service = BsArm64Service.getInstance();
            const install = jest.spyOn(service, "install");
            await expect(service.reinstallIfNeeded(VERSION)).rejects.toMatchObject({ code: BsArm64Error.CHECKSUM_MISMATCH });
            expect(install).not.toHaveBeenCalled();
        });

        it.each(["4.9.9", undefined])("leaves the choice to the user with an untested or unknown BSIPA (%j)", async bsipaVersion => {
            setBsipa(bsipaVersion);
            expect(await reinstall()).not.toHaveBeenCalled();
        });

        it("doesn't need a BSIPA version when BSIPA isn't installed", async () => {
            setBsipa(undefined);
            await fs.remove(path.join(instance, "winhttp.dll"));
            await bundle({ ...READY, ready: false });
            expect(await reinstall()).toHaveBeenCalledWith(VERSION, { mods: true });
        });

        it("leaves Steam's own copy to the user", async () => {
            expect(await reinstall({ ...VERSION, steam: true })).not.toHaveBeenCalled();
        });

        it("leaves a game that was updated since the install to the user", async () => {
            await fs.outputFile(path.join(instance, ".bs-arm64", "installed"), "1.44.0\n");
            expect(await reinstall()).not.toHaveBeenCalled();
        });

        it("does nothing with a Proton the release has no files for", async () => {
            linux.getProtonBuild.mockReturnValue("proton-12.0-1-arm64");
            expect(await reinstall()).not.toHaveBeenCalled();
        });
    });

    describe("uninstall", () => {
        it.each(["proton-11.0-3-arm64", "proton-12.0-1-arm64", undefined])("runs the bundled installer with Proton %j", async protonBuild => {
            linux.getProtonBuild.mockReturnValue(protonBuild);
            const progress = await lastValueFrom(BsArm64Service.getInstance().uninstall(VERSION).pipe(toArray()));
            expect(progress.map(p => p.log)).toContain(`args: uninstall ${instance} --prefix /compatdata --proton /proton`);
        });

        it("works without a selected Proton folder", async () => {
            linux.getProtonBuild.mockReturnValue(undefined);
            linux.getProtonFolder.mockReturnValue(undefined);
            const progress = await lastValueFrom(BsArm64Service.getInstance().uninstall(VERSION).pipe(toArray()));
            expect(progress.map(p => p.log)).toContain(`args: uninstall ${instance} --prefix /compatdata`);
        });
    });
});
