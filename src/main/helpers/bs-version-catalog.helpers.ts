import { BSVersion } from "shared/bs-version.interface";

// Formats taken from the bundled assets/jsons/bs-versions.json (e.g. "1.40.8", "0.10.2p1").
const BS_VERSION_FORMAT = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:p\d{1,4})?$/;
// Steam manifest ids are u64 and Oculus binary ids are numeric, both stored as strings.
const NUMERIC_ID_FORMAT = /^\d{1,20}$/;
const UNIX_SECONDS_FORMAT = /^\d{1,12}$/;
const YEAR_FORMAT = /^\d{4}$/;

function matches(value: unknown, format: RegExp): value is string {
    return typeof value === "string" && format.test(value);
}

function isHttpsUrl(value: unknown): value is string {
    if (typeof value !== "string") {
        return false;
    }
    try {
        return new URL(value).protocol === "https:";
    } catch {
        return false;
    }
}

/**
 * Rebuilds one catalog entry from an allow-list of fields.
 * The catalog chooses the folder a version lives in and the build that is downloaded, so it must
 * never inject fields such as `name`, `path`, `steam` or `oculus`: only the main process sets those
 * for versions it detects locally. Returns null when an identifying field is missing or malformed.
 */
export function parseBSVersionCatalogEntry(value: unknown): BSVersion | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return null;
    }

    const { BSVersion: bsVersion, BSManifest, OculusBinaryId, ReleaseURL, ReleaseImg, ReleaseDate, year, recommended } = value as Record<string, unknown>;

    if (!matches(bsVersion, BS_VERSION_FORMAT)) {
        return null;
    }
    const version: BSVersion = { BSVersion: bsVersion };

    // The download ids are optional, but a malformed one refuses the whole entry.
    if (BSManifest !== undefined) {
        if (!matches(BSManifest, NUMERIC_ID_FORMAT)) {
            return null;
        }
        version.BSManifest = BSManifest;
    }
    if (OculusBinaryId !== undefined) {
        if (!matches(OculusBinaryId, NUMERIC_ID_FORMAT)) {
            return null;
        }
        version.OculusBinaryId = OculusBinaryId;
    }

    // Display-only fields: a malformed one is dropped and the entry kept. Links must be https
    // because the renderer opens ReleaseURL externally.
    if (isHttpsUrl(ReleaseURL)) {
        version.ReleaseURL = ReleaseURL;
    }
    if (isHttpsUrl(ReleaseImg)) {
        version.ReleaseImg = ReleaseImg;
    }
    if (matches(ReleaseDate, UNIX_SECONDS_FORMAT)) {
        version.ReleaseDate = ReleaseDate;
    }
    if (matches(year, YEAR_FORMAT)) {
        version.year = year;
    }
    if (typeof recommended === "boolean") {
        version.recommended = recommended;
    }

    return version;
}

/**
 * Matches `bsVersion` as a whole version in globalgamemanagers, e.g. in its "1.40.8_7400" string.
 * On the left a digit or "." is refused, so "1.2" doesn't match inside "1.2.10" and "1.40.8" not
 * inside "11.40.8". On the right only a continuing number (a digit or ".<digit>") or a "p<digit>"
 * suffix is refused, so "1.40.1" doesn't match inside "1.40.10" or "1.40.1p1". Anything else may
 * follow: a "_<build>" suffix, or, since Unity pads strings to 4-byte multiples, the next field's
 * bytes right after an 8-character version such as "0.10.2p1".
 */
export function bsVersionTokenPattern(bsVersion: string): RegExp {
    const escaped = bsVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![0-9.])${escaped}(?![0-9]|\\.[0-9]|p[0-9])`);
}

/**
 * Parses the version catalog entry by entry. Malformed entries and repeated BSVersions are left
 * out; returns null when the catalog is not an array.
 */
export function parseBSVersionCatalog(value: unknown): BSVersion[] | null {
    if (!Array.isArray(value)) {
        return null;
    }

    const versions: BSVersion[] = [];
    const seen = new Set<string>();

    for (const entry of value) {
        const version = parseBSVersionCatalogEntry(entry);
        if (!version || seen.has(version.BSVersion)) {
            continue;
        }
        seen.add(version.BSVersion);
        versions.push(version);
    }

    return versions;
}
