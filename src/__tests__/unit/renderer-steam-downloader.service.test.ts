import { Subject, of } from "rxjs";
import { logRenderError } from "renderer";
import { IpcService } from "renderer/services/ipc.service";
import { ModalExitCode, ModalService } from "renderer/services/modale.service";
import { NotificationService } from "renderer/services/notification.service";
import { ProgressBarService } from "renderer/services/progress-bar.service";
import { SteamDownloaderService } from "renderer/services/bs-version-download/steam-downloader.service";
import { BSVersion } from "shared/bs-version.interface";
import { SteamDownloadEvent } from "shared/models/bs-version-download/steam-download.model";

jest.mock("renderer", () => ({ logRenderError: jest.fn() }));
jest.mock("renderer/services/ipc.service", () => ({ IpcService: { getInstance: jest.fn() } }));
jest.mock("renderer/services/modale.service", () => ({
    ModalExitCode: { COMPLETED: 0, CANCELED: 2 },
    ModalService: { getInstance: jest.fn() },
}));
jest.mock("renderer/services/notification.service", () => ({ NotificationService: { getInstance: jest.fn() } }));
jest.mock("renderer/services/progress-bar.service", () => ({ ProgressBarService: { getInstance: jest.fn() } }));
jest.mock("renderer/components/modal/modal-types/bs-downgrade/login-to-steam-modal.component", () => ({ LoginToSteamModal: jest.fn() }));
jest.mock("renderer/components/modal/modal-types/bs-downgrade/steam-guard-modal.component", () => ({ SteamGuardModal: jest.fn() }));
jest.mock("renderer/components/modal/modal-types/bs-downgrade/steam-mobile-approve-modal.component", () => ({ SteamMobileApproveModal: jest.fn() }));

const PASSWORD = "correct-horse-battery";
const version: BSVersion = { BSVersion: "1.40.0", BSManifest: "12345678901234567890" };
const flush = async () => { for (let i = 0; i < 10; i++) { await new Promise<void>(resolve => { setImmediate(resolve); }); } };

describe("renderer Steam download login", () => {
    it("sends the password only in the login answer, never as a log filter", async () => {
        const events = new Subject<SteamDownloadEvent>();
        const sendV2 = jest.fn((channel: string) => (channel === "bs-steam-download" ? events : of(true)));
        (IpcService.getInstance as jest.Mock).mockReturnValue({ sendV2 });
        (ModalService.getInstance as jest.Mock).mockReturnValue({
            openModal: jest.fn(async () => ({ exitCode: ModalExitCode.COMPLETED, data: { method: "form", username: "account", password: PASSWORD, stay: true } })),
        });
        (NotificationService.getInstance as jest.Mock).mockReturnValue({ notifySuccess: jest.fn(), notifyWarning: jest.fn(), notifyError: jest.fn() });
        (ProgressBarService.getInstance as jest.Mock).mockReturnValue({ require: () => true, show: jest.fn(), hide: jest.fn() });

        const download = SteamDownloaderService.getInstance().download(version, { isVerification: false, onStart: jest.fn() });
        await flush();
        events.next({ type: "Started", downloadId: "download-1", version, isVerification: false });
        events.next({ type: "NeedsLogin" });
        await flush();
        events.complete();
        await download;

        expect(sendV2).toHaveBeenCalledWith("bs-steam-download-respond", { downloadId: "download-1", answer: { type: "Password", username: "account", password: PASSWORD, stay: true } });
        const elsewhere = [...sendV2.mock.calls.filter(([channel]) => channel !== "bs-steam-download-respond"), ...(logRenderError as jest.Mock).mock.calls];
        expect(JSON.stringify(elsewhere)).not.toContain(PASSWORD);
    });
});
