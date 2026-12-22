# How to install BSManager on the Steam Frame

> [!WARNING]
> This hardened fork has no release yet. The install command on this page still installs
> [DaVarga's build](https://github.com/DaVarga/bs-manager), and running it again replaces a build of
> this fork with that one. The instructions for this fork come with its first release.

This fork runs on the Steam Frame (ARM64 SteamOS). Installing it takes one command:

```sh
curl -fsSL https://github.com/DaVarga/bs-manager/releases/latest/download/install.sh | bash
```

It installs BSManager to `~/Applications/BSManager.AppImage` and adds it to the app menu (a
`.desktop` entry with icon).

There are two ways to run the command. On the Frame itself you type with the on-screen keyboard.
From a PC over SSH you can use a real keyboard, or just paste.

## Before you start

- Beat Saber in your Steam library.
- **Proton 11.0 (ARM64)** and **Steam Linux Runtime 4.0 for arm64** installed. Steam installs both
  the first time you start a Windows game; otherwise install them from the library (**Tools**).

## Option A: on the Frame, with the on-screen keyboard

1. In VR, open the dashboard and click **+** in the bar at the bottom. A **Launch program** list
   opens. Choose **Konsole** (the terminal).

   ![Launch program list with BSManager and Konsole](images/steam-frame/vr-launch-program.webp)

2. Click the **keyboard icon** under the Konsole window to open the on-screen keyboard.
3. Type the command above exactly and press Enter. Watch out for:
   - `-fsSL`: capital `S` and `L`
   - `|`: the pipe character before `bash`
   - no spaces inside the address

   If the command is open in a browser on the Frame, copy it there and use Konsole's **Paste**
   button (top right) instead of typing it.
4. When it prints `done`, close Konsole. **BSManager** is now in the same **Launch program** list.

   ![BSManager in VR: keyboard icon under the window, + in the dashboard bar](images/steam-frame/vr-bsmanager.webp)

## Option B: from your PC over SSH

Set this up once on the Frame:

1. **Settings → System → Enable Developer Mode.**
2. In the developer settings, set a **password** for the `steamos` user. SSH is then available.

Then on your PC, open **PowerShell** (Windows 10/11 ships `ssh`) or a terminal (Linux, macOS) and
connect:

```sh
ssh steamos@frame
```

Depending on your network, the Frame is reachable as `frame`, `frame.lan` or `frame.local`. If
none of them works, use its IP address from your router, for example `ssh steamos@192.168.1.56`.

Answer `yes` to the fingerprint question the first time and enter the password. Then run the
install command:

```sh
curl -fsSL https://github.com/DaVarga/bs-manager/releases/latest/download/install.sh | bash
```

When it prints `done`, BSManager is in the Frame's **Launch program** list (see Option A, step 4).

## First start

1. BSManager asks for your **Proton folder**. Choose
   `/home/steamos/.local/share/Steam/steamapps/common/Proton 11.0 (ARM64)`.
2. Sign in with Steam and download or select a Beat Saber version the native ARM64 build supports
   (see bs-arm64's [Game versions](https://github.com/KShizuko/bs-arm64#game-versions)).
   BSManager only downloads versions whose file list matches a fingerprint it ships with, taken
   from what Steam's own client installed. For now that's **1.44.1**. Downloading or verifying
   (**Verify files**) other versions is refused before BSManager contacts Steam, with a message
   that it has no verified fingerprint for them, until a later BSManager adds theirs.
3. **Launch** the version once and wait until the menu appears, then quit. The first start takes a
   while. It creates BSManager's Wine prefix, which installing mods needs.

## Native ARM64 Beat Saber

BSManager runs the x64 version of Beat Saber through emulation. For the versions its bs-arm64 release
was tested with it can install a native ARM64 build instead, which needs less than half the CPU time
per frame. The ARM64 tab shows that list for other versions.

BSManager comes with one checked bs-arm64 release and never downloads another; a newer one arrives
with a BSManager update. The installer itself downloads the game engine's ARM64 files from Unity's
servers (about 500 MB, once) and checks them against fixed checksums.

1. Select the Beat Saber version in BSManager. To keep the x64 version too, work on a copy: gear
   menu at the top right → **Clone**.

   ![Version menu with Clone](images/steam-frame/bsm-clone.webp)

2. Open the **ARM64** tab next to Mods and click **Install**. Keep **Mod support (BSIPA)** checked to
   use mods. It's only available with a BSIPA version the release was tested with, for now **4.3.8**; if
   you have an older one, update it in the Mods tab first. BeatMods has no mods for some game versions,
   so those install without mods.

   ![ARM64 tab before installing](images/steam-frame/bsm-arm64-tab.webp)

3. When the log ends with `done`, the version is native. Launch it as usual. **Uninstall** puts the
   x64 files back.

   BSManager reinstalls the ARM64 files by itself when they are outdated: after you install or update
   **BSIPA** in the Mods tab (that puts BSIPA's x64 files back), and at the next launch after a Proton
   update or a BSManager update with a new bs-arm64 release. That launch takes longer, and it needs
   internet if the release uses other Unity files (about 500 MB).

   If that fails, BSManager doesn't start the version and asks you to press **Reinstall** in the ARM64
   tab, where the log shows what's wrong. It also asks instead of reinstalling by itself for Steam's
   own copy of the game, after a game update, and with a BSIPA version the release wasn't tested with.

   If you installed the ARM64 build without mod support and add BSIPA later, tick **Mod support
   (BSIPA)** and press **Reinstall**; until then mods don't load.

   If Proton updates to a build this BSManager's bs-arm64 release has no files for, the tab says so.
   Wait for a BSManager update, or press **Uninstall** to play the x64 version meanwhile.

   ![ARM64 tab after installing](images/steam-frame/bsm-arm64-installed.webp)

Tip: turn off **Adaptive SFX** (Solo → song selection → **Player Settings** tab next to the song
list). On ARM64 its loudness measurement is expensive and makes frame times less steady.

Tip: turn off **Screen Distortion** in the game's graphics settings. It costs a lot of GPU time on the
Frame, and bs-arm64 v0.1.6 shows frozen ghost images with it on.

Details: [bs-arm64](https://github.com/KShizuko/bs-arm64).

## Foveated rendering

**Native ARM64 versions:** open Beat Saber in your **Steam** library → ⚙ → **Properties** →
**Performance** and turn on **Foveated Rendering**. bs-arm64 reads that switch and starts the game
with SteamVR's eye-tracked foveated rendering, as Steam does: the area you look at is rendered at full
resolution and the edges at lower resolution, which saves GPU time and battery. Steam's default is
mild; for stronger foveation add `FDM_DEBUG=enable,hi %command%` as launch command in the version's
**Launch** tab.

**x64 versions** start without foveated rendering. To turn it on, add
`FDM_DEBUG=enable VK_INSTANCE_LAYERS=VK_LAYER_VALVE_rpo:VK_LAYER_VALVE_fdm_injection %command%` as launch
command in the version's **Launch** tab. Don't set it on a native ARM64 version.

BSManager saves the launch command for each version, and the **Launch** tab shows the saved one of
the version you select. The saved command is the text in the field followed by the custom launch
options you have ticked. When you press **Launch** and that command is new or changed, BSManager
shows it in its own dialog first and saves it only if you choose **Save**: once per version, and again
after you decline. Clearing it needs no confirmation. The version then always starts with the saved
command: from the **Launch** button, a double click in the version list, and shortcuts that BSManager
creates (gear menu → **Create a shortcut**, also as a Steam library entry). So ticked custom launch
options apply to double clicks and shortcuts too, once saved via **Launch**. A shortcut itself holds only the version and the
launch options you tick, so it picks up a command you change later. A launch command typed before
this version of BSManager isn't carried over; type it again. On Windows, a launch as administrator
starts the game without the launch command, as before.

BSManager runs the launch command without a shell, so it supports only this much: `NAME=value`
settings at the start, an optional program (such as `gamemoderun` or `gamescope … --`) and its
arguments, and `%command%` as a word of its own for where the game goes (without it, the words become
arguments of the game). Words are separated by spaces; `'…'` or `"…"` keep spaces inside one word.
Everything else is passed as written: no `$VAR` or `~` expansion, no `$(…)` or backticks, no
backslash escapes, and no `|`, `;`, `&&` or `>`.

## Not included in this build

This build keeps version downloads, mods, the ARM64 tab, launching and shortcuts, settings and
shared folders. It leaves out:

- **Maps:** the map browser (BeatSaver), the installed maps list with its preview, delete, import
  and export. Shared folders can still share a version's `CustomLevels` folder with other versions.
- **Playlists:** browsing, installing, deleting and exporting playlists, and opening `.bplist`
  files with BSManager. They need a PlaylistManager plugin, which doesn't exist for 1.44.1 yet.
- **Models:** browsing and downloading from ModelSaber, and the installed models list.
- **OneClick links:** BeatSaver's and ModelSaber's OneClick buttons (`beatsaver://`, `bsplaylist://`,
  `modelsaber://`, `web+bsmap://`) don't open BSManager. Running the install command again removes
  the registration an older version made.
- **Updates from within the app:** BSManager doesn't look for new versions, tell you about them or
  install them. See [Update or remove](#update-or-remove).

## Shortcuts from older versions

Shortcuts created by an older BSManager (they pass a `bsmanager://launch` link) no longer start the
game. Delete the old shortcut or Steam library entry and create it again: select the version, open
the gear menu at the top right and choose **Create a shortcut**. Running the install command again
also removes the old `bsmanager://` link registration.

## Update or remove

- **Update:** by hand, from a release of this fork that you have checked (its build-provenance
  attestation shows that it was built from this source). There is no such release yet. The list of
  Beat Saber versions comes with BSManager: a game version newer than that list is neither offered
  for download nor recognised (not even Steam's own copy after a Steam update) until you update
  BSManager.
- **Versions folder:** keep every Beat Saber version inside BSManager's versions folder. BSManager
  ignores a version folder that is a symlink pointing outside it.
- **Remove:**
  ```sh
  curl -fsSL https://github.com/DaVarga/bs-manager/releases/latest/download/install.sh | bash -s -- --uninstall
  ```
  Your versions, maps and settings in `~/.local/share/BSManager` stay.
