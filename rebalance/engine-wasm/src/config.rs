use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
pub struct MarketsConfig {
    pub schema_version: u32,
    pub crypto_markets: Vec<CryptoMarketConfig>,
    pub daily_markets: Vec<DailyMarketConfig>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct RegimeConfig {
    pub symbol: String,
    pub ma_type: String,
    pub period: usize,
}

#[derive(Clone, Debug, Deserialize)]
pub struct AssetConfig {
    pub id: String,
    pub data_symbol: String,
    pub role_key: String,
    pub buy_fee: Option<f64>,
    pub sell_fee: Option<f64>,
    pub drag_yr: Option<f64>,
    #[serde(default)]
    pub fixed_yield_yr: Option<f64>,
    #[serde(default)]
    pub defensive: bool,
    pub note_key: Option<String>,
    /// Currency the fetched series is denominated in. When it equals the
    /// market currency the engine skips FX conversion for this series
    /// (official THB NAV of Talis funds); absent = quoted in the FX base.
    #[serde(default)]
    pub price_currency: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CashOptionConfig {
    pub id: String,
    pub data_symbol: Option<String>,
    /// Same semantics as `AssetConfig::price_currency`.
    #[serde(default)]
    pub price_currency: Option<String>,
    pub drag_yr: Option<f64>,
    pub fixed_yield_yr: Option<f64>,
    pub label_key: String,
    pub note_key: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct DailyMarketConfig {
    pub id: String,
    #[serde(rename = "type")]
    pub market_type: String,
    pub region: String,
    pub region_key: String,
    pub name_key: String,
    pub desc_key: String,
    pub currency: String,
    pub fx_symbol: Option<String>,
    pub price_field: String,
    pub default_capital: f64,
    pub default_top_k: usize,
    pub default_rebal_days: usize,
    pub default_trigger_mode: String,
    pub default_signal_buffer_pct: f64,
    pub allow_fee_override: bool,
    pub regime: RegimeConfig,
    pub lookbacks_days: Vec<usize>,
    pub core_alignment_symbols: Vec<String>,
    pub hurdle_symbol: Option<String>,
    pub cash_options: Vec<CashOptionConfig>,
    pub assets: Vec<AssetConfig>,
    pub benchmark_primary_id: String,
    #[serde(default)]
    pub presets: Vec<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CryptoMarketConfig {
    pub id: String,
    #[serde(rename = "type")]
    pub market_type: String,
    pub region: String,
    pub region_key: String,
    pub name_key: String,
    pub desc_key: String,
    pub interval: String,
    pub provider: String,
    pub currency: String,
    pub fx_symbol: Option<String>,
    pub default_capital: f64,
    pub default_top_k: usize,
    pub default_rebal_days: usize,
    pub default_trigger_mode: String,
    pub default_signal_buffer_pct: f64,
    pub allow_fee_override: bool,
    pub regime: RegimeConfig,
    pub lookbacks_days: Vec<usize>,
    pub cash_options: Vec<CashOptionConfig>,
    pub assets: Vec<AssetConfig>,
    pub benchmark_primary_id: String,
    #[serde(default)]
    pub presets: Vec<serde_json::Value>,
}

impl DailyMarketConfig {
    pub fn asset(&self, code: &str) -> Option<&AssetConfig> {
        self.assets.iter().find(|asset| asset.id == code)
    }

    pub fn cash_option(&self, code: &str) -> Option<&CashOptionConfig> {
        self.cash_options.iter().find(|cash| cash.id == code)
    }

    pub fn canonical_code(&self, raw: &str) -> Option<String> {
        let text = raw.trim();
        self.assets
            .iter()
            .find(|asset| asset.id.eq_ignore_ascii_case(text))
            .map(|asset| asset.id.clone())
            .or_else(|| {
                self.cash_options
                    .iter()
                    .find(|cash| cash.id.eq_ignore_ascii_case(text))
                    .map(|cash| cash.id.clone())
            })
    }
}

impl CryptoMarketConfig {
    pub fn asset(&self, code: &str) -> Option<&AssetConfig> {
        self.assets.iter().find(|asset| asset.id == code)
    }

    pub fn canonical_code(&self, raw: &str) -> Option<String> {
        let text = raw.trim();
        self.assets
            .iter()
            .find(|asset| asset.id.eq_ignore_ascii_case(text))
            .map(|asset| asset.id.clone())
            .or_else(|| {
                self.cash_options
                    .iter()
                    .find(|cash| cash.id.eq_ignore_ascii_case(text))
                    .map(|cash| cash.id.clone())
            })
    }
}
