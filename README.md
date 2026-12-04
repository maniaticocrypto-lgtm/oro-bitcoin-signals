# GOLD & BTC SIGNALS - V6 STRUCTURE & RISK FILTER

## WHAT CHANGED
V6 keeps the V5 name, black/gold design, Biquote endpoints, XAUUSD/BTCUSD, seven timeframes, two take profits, local history and unified Signal Explanation. The existing indicator calculations and 90% directional confluence rule are unchanged. A high-confluence BUY/SELL bias is no longer enough for an active signal: a separate structure and risk-to-reward filter must pass. Fixed ATR-multiple trade levels are removed.

## STRUCTURE AND LEVEL SELECTION
- All support/resistance zones use only the selected timeframe's valid closed candles, up to the last 120. A confirmed swing requires two bars on both sides. Equal neighboring extremes use the rightmost qualifying bar. No open candle, other timeframe or invented level is used.
- A swing high is discarded if a later closed candle closes above it; a swing low is discarded if a later closed candle closes below it. No support/resistance role reversal is assumed. For fresh analysis, support must be below the current bid/ask midpoint and resistance above it. Historical analysis uses the last closed candle instead.
- Similar active pivots are grouped into zones with maximum width 0.25 ATR(14) (minimum tolerance 0.01 price units). Zones are sorted by proximity to the current reference, not merely by the date of the pivot. SUPPORT 1/RESISTANCE 1 are closest; SUPPORT 2/RESISTANCE 2 are the next distinct zones. They may not exist. Displayed zone ranges represent midpoint candle prices, not broker order levels.
- BUY: stop behind the lowest edge of the nearest support zone; TP1 and TP2 before the lower edges of the two nearest resistance zones. SELL: stop beyond the highest edge of the nearest resistance; TP1 and TP2 before the upper edges of the two nearest support zones.
- Stop buffer: 0.20 ATR(14), minimum 0.01. Target buffer: 0.10 ATR(14), minimum 0.01. The actual reference stop distance must also be at least 0.50 ATR. No stop is tightened or target extended just to meet a ratio; no nearer target is skipped. If sufficient distinct zones are unavailable or levels are invalid, the action is WAIT.

## EXECUTION REFERENCE AND RISK FILTER
Biquote candles are based on midpoint prices and quote responses provide bid and ask. The new reference entry is the current feed ask for BUY and bid for SELL, rather than the last closed candle price. Stops and targets are converted from midpoint structure to an estimated exit-side quote by shifting half the current spread (subtract for BUY, add for SELL). Entry and exits are rounded conservatively to the app's two-decimal display precision. A valid fresh bid and ask are required for an active setup. Market price still appears if only a valid midpoint is available. No orders are placed.

Risk = absolute difference between the reference entry and SL. Reward = absolute difference between the reference entry and each TP. Reward-to-risk = reward / risk. Ratios are based on the displayed rounded prices and exclude commissions, financing, and slippage; the feed spread is estimated at the time of analysis and may change. The filter tests exact cent distances, not the rounded ratio label:
- TP1 minimum 1:1.50 (potential gross reward at least 1.5 times the reference risk).
- TP2 minimum 1:2.50 (potential gross reward at least 2.5 times the reference risk).
- BOTH must pass. These are deliberately conservative design defaults, NOT empirically validated or optimal thresholds.
- If even a 100% confluence bias fails, show WAIT and the specific risk/structure reason. Active entry, SL, TP1, TP2 and ratio cards are cleared. If both target ratios are calculable but insufficient, they are reported in the explanation as rejected candidates, not active targets.

This filter can substantially reduce signal frequency, particularly in strong trends making new highs/lows, with sparse history, or when the closest opposing level leaves inadequate reward. WAIT is expected and is not an API error. Profitability, hit rate, loss size and positive expectancy are not guaranteed. The ratios do not determine lot size or account risk. The user must verify broker prices, trading costs, stop distance and position size. Gap/slippage can exceed the stop loss. The app is manual analysis only; no auto execution, portfolio management or guarantee of outcomes.

## INTERFACE AND DATA SAFETY
- SIGNAL EXPLANATION retains market trend, momentum, relative volatility and market structure from V5; it now includes the selected timeframe's support/resistance zones and shows the risk filter result.
- Existing stale/closed quote and candle freshness checks remain. The active setup expires at the earlier of quote expiration (5 minutes maximum) or the selected timeframe's existing candle freshness limit (2 intervals after its last close). Press UPDATE for new data. No additional background polling was added.
- EMA 200 remains unavailable when fewer than 200 closed bars are returned. The confluence score measures available technical votes, not probability of profit.
- History uses the existing storage key. New records are labeled V6; older records are labeled PRE-V6 because they were not screened by the V6 filter. Historical entries are observations, not backtest results or execution records.
- New service-worker cache and CSS/JS query strings use v6. Existing repository URL and manifest name stay unchanged.

## TEST LOCALLY BEFORE DEPLOYING (WINDOWS)
1. Extract this ZIP into a separate folder. Keep working V5 files as backup.
2. Open the extracted folder in File Explorer; type `cmd` in the address bar and press Enter.
3. Run `python -m http.server 8766 --bind 127.0.0.1`.
4. Open `http://127.0.0.1:8766/` in Chrome or Edge. Keep the terminal open.
5. Verify prices, quote state, V6 footer, both assets and all desired timeframes. Check that the SUPPORT & RESISTANCE section changes with the selected TF. An active signal must show both ratios meeting the minimums. WAIT must show no active trading levels; read the explanation to identify the reason.
6. Stop the local server with Ctrl+C when finished.

## UPDATE ON GITHUB PAGES (AFTER LOCAL VERIFICATION)
Upload all seven extracted files to the root of the existing `oro-bitcoin-signals` repository and commit them, replacing matching files. Do not upload the ZIP itself. When GitHub Pages publishes, refresh the website and reopen the installed PWA. Verify the footer says V6. If the old version persists, refresh again after the service worker updates. Keep V5 until verified. The URL and application name are unchanged; clearing site data can delete local history.

## TEST STATUS AND LIMITATIONS
24 deterministic unit cases passed, plus a separate sequential candle/quote expiration test. The V5 and V6 directional votes and indicator values matched across 12,000 reproducible synthetic candle histories. All 141 mocked Chromium UI scenarios passed for both assets and all seven timeframes, including BUY, SELL, WAIT, inadequate reward, missing spread, stale/closed market, failed requests and 320/360px mobile layouts. The browser test used inline local application content and mocked Biquote responses because navigation to a local test server was blocked in the environment. Live data, actual local server/PWA cache behavior, deployment, broker execution and historical profitability have NOT been verified. Synthetic tests only validate logic; they are not a market backtest. Biquote API reference: https://biquote.io/docs/.
