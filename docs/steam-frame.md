# How to install BSManager on the Steam Frame

> [!NOTE]
> The command below installs the newest version on this fork's
> [releases page](https://github.com/KShizuko/bs-manager/releases). As long as that page is empty, it
> stops with a 404 error and installs nothing.

This fork runs on the Steam Frame (ARM64 SteamOS). Installing it takes one command:

```sh
curl -fsSL https://github.com/KShizuko/bs-manager/releases/latest/download/install.sh | bash
```

It installs BSManager to `~/Applications/BSManager.AppImage` and adds it to the app menu (a `.desktop`
entry with icon). It stops if the download doesn't match the release's checksums. If
[DaVarga's build](https://github.com/DaVarga/bs-manager) is installed there, it is replaced; your
versions, settings and Steam login stay.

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
curl -fsSL https://github.com/KShizuko/bs-manager/releases/latest/download/install.sh | bash
```

When it prints `done`, BSManager is in the Frame's **Launch program** list (see Option A, step 4).

## Optional: check where the release came from

The checksums show that the download matches the release. GitHub's build attestation also shows that the files
were built by this repository's release workflow from its `master` branch. Checking it needs the
[GitHub CLI](https://cli.github.com) (`gh`, signed in), which SteamOS doesn't include, so do it on your
PC. Download the files from the releases page, or with the first command, then check both:

```sh
gh release download -R KShizuko/bs-manager -p install.sh -p "*-arm64.AppImage"
gh attestation verify install.sh -R KShizuko/bs-manager --signer-workflow KShizuko/bs-manager/.github/workflows/release.yml --source-ref refs/heads/master --deny-self-hosted-runners
gh attestation verify BSManager-<version>-arm64.AppImage -R KShizuko/bs-manager --signer-workflow KShizuko/bs-manager/.github/workflows/release.yml --source-ref refs/heads/master --deny-self-hosted-runners
```

If both succeed, copy exactly these files to the Frame and install them instead of using the command above:

```sh
scp install.sh BSManager-<version>-arm64.AppImage steamos@frame:
ssh steamos@frame "bash install.sh --appimage BSManager-<version>-arm64.AppImage"
```

## First start

1. BSManager asks for your **Proton folder**. Choose
   `/home/steamos/.local/share/Steam/steamapps/common/Proton 11.0 (ARM64)`.
2. Sign in with Steam and download or select a Beat Saber version the native ARM64 build supports
   (see bs-arm64's [Game versions](https://github.com/KShizuko/bs-arm64#game-versions)).
3. **Launch** the version once and wait until the menu appears, then quit. The first start takes a
   while. It creates BSManager's Wine prefix, which installing mods needs.

## Native ARM64 Beat Saber

BSManager runs the x64 version of Beat Saber through emulation. For the versions its bs-arm64
release was tested with it can install a native ARM64 build instead,
which needs less than half the CPU time per frame. The ARM64 tab shows that list for other versions.

BSManager comes with one checked bs-arm64 release and doesn't download another; a newer one arrives
with a BSManager update. The installer still downloads the game engine's ARM64 files from Unity.

1. Select the Beat Saber version in BSManager. To keep the x64 version too, work on a copy: gear
   menu at the top right → **Clone**.

   ![Version menu with Clone](images/steam-frame/bsm-clone.webp)

2. Open the **ARM64** tab next to Mods and click **Install**. Keep **Mod support (BSIPA)** checked to
   use mods. It's only available with a BSIPA version the release was tested with, for now **4.3.8**. If
   you have an older one, uninstall BSIPA in the Mods tab and install it again. BeatMods has no
   mods for some game versions, so those install without mods.

   ![ARM64 tab before installing](images/steam-frame/bsm-arm64-tab.webp)

3. When the log ends with `done`, the version is native. Launch it as usual. **Reinstall** after a
   Proton update or a new bs-arm64 release, and **Uninstall** puts the x64 files back.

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

## Not included

This build leaves out some of BSManager's features:

- **Maps, playlists and models**, including BeatSaver's and ModelSaber's **OneClick** buttons and
  `.bplist` files. To use the same maps in several versions, share their `CustomLevels` folder: gear
  menu → **Shared folders**.
- **Updates from within the app.** BSManager doesn't look for new versions of itself.

Everything else works as in BSManager, including desktop and Steam shortcuts.

## Update or remove

- **Update:** run the install command again. The list of Beat Saber versions comes with BSManager: a
  game version newer than that list, Steam's own copy included, isn't shown until BSManager is updated.
- **Remove:**
  ```sh
  curl -fsSL https://github.com/KShizuko/bs-manager/releases/latest/download/install.sh | bash -s -- --uninstall
  ```
  Your versions, maps and settings in `~/.local/share/BSManager` stay.
