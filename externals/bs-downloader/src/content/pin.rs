//! Manifests are pinned by content: pinned or nothing.
//!
//! bs-downloader can't verify the RSA signature of a CDN manifest (Valve's key and the signed bytes
//! aren't known here), and its CRC is unkeyed. Every chunk and file SHA-1 comes from the manifest,
//! so without a pin, any server in Steam's CDN list that answers first (partner caches included)
//! could choose what gets installed. Each downloadable (depot, manifest) therefore has a digest taken
//! from the manifest Steam's own client fetched and installed. A manifest that doesn't match it is
//! refused, and so is one with no pin, before anything is requested or written.
//!
//! The digest covers the parsed inventory, not the manifest's bytes: Steam's client keeps its copy
//! with decrypted names and no signature, so those bytes never equal the CDN's.
//!
//! Canonical serialization, version 2. Integers are little-endian; `bytes(x)` is x's length as a
//! u32, then x.
//!
//! ```text
//! digest = SHA-256("bs-downloader manifest digest v2\n" || u64 entry count || records)
//! record = bytes(path) || u8 kind || fields of that kind
//!   kind 0, file:      u64 size || u8 executable (flag 32) || bytes(full-file SHA-1)
//!                      || u32 chunk count || chunks
//!   kind 1, directory: nothing more (flag 64)
//!   kind 2, symlink:   bytes(link target) (flag 512 or a link target; symlinks are refused anyway)
//! chunk  = bytes(SHA-1) || u32 Adler-32 || u64 offset || u32 original size || u32 compressed size
//! ```
//!
//! - Every manifest entry has one record. Records are sorted by path bytes, then by the whole record,
//!   so even duplicate paths have a single order. A file's chunks are sorted by offset, then SHA-1.
//! - The path is the decrypted UTF-8 name with every `\` replaced by `/` (Windows depots use `\`).
//!   Nothing else is normalized, so any other change to a name changes the digest.
//! - An empty file with no chunks and Steam's all-zero SHA-1 sentinel is recorded with SHA-1(""),
//!   the value the downloader verifies.
//! - parse_manifest already makes both substitutions; digest() and record() make them again so the
//!   digest's definition doesn't depend on the parser.
//! - Chunk lists are included, so a server can't swap them either: a wrong list is a failed server
//!   when the manifest arrives, not a failed file later, and the compressed sizes that bound each
//!   chunk download come from the pinned manifest.
//! - Left out: name hashes and the other flags, which the downloader doesn't act on (read-only,
//!   hidden, user config, install script).

use super::{
    ContentError,
    format::{Chunk, ManifestFile},
    hex, invalid,
};

/// (depot, manifest, digest). Each digest is computed from the manifest Steam's own client downloaded
/// and installed; `tests::pinning` recomputes it from that copy, committed under `tests/steam-client`.
/// A version that isn't listed can't be downloaded or verified until its pin is added this way.
const PINS: &[(u32, u64, &str)] = &[
    // Beat Saber 1.44.1, Windows depot: steamapps/depotcache/620981_7621452421350879947.manifest from
    // a Steam Frame.
    (
        620_981,
        7_621_452_421_350_879_947,
        "a4baaaa51baf1ecec8f83afca3413485be9e1779aead4669de6b8fc581f2e2c7",
    ),
];

const DOMAIN: &[u8] = b"bs-downloader manifest digest v2\n";

pub(super) fn built_in(depot_id: u32, manifest_id: u64) -> Option<&'static str> {
    PINS.iter()
        .find(|(depot, manifest, _)| *depot == depot_id && *manifest == manifest_id)
        .map(|(_, _, digest)| *digest)
}

/// Whether a manifest can be downloaded at all, so the host is refused before it signs in.
pub(crate) fn is_pinned(depot_id: u32, manifest_id: u64) -> bool {
    built_in(depot_id, manifest_id).is_some()
}

/// Refuses a manifest whose inventory doesn't match its pin.
pub(super) fn check(files: &[ManifestFile], expected: &str) -> Result<(), ContentError> {
    if hex(&digest(files)) != expected {
        return Err(invalid("steam.content.manifestPinMismatch"));
    }
    Ok(())
}

/// The canonical digest of a parsed, name-decrypted inventory (see the module documentation).
pub(super) fn digest(files: &[ManifestFile]) -> [u8; 32] {
    let mut records: Vec<(String, Vec<u8>)> = files
        .iter()
        .map(|file| {
            let path = file.name.replace('\\', "/");
            let record = record(&path, file);
            (path, record)
        })
        .collect();
    records.sort_unstable();
    let mut serialized = DOMAIN.to_vec();
    serialized.extend_from_slice(&(records.len() as u64).to_le_bytes());
    for (_, record) in &records {
        serialized.extend_from_slice(record);
    }
    sha256(&serialized)
}

/// One entry's record; `path` is its name with `\` already replaced.
fn record(path: &str, file: &ManifestFile) -> Vec<u8> {
    let mut record = Vec::with_capacity(path.len() + 64 + file.chunks.len() * 48);
    put_bytes(&mut record, path.as_bytes());
    if file.flags & 512 != 0 || !file.link_target.is_empty() {
        record.push(2);
        put_bytes(&mut record, file.link_target.as_bytes());
    } else if file.is_directory() {
        record.push(1);
    } else {
        record.push(0);
        record.extend_from_slice(&file.size.to_le_bytes());
        record.push(u8::from(super::is_executable(file)));
        if file.size == 0 && file.chunks.is_empty() && file.sha == [0; 20] {
            use sha1::{Digest as _, Sha1};
            put_bytes(&mut record, &Sha1::digest([])[..]);
        } else {
            put_bytes(&mut record, &file.sha);
        }
        let mut chunks: Vec<&Chunk> = file.chunks.iter().collect();
        chunks.sort_by(|a, b| a.offset.cmp(&b.offset).then_with(|| a.sha.cmp(&b.sha)));
        record.extend_from_slice(&(chunks.len() as u32).to_le_bytes());
        for chunk in chunks {
            put_bytes(&mut record, &chunk.sha);
            record.extend_from_slice(&chunk.adler.to_le_bytes());
            record.extend_from_slice(&chunk.offset.to_le_bytes());
            record.extend_from_slice(&chunk.original_size.to_le_bytes());
            record.extend_from_slice(&chunk.compressed_size.to_le_bytes());
        }
    }
    record
}

fn put_bytes(output: &mut Vec<u8>, bytes: &[u8]) {
    // Fields come from a manifest of at most MAX_MANIFEST_BYTES, far below u32::MAX.
    output.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    output.extend_from_slice(bytes);
}

pub(super) fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::{Digest as _, Sha256};
    let mut output = [0; 32];
    output.copy_from_slice(&Sha256::digest(bytes));
    output
}
