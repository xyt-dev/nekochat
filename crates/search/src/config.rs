//! Configuration shared by the standalone engine and its local process owner.
use serde::Deserialize;
use std::{net::SocketAddr, path::{Path, PathBuf}};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(default = "default_listen")]
    pub listen: SocketAddr,
    #[serde(default = "default_data")]
    pub data_dir: PathBuf,
    pub access_token_env: String,
    pub admin_token_env: String,
}

fn default_listen() -> SocketAddr { SocketAddr::from(([127, 0, 0, 1], 10011)) }
fn default_data() -> PathBuf { PathBuf::from("./search-data") }

fn secret(name: &str) -> Result<String, &'static str> {
    if name.is_empty() || name.len() > 128 || !name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_') {
        return Err("invalid inbound token environment variable name");
    }
    std::env::var(name).ok().filter(|token| !token.trim().is_empty())
        .ok_or("required inbound token environment variable is missing or empty")
}

impl Config {
    pub fn load(path: &Path) -> Result<Self, &'static str> {
        let metadata = std::fs::metadata(path).map_err(|_| "cannot read search configuration")?;
        if !metadata.is_file() || metadata.len() > 65536 { return Err("invalid search configuration file"); }
        let text = std::fs::read_to_string(path).map_err(|_| "cannot read search configuration")?;
        toml::from_str(&text).map_err(|_| "invalid search TOML configuration")
    }

    pub fn tokens(&self) -> Result<(String, String), &'static str> {
        Ok((secret(&self.access_token_env)?, secret(&self.admin_token_env)?))
    }
}

fn is_openai_origin(url: &reqwest::Url) -> bool {
    url.scheme() == "https" && url.port().is_none()
        && matches!(url.host_str(), Some("auth.openai.com" | "api.openai.com"))
}

/// Explicit proxies disable reqwest's environment proxy lookup. Keep the ordinary
/// provider pool intact, and only build a second pool when the operator opts in.
pub fn openai_client(
    default: &reqwest::Client,
    builder: impl FnOnce() -> reqwest::ClientBuilder,
) -> Result<reqwest::Client, &'static str> {
    const INVALID: &str = "invalid NEKOCHAT_OPENAI_PROXY";
    let value = match std::env::var("NEKOCHAT_OPENAI_PROXY") {
        Err(std::env::VarError::NotPresent) => return Ok(default.clone()),
        Err(_) => return Err(INVALID),
        Ok(value) if value.trim().is_empty() => return Ok(default.clone()),
        Ok(value) => value,
    };
    let address = reqwest::Url::parse(value.trim()).map_err(|_| INVALID)?;
    if !matches!(address.scheme(), "http" | "https") || address.host().is_none()
        || !address.username().is_empty() || address.password().is_some()
        || address.path() != "/" || address.query().is_some() || address.fragment().is_some()
    {
        return Err(INVALID);
    }
    let proxy = reqwest::Proxy::custom(move |url| is_openai_origin(url).then(|| address.clone()));
    builder()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "cannot initialize OpenAI HTTP client")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openai_proxy_only_tunnels_official_https_origins() {
        for (url, tunnel) in [
            ("https://auth.openai.com/.well-known/openid-configuration", true),
            ("https://api.openai.com/v1/models", true),
            ("https://api.openai.com.example/v1", false),
            ("https://api.openai.com:8443/v1", false),
            ("http://auth.openai.com/", false),
        ] {
            let destination = reqwest::Url::parse(url).unwrap();
            assert_eq!(is_openai_origin(&destination), tunnel, "{url}");
        }
    }
}
