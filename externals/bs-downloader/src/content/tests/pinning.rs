//! The manifest pin: its canonical digest, and the built-in pin recomputed from the manifest that
//! Steam's own client downloaded and installed (copied from a Steam Frame's steamapps/depotcache).

use std::collections::BTreeMap;

use super::*;

/// Steam's local copy of Beat Saber 1.44.1's manifest: names decrypted, signature section empty.
const STEAM_COPY: &[u8] = include_bytes!("steam-client/620981_7621452421350879947.manifest");
/// `sha1sum` of every file in that installation, as `<sha1>  ./<path>`.
const INSTALLED_SHA1S: &str = include_str!("steam-client/bs1441-sha1.txt");
const DEPOT: u32 = 620_981;
const MANIFEST: u64 = 7_621_452_421_350_879_947;

fn steam_copy() -> Manifest {
    format::parse(STEAM_COPY, format::Names::Plaintext).unwrap()
}

#[test]
fn the_built_in_pin_is_the_digest_of_steams_own_manifest() {
    assert_eq!(
        hex(&pin::sha256(STEAM_COPY)),
        "cabf851ce888ff4ca81e5501f34bb4134cb077047f3e058218149dcd6a6cfe69",
        "the committed copy is byte for byte the file read on the Frame"
    );
    let manifest = steam_copy();
    assert_eq!((manifest.depot_id, manifest.manifest_id), (DEPOT, MANIFEST));
    validate_manifest_files(&manifest.files).unwrap();
    let computed = pin_of(&manifest.files);
    assert_eq!(
        pin::built_in(DEPOT, MANIFEST),
        Some(computed.as_str()),
        "the digest computed from Steam's copy is {computed}"
    );
    assert!(is_pinned(DEPOT, MANIFEST));
    assert!(!is_pinned(DEPOT, MANIFEST + 1) && !is_pinned(DEPOT + 1, MANIFEST));
    // Steam's copy has plaintext names, so it is never accepted as a CDN manifest.
    assert!(matches!(
        parse_manifest(STEAM_COPY, &KEY),
        Err(ContentError::InvalidData(reason)) if reason == "steam.format.unencryptedFileNames"
    ));
}

#[test]
fn steams_manifest_lists_exactly_the_files_steam_installed() {
    let lines: Vec<_> = INSTALLED_SHA1S
        .lines()
        .filter(|line| !line.is_empty())
        .collect();
    assert_eq!(lines.len(), 541);
    let installed: BTreeMap<String, String> = lines
        .iter()
        .map(|line| {
            let (sha1, path) = line.split_once("  ./").expect("a sha1sum line");
            (path.to_owned(), sha1.to_owned())
        })
        // Written by the game when it first starts; it isn't part of the depot.
        .filter(|(path, _)| path != "BeatSaberVersion.txt")
        .collect();
    assert_eq!(installed.len(), 540, "no path is listed twice");
    let listed: BTreeMap<String, String> = steam_copy()
        .files
        .iter()
        .filter(|file| !file.is_directory())
        .map(|file| (file.name.clone(), hex(&file.sha)))
        .collect();
    assert_eq!(listed, installed);
}

#[test]
fn steams_manifest_is_well_inside_the_parser_limits() {
    // The figures quoted beside the limits in format.rs.
    let files = steam_copy().files;
    assert_eq!(files.len(), 566);
    assert_eq!(files.iter().map(|file| file.chunks.len()).max(), Some(64));
    let chunks: Vec<_> = files.iter().flat_map(|file| &file.chunks).collect();
    assert_eq!(chunks.len(), 2_098);
    assert_eq!(files.iter().map(|file| file.name.len()).max(), Some(146));
    assert!(chunks.iter().all(|chunk| chunk.compressed_size > 0));
}

fn directory(name: &str) -> ManifestFile {
    ManifestFile {
        name: name.into(),
        flags: 64,
        ..Default::default()
    }
}

