use std::time::Duration;
use zeroize::Zeroizing;

pub fn client() -> Result<reqwest::Client, reqwest::Error> {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()))
        .collect::<Result<Vec<_>, _>>()?;
    reqwest::Client::builder()
        .tls_certs_only(roots)
        .user_agent(concat!(
            "BSManager/bs-downloader-",
            env!("CARGO_PKG_VERSION")
        ))
        .https_only(true)
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .pool_idle_timeout(Duration::from_secs(60))
        .build()
}

pub enum BodyError {
    Network,
    TooLarge,
}

/// Authentication responses carry Steam tokens, so the body is wiped on drop. It grows by copying
/// into a new buffer and wiping the old one, never by reallocating, which would leave unwiped
/// copies behind. reqwest's own chunk buffers are out of reach.
pub async fn read_bounded(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Zeroizing<Vec<u8>>, BodyError> {
    let advertised = response.content_length().unwrap_or(0);
    if advertised > limit as u64 {
        return Err(BodyError::TooLarge);
    }
    let mut body = Zeroizing::new(Vec::with_capacity(advertised as usize));
    while let Some(chunk) = response.chunk().await.map_err(|_| BodyError::Network)? {
        let needed = body.len().saturating_add(chunk.len());
        if needed > limit {
            return Err(BodyError::TooLarge);
        }
        if needed > body.capacity() {
            let mut grown = Zeroizing::new(Vec::with_capacity(
                needed.max(body.capacity().saturating_mul(2)).min(limit),
            ));
            grown.extend_from_slice(&body);
            body = grown;
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}
