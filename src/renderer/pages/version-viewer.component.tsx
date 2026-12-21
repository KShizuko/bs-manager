import { BSVersion } from "shared/bs-version.interface";
import { useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { TabNavBar } from "renderer/components/shared/tab-nav-bar.component";
import { BsmDropdownButton } from "renderer/components/shared/bsm-dropdown-button.component";
import { BsmImage } from "renderer/components/shared/bsm-image.component";
import { BSUninstallerService } from "../services/bs-uninstaller.service";
import { BSVersionManagerService } from "../services/bs-version-manager.service";
import { ModalExitCode, ModalService } from "../services/modale.service";
import DefautVersionImage from "../../../assets/images/default-version-img.jpg";
import { IpcService } from "renderer/services/ipc.service";
import { LaunchSlide } from "renderer/components/version-viewer/slides/launch/launch-slide.component";
import { ModsSlide, ModsSlideRef } from "renderer/components/version-viewer/slides/mods/mods-slide.component";
import { UninstallModal } from "renderer/components/modal/modal-types/uninstall-modal.component";
import { MapsPlaylistsPanel } from "renderer/components/maps-playlists-panel/maps-playlists-panel.component";
import { ShareFoldersModal } from "renderer/components/modal/modal-types/share-folders-modal.component";
import { ModelsPanel } from "renderer/components/models-management/models-panel.component";
import { useService } from "renderer/hooks/use-service.hook";
import { BSLauncherService } from "renderer/services/bs-launcher.service";
import { CreateLaunchShortcutModal } from "renderer/components/modal/modal-types/create-launch-shortcut-modal.component";
import { filter, lastValueFrom, skip } from "rxjs";
import { NotificationService } from "renderer/services/notification.service";
import { BsDownloaderService } from "renderer/services/bs-version-download/bs-downloader.service";
import { useOnUpdate } from "renderer/hooks/use-on-update.hook";
import { safeLt } from "shared/helpers/semver.helpers";
import { getOutdatedMods } from "shared/helpers/mods-plan.helpers";
import { ConfigurationService } from "renderer/services/configuration.service";
import { logRenderError } from "renderer";
import { BsModsManagerService } from "renderer/services/bs-mods-manager.service";
import { noop } from "shared/helpers/function.helpers";
import { useTranslationV2 } from "renderer/hooks/use-translation.hook";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { Arm64Slide } from "renderer/components/version-viewer/slides/arm64/arm64-slide.component";
import { BsArm64Service } from "renderer/services/bs-arm64.service";
import { BsArm64Status, BsArm64Unsupported } from "shared/models/bs-arm64/bs-arm64.model";
import { isFrameFeatureEnabled } from "shared/frame-features";

type VersionTab = "launch" | "maps" | "models" | "mods" | "arm64";

export function VersionViewer() {

    const { text: t } = useTranslationV2();

    const bsUninstallerService = useService(BSUninstallerService);
    const bsVersionManagerService = useService(BSVersionManagerService);
    const modalService = useService(ModalService);
    const modsService = useService(BsModsManagerService);
    const bsDownloader = useService(BsDownloaderService);
    const ipcService = useService(IpcService);
    const bsLauncher = useService(BSLauncherService);
    const notification = useService(NotificationService);
    const config = useService(ConfigurationService);
    const arm64 = useService(BsArm64Service);

    const { state, pathname: url } = useLocation() as { state: BSVersion; pathname: string };
    const navigate = useNavigate();
    const [currentTabIndex, setCurrentTabIndex] = useState(0);
    const modsSlideRef = useRef<ModsSlideRef>(null);
    // Main answers only once a running ARM64 install has ended, so a reply can come long after the user
    // switched versions: it is kept with its version, and only the latest request counts
    const [arm64Loaded, setArm64Loaded] = useState<{ version: BSVersion; status: BsArm64Status }>();
    const arm64Status = arm64Loaded?.version === state ? arm64Loaded.status : undefined;
    const arm64Request = useRef(0);
    const currentVersion = useRef(state);
    currentVersion.current = state;
    // The native ARM64 tab only exists on ARM64 Linux (e.g. the Steam Frame), whatever the version
    const showArm64Tab = !!arm64Loaded && arm64Loaded.status.unsupported !== BsArm64Unsupported.NOT_LINUX_ARM64;
    // Tabs and slides are matched by position, so the indexes come from this list instead of being
    // fixed: maps and models are left out when the Frame build switches them off (shared/frame-features.ts)
    const tabs = ([
        "launch",
        isFrameFeatureEnabled("maps") && "maps",
        isFrameFeatureEnabled("models") && "models",
        "mods",
        showArm64Tab && "arm64",
    ] as const).filter((tab): tab is VersionTab => !!tab);
    const tabIndex = (tab: VersionTab) => tabs.indexOf(tab);

    const loadArm64Status = () => {
        // Not `state`: an install that ends after the user switched versions still calls an old closure
        const version = currentVersion.current;
        if (!version) {
            return;
        }
        arm64Request.current += 1;
        const request = arm64Request.current;
        lastValueFrom(arm64.getStatus(version))
            .then(status => {
                if (request === arm64Request.current) {
                    setArm64Loaded({ version, status });
                }
            })
            .catch(e => logRenderError("Could not get native ARM64 status", e));
    };

    // A launch may have reinstalled the ARM64 build
    useOnUpdate(() => {
        const sub = bsLauncher.versionRunning$.pipe(skip(1), filter(version => !version)).subscribe(() => loadArm64Status());
        return () => sub.unsubscribe();
    }, []);

    useOnUpdate(() => {

        checkIsVersionOutaded();
        checkOutdatedMods();
        loadArm64Status();

    }, [state]);

    const checkIsVersionOutaded = async () => {

        if(config.get("not-show-bs-version-outdated-notification")){
            return;
        }

        const recommended = bsVersionManagerService.getRecommendedVersion();
        const isOutdated = safeLt(state.BSVersion, recommended?.BSVersion);

        if(!isOutdated){
            return;
        }

        const res = await notification.notifyWarning({ title: "notifications.bs-version-oudated.title", desc: "notifications.bs-version-oudated.msg", duration: 9000, actions: [
            { id: "0", title: "notifications.bs-version-oudated.actions.do-not-remind" },
            { id: "1", title: "notifications.bs-version-oudated.actions.ok", cancel: true }
        ] });

        if(res === "0"){
            config.set("not-show-bs-version-outdated-notification", true);
        }
    }

    const checkOutdatedMods = async () => {

        if(config.get("not-show-outdated-mods-notification")){
            return;
        }

        const modsToUpdate = getOutdatedMods(await modsService.getVersionModsState(state));

        if(!modsToUpdate.length){
            return;
        }

        const choice = await notification.notifyInfo({
            title: modsToUpdate.length > 1 ?  t("pages.version-viewer.mods.notifications.outdated-mods.title-plural") : t("pages.version-viewer.mods.notifications.outdated-mods.title"),
            desc: modsToUpdate.length > 1 ? t("pages.version-viewer.mods.notifications.outdated-mods.description-plural", { nb: `${modsToUpdate.length}` }) : t("pages.version-viewer.mods.notifications.outdated-mods.description", { name: `${modsToUpdate[0].mod.name}` }),
            duration: 9000,
            actions: [
                { id: "0", title: "pages.version-viewer.mods.notifications.outdated-mods.dont-remind-me", cancel: true },
                { id: "1", title: "pages.version-viewer.mods.notifications.outdated-mods.update" }
            ]
        });

        if(choice === "1"){
            lastValueFrom(modsService.installMods(modsToUpdate, state)).then(() => {
                modsSlideRef?.current?.loadMods?.();
            }).catch(noop);
        } else if(choice === "0"){
            config.set("not-show-outdated-mods-notification", true);
        }
    }

    const navigateToVersion = (version?: BSVersion) => {
        if (!version) {
            return navigate("/available-versions");
        }
        navigate(`/bs-version/${version.BSVersion}`, { state: version });
    };
    const openFolder = () => lastValueFrom(ipcService.sendV2("bs-version.open-folder", state));
    const verifyFiles = () => bsDownloader.verifyBsVersion(state);

    const uninstall = async () => {
        const modalCompleted = await modalService.openModal(UninstallModal, { data: state });
        if (modalCompleted.exitCode !== ModalExitCode.COMPLETED) {
            return;
        }

        bsUninstallerService.uninstall(state).then(() => {
            bsVersionManagerService.askInstalledVersions().then(versions => {
                navigateToVersion(versions?.at(0));
            });
        }).catch((err: CustomError) => {
            let desc = err?.message;

            if (["CantDeleteOfficialVersion", "VersionNotFound"].includes(err?.code)) {
                desc = `notifications.bs-uninstall.errors.desc.${err.code}`;
            } else if (err?.code?.startsWith("generic.fs.delete-folder")) {
                desc = "notifications.bs-uninstall.errors.desc.delete-folder";
            }

            notification.notifyError({ title: "notifications.bs-uninstall.errors.title", desc });
        });
    };

    const edit = () => {
        bsVersionManagerService.editVersion(state).then(newVersion => {
            if (!newVersion) {
                return;
            }
            navigateToVersion(newVersion);
        });
    };

    const clone = () => {
        bsVersionManagerService.cloneVersion(state).then(newVersion => {
            if (!newVersion) {
                return;
            }
            navigateToVersion(newVersion);
        });
    };

    const handleTabChange = (index: number) => {
        setCurrentTabIndex(index);
        // Installing BSIPA in the Mods tab reinstalls the ARM64 build or, if that failed, makes a
        // reinstall necessary
        if (tabs[index] === "arm64") {
            loadArm64Status();
        }
    };

    const handleModsDisclaimerDecline = () => {
        setCurrentTabIndex(() => 0);
    };

    const openShareFolderModal = () => {
        modalService.openModal(ShareFoldersModal, {data: state});
    };

    const createLaunchShortcut = async () => {
        const { exitCode, data } = await modalService.openModal(CreateLaunchShortcutModal, {data: state});
        if(exitCode !== ModalExitCode.COMPLETED){ return; }

        lastValueFrom(bsLauncher.createLaunchShortcut(data.launchOption, data.steamShortcut)).then(() => {
            notification.notifySuccess({
                title: "notifications.create-launch-shortcut.success.title",
                desc: `notifications.create-launch-shortcut.success.${data.steamShortcut ? "msg-steam" : "msg"}`
            });
        }).catch(() => {
            notification.notifyError({
                title: "notifications.types.error",
                desc: "notifications.create-launch-shortcut.error.msg"
            });
        });
    }

    // If state/version is not properly set, or becomes null for some reason
    //   redirect user to the available-versions page
    if (!state) {
        logRenderError(`Missing state/version for "${url}"`);
        return <Navigate to="/available-versions" replace />;
    }

    return (
        <>
            <BsmImage className="absolute w-full h-full top-0 left-0 object-cover" image={state.ReleaseImg || DefautVersionImage} errorImage={DefautVersionImage} />
            <div className="relative flex items-center flex-col w-full h-full text-gray-200 backdrop-blur-lg">
                <TabNavBar className="my-4" tabIndex={currentTabIndex} tabsText={tabs.map(tab => `misc.${tab}`)} onTabChange={handleTabChange} />
                <div className="w-full min-h-0 grow flex transition-transform duration-300" style={{ transform: `translate(${-(currentTabIndex * 100)}%, 0)` }}>
                    <LaunchSlide version={state} />
                    {tabs.includes("maps") && (
                        <div className="w-full shrink-0 px-3 pb-3 flex flex-col items-center">
                            <MapsPlaylistsPanel version={state} isActive={currentTabIndex === tabIndex("maps")} />
                        </div>
                    )}
                    {tabs.includes("models") && (
                        <div className="w-full shrink-0 px-3 pb-3 flex flex-col items-center">
                            <ModelsPanel version={state} isActive={currentTabIndex === tabIndex("models")} goToMods={() => setCurrentTabIndex(() => tabIndex("mods"))} />
                        </div>
                    )}
                    <ModsSlide ref={modsSlideRef} version={state} isActive={currentTabIndex === tabIndex("mods")} onDisclamerDecline={handleModsDisclaimerDecline} />
                    {showArm64Tab && <Arm64Slide version={state} status={arm64Status} onStatusChange={loadArm64Status} />}
                </div>
            </div>
            <BsmDropdownButton className="absolute top-3 right-4 h-9 w-9 bg-light-main-color-2 dark:bg-main-color-2 rounded-md" items={[
                { text: "pages.version-viewer.dropdown.open-folder", icon: "folder", onClick: openFolder },
                // Main refuses to verify official installs (their store verifies them)
                !state.steam && !state.oculus && { text: "pages.version-viewer.dropdown.verify-files", icon: "task", onClick: verifyFiles },
                !state.steam && !state.oculus && { text: "pages.version-viewer.dropdown.edit", icon: "edit", onClick: edit },
                !state.oculus && { text: "pages.version-viewer.dropdown.clone", icon: "copy", onClick: clone },
                { text: "pages.version-viewer.dropdown.shared-folders", icon: "link", onClick: openShareFolderModal },
                { text: "pages.version-viewer.dropdown.create-shortcut", icon: "shortcut", onClick: createLaunchShortcut },
                !state.steam && !state.oculus && { text: "pages.version-viewer.dropdown.uninstall", icon: "trash", onClick: uninstall }]} />
        </>
    );
}
