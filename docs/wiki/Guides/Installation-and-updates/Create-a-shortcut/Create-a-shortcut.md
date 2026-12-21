## Table of Contents

- [How to create a shortcut on Windows](#how-to-create-a-shortcut-on-windows)
    - [On desktop](#on-desktop)
    - [On taskbar](#on-taskbar)
- [How to create a shortcut on Linux](#how-to-create-a-shortcut-on-linux)
- [How to create a shortcut on Steam](#how-to-create-a-shortcut-on-steam)

## How to create a shortcut on Windows

### On Desktop

1. Launch [BSManager](https://www.bsmanager.io) and select your version.
2. Click on the gear icon at the top-right corner of the version.
3. Click on the __`Create a Shortcut`__ button.
4. Choose your launch options.
5. Click on __`Create a Shortcut`__. It should now appear on your desktop.

<div align="center">
    <img src="../wiki/Guides/Installation-and-updates/Create-a-shortcut/BsmShortcutInterface.png" alt="SeeTxtFile.png" />
</div>

### On Taskbar

The desktop shortcut starts BSManager itself (`BSManager.exe --launch=<id>`), so you can pin it directly: right-click the shortcut and choose __`Pin to taskbar`__ (on Windows 11 under __`Show more options`__).

Shortcuts don't contain the version or launch options themselves. The id refers to the settings BSManager saved when you created the shortcut, so a shortcut only works with the BSManager installation that created it. Shortcuts created by older versions of BSManager (with a `bsmanager://` link) no longer work; create them again.

## How to create a shortcut on Linux

Follow the [desktop shortcut steps above](#on-desktop). BSManager creates a `.desktop` shortcut, including when installed with Flatpak or as an AppImage.

Linux desktop and Steam shortcuts open BSManager with the selected version and launch options, just like on Windows. The game uses BSManager's current Proton configuration when launched, so changing the Proton folder does not require recreating these shortcuts.

Shortcuts keep the launch options you tick. They start the version like the __`Launch`__ button does, with the advanced launch command BSManager saved for that version (including the custom launch options that were ticked): the one you last confirmed in BSManager's own dialog when you launched it. The shortcut itself never holds a command, so changing the version's launch command also changes what its shortcuts run.

Shortcuts created by older versions of BSManager pass a `bsmanager://` link and no longer start the game; create them again. Existing shortcuts that launch Proton directly keep their original command.

## How to create a shortcut on Steam

1. Launch [BSManager](https://www.bsmanager.io) and select your version.
2. Click on the gear icon at the top-right corner of the version.
3. Click on the __`Create a Shortcut`__ button.
4. Choose your launch options.
5. Click on __`Create a Shortcut`__. It should now appear on your desktop.

<div align="center">
    <img src="../wiki/Guides/Installation-and-updates/Create-a-shortcut/SteamShortcutCheck.png" alt="SeeTxtFile.png" />
</div>