#[test]
fn the_digest_is_deterministic_and_ignores_entry_order() {
    let mut files = vec![
        file("Beat Saber.exe", &[b"game"]),
        file("Beat Saber_Data/app.info", &[b"info", b"more"]),
        directory("Beat Saber_Data"),
        file("empty", &[]),
    ];
    let digest = pin::digest(&files);
    assert_eq!(pin::digest(&files), digest);
    files.reverse();
    assert_eq!(pin::digest(&files), digest);
    files.rotate_left(1);
    assert_eq!(pin::digest(&files), digest);
    // Even duplicate paths, which validation refuses later, have one order.
    let twice = [file("a", &[b"one"]), file("a", &[b"two"])];
    let swapped = [twice[1].clone(), twice[0].clone()];
    assert_eq!(pin::digest(&twice), pin::digest(&swapped));
}

fn changed_digest(files: &[ManifestFile], change: &dyn Fn(&mut ManifestFile)) -> [u8; 32] {
    let mut files = files.to_vec();
    change(&mut files[0]);
    pin::digest(&files)
}

#[test]
fn the_digest_covers_what_is_installed_and_how_and_nothing_else() {
    let base = vec![file("bin/game.exe", &[b"game", b"data"]), directory("bin")];
    let digest = pin::digest(&base);
    // What the downloader installs or acts on.
    assert_ne!(changed_digest(&base, &|file| file.name = "bin/Game.exe".into()), digest);
    assert_ne!(changed_digest(&base, &|file| file.size += 1), digest);
    assert_ne!(changed_digest(&base, &|file| file.sha[0] ^= 1), digest);
    assert_ne!(changed_digest(&base, &|file| file.flags |= 32), digest);
    assert_ne!(changed_digest(&base, &|file| file.flags |= 64), digest);
    assert_ne!(changed_digest(&base, &|file| file.flags |= 512), digest);
    assert_ne!(changed_digest(&base, &|file| file.link_target = "elsewhere".into()), digest);
    assert_ne!(pin::digest(&base[..1]), digest);
    let mut more = base.clone();
    more.push(file("bin/extra", &[b"extra"]));
    assert_ne!(pin::digest(&more), digest);
    // How each file is fetched: every chunk field.
    assert_ne!(changed_digest(&base, &|file| file.chunks.clear()), digest);
    assert_ne!(changed_digest(&base, &|file| { file.chunks.pop(); }), digest);
    assert_ne!(changed_digest(&base, &|file| file.chunks[1].sha[0] ^= 1), digest);
    assert_ne!(changed_digest(&base, &|file| file.chunks[1].adler ^= 1), digest);
    assert_ne!(changed_digest(&base, &|file| file.chunks[1].offset += 1), digest);
    assert_ne!(changed_digest(&base, &|file| file.chunks[1].original_size += 1), digest);
    assert_ne!(changed_digest(&base, &|file| file.chunks[1].compressed_size += 1), digest);
    // Chunk order, Windows separators, and what the downloader doesn't act on.
    assert_eq!(changed_digest(&base, &|file| file.chunks.reverse()), digest);
    assert_eq!(changed_digest(&base, &|file| file.name_sha = vec![1; 20]), digest);
    assert_eq!(changed_digest(&base, &|file| file.name = "bin\\game.exe".into()), digest);
    assert_eq!(changed_digest(&base, &|file| file.flags |= 1 | 8 | 16 | 256), digest);
}

#[test]
fn the_digest_takes_the_empty_file_sentinel_as_the_downloader_does() {
    let mut sentinel = file("empty", &[]);
    sentinel.sha = vec![0; 20];
    assert_eq!(pin::digest(&[sentinel.clone()]), pin::digest(&[file("empty", &[])]));
    // Only for an empty file with no chunks: anywhere else the zeros stay zeros.
    sentinel.size = 1;
    let mut hash_of_nothing = file("empty", &[]);
    hash_of_nothing.size = 1;
    assert_ne!(pin::digest(&[sentinel]), pin::digest(&[hash_of_nothing]));
}
