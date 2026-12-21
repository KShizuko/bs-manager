export enum DepotDownloaderEventType {
    Error = "Error",
    Warning = "Warning",
    Info = "Info",
}

export interface DepotDownloaderEvent<T = unknown> {
    type: DepotDownloaderEventType;
    subType: DepotDownloaderEventTypes;
    data?: T;
}

export type DepotDownloaderEventTypes = DepotDownloaderErrorEvent | DepotDownloaderWarningEvent | DepotDownloaderInfoEvent;

export enum DepotDownloaderInfoEvent {
    Start = "Start",
    Password = "Password",
    Guard = "Guard",
    TwoFA = "2FA",
    Progress = "Progress",
    Validated = "Validated",
    Finished = "Finished",
    SteamID = "SteamID",
    QRCode = "QRCode",
    MobileApp = "MobileApp",
}

export enum DepotDownloaderErrorEvent {
    ExeNotFoundWindows = "ExeNotFoundWindows",
    ExeNotFoundLinux = "ExeNotFoundLinux",
    Password = "Password",
    InvalidCredentials = "InvalidCredentials",
    NoManifest = "NoManifest",
    DirectoryCreate = "DirectoryCreate",
    NotAvailableApp = "NotAvailableApp",
    DepotNotFound = "DepotNotFound",
    NotCompleted = "NotCompleted",
    InvalidManifest = "InvalidManifest",
    UnpinnedManifest = "UnpinnedManifest",
    NoValidKeys = "NoValidKey",
    NoManifestCode = "NoManifestCode",
    _401 = "401",
    _404 = "404",
    NoServer = "NoServer",
    SteamLib = "SteamLib",
    NotAllowed = "NotAllowed",
    ConnectionTimeout = "ConnectionTimeout",
    ConnectionError = "ConnectionError",
    RateLimitExceeded = "RateLimitExceeded",
    TokenRejected = "TokenRejected",
    LicenceError = "LicenceError",
    AccessDenied = "AccessDenied",
    /** A CDN refused the content (HTTP 403); unlike AccessDenied it says nothing about the account. */
    ContentDenied = "ContentDenied",
    Unknown = "Unknown",
}

export enum DepotDownloaderWarningEvent {
    ManifestChecksum = "ManifestChecksum",
    ConnectionTimeout = "ConnectionTimeout",
    SessionNotRevoked = "SessionNotRevoked",
    Unknown = "Unknown",
}
