use serde::{Deserialize, Deserializer};
use std::fmt;
use zeroize::{Zeroize, Zeroizing};

/// A credential (the password, a Steam Guard code or a Steam token). Its buffer is wiped when it
/// is dropped or cleared, and `Debug` never shows it, so a stray `{:?}` or panic message can't
/// leak it.
#[derive(Clone, Default)]
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Wipes the value now rather than when it is dropped.
    pub fn clear(&mut self) {
        self.0.zeroize();
    }
}

impl From<String> for Secret {
    fn from(value: String) -> Self {
        Self(Zeroizing::new(value))
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Secret(redacted)")
    }
}

impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Self::from)
    }
}

/// `Debug` for protobuf messages that carry a credential or the auth session's request ID: it
/// names the message and none of its fields. The messages opt out of prost's derived `Debug`
/// with `#[prost(skip_debug)]`.
macro_rules! redacted_debug {
    ($($message:ident),+ $(,)?) => {$(
        impl ::std::fmt::Debug for $message {
            fn fmt(&self, formatter: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
                formatter.debug_struct(stringify!($message)).finish_non_exhaustive()
            }
        }
    )+};
}
pub(crate) use redacted_debug;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_redacted_and_wiped_on_clear() {
        let mut secret: Secret = serde_json::from_str(r#""fixture-secret""#).unwrap();
        assert_eq!(secret.expose(), "fixture-secret");
        assert!(!format!("{secret:?}").contains("fixture-secret"));
        secret.clear();
        assert!(secret.is_empty());
        assert!(Secret::default().is_empty());
    }
}
