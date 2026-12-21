
export const DISCORD_URL = "https://discord.gg/uSqbHVpKdV";
export const GITHUB_URL = "https://github.com/Zagrios/bs-manager";

// Top-level version folders that are never linked to the shared folder: the game itself, its mod
// loader and the download state. Linking moves a folder's contents away, so main refuses them.
export const UNSHAREABLE_VERSION_FOLDERS: readonly string[] = [".DepotDownloader", ".bs-download", "Beat Saber_Data", "IPA", "Libs", "Plugins", "MonoBleedingEdge"];
// Below Beat Saber_Data only the custom level folders hold user content that can be shared.
export const SHAREABLE_GAME_DATA_FOLDERS: readonly string[] = ["CustomLevels", "CustomWIPLevels"];

// Names are compared case-insensitively: Windows and Proton/Wine resolve "plugins" to "Plugins".
const includesName = (names: readonly string[], name: string): boolean => names.some(candidate => candidate.toLowerCase() === name.toLowerCase());

/** Whether a version folder (relative to the version) may be linked to the shared folder. */
export function isShareableVersionFolder(relativeFolder: string): boolean {
    const [top, ...rest] = relativeFolder.split(/[\\/]+/).filter(segment => segment !== "");
    if (!top) {
        return false;
    }
    if (top.toLowerCase() === "beat saber_data") {
        return rest.length > 0 && includesName(SHAREABLE_GAME_DATA_FOLDERS, rest[0]);
    }
    return !includesName(UNSHAREABLE_VERSION_FOLDERS, top);
}
