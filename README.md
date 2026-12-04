# ORO & BITCOIN SIGNALS - V4 UNIFIED SIGNAL EXPLANATION

## WHAT CHANGED
The separate Indicator Dashboard is removed. The existing Signal Explanation now combines a concise BUY/SELL/WAIT reason with market trend, momentum, relative volatility, market structure and risk-to-reward ratios. The existing dark/gold design, price feed, asset/timeframe choices, signal history and PWA are retained. Existing history remains in the same local storage key.

The V3 quote parser, closed-candle parser, indicator calculations, six possible votes, 90% confluence rule and ATR-based entry/SL/TP calculations are unchanged. The V4 descriptive context does not change the votes or create additional trade signals. The displayed confluence score is not a win probability.

## HOW TO READ THE NEW CONTEXT
- MARKET TREND: EMA 20 versus EMA 50. Sideways/neutral when their separation is no more than 0.25 ATR; the details explain the EMA relationships, including the last closed price versus EMA 20 and EMA 200 when available.
- MOMENTUM: strong directional momentum when the existing RSI and MACD votes agree; moderate when one is directional and the other neutral without extreme RSI; otherwise weak/mixed. RSI above 70 or below 30 is shown explicitly. These are descriptive rules, not calibrated probabilities.
- VOLATILITY: current ATR 14 divided by the last close, relative to the median of the previous 20 such readings. LOW below 0.80x; HIGH above 1.25x; otherwise NORMAL. Unclassified if a usable baseline is unavailable. This is relative to the selected asset/timeframe, not an absolute risk measure.
- MARKET STRUCTURE: compares the last two confirmed swing highs and lows within the last 60 closed candles. Each swing requires two bars on either side; ties use the rightmost qualifying extreme. Higher highs and higher lows = bullish; lower highs and lower lows = bearish; other combinations = ranging/mixed. If there are too few confirmed swings the structure is unconfirmed, not guessed.
- RISK-TO-REWARD: each target distance divided by the stop distance, based on the displayed reference entry and levels, before spread, fees and slippage. Ratios are hidden when there is no active setup, when data is stale/closed/unavailable, or when displayed level precision does not permit a meaningful ratio.
- RECENT DATA indicates the quote and closed candles passed V3 freshness checks at analysis. HISTORICAL means context is not an active trade setup; UNAVAILABLE means valid analysis could not be completed. The vote coverage and last closed candle timestamp remain visible. EMA 200 is not counted when fewer than 200 closed bars are available.

## TEST LOCALLY BEFORE DEPLOYING (WINDOWS)
1. Extract this ZIP into a separate folder, keeping your working V3 files as a backup.
2. Open that folder in File Explorer, click the address bar, type `cmd` and press Enter.
3. Run `python -m http.server 8766 --bind 127.0.0.1`.
4. Open `http://127.0.0.1:8766/` in Chrome or Edge. Keep the command window open.
5. Verify MARKET PRICE and quote state/timestamp for GOLD and BITCOIN, then switch timeframes. Confirm the new SIGNAL EXPLANATION fields populate and the old INDICATOR DASHBOARD is gone. A WAIT result is valid; it must not show active trade levels or R:R values. A closed market may show its last indicative quote and historical context.
6. Check the footer says V4. Stop the local server with Ctrl+C when finished.

## UPDATE ON GITHUB PAGES (AFTER LOCAL VERIFICATION)
1. Open the `oro-bitcoin-signals` repository on GitHub.
2. Upload the seven extracted files directly to the repository root (not the ZIP or its containing folder) and commit them, replacing matching filenames.
3. Once GitHub Pages publishes the commit, open the website in Chrome, refresh, then close and reopen the installed PWA. Check the footer shows V4. The service worker uses a new V4 cache and versioned CSS/JS URLs. If the old version remains, refresh the website again after the service worker updates.

## TEST STATUS
JavaScript syntax checks passed. V3 quote parsing and analysis source was compared directly with V4 and is unchanged. Browser DOM tests in Chromium with inline app files and mocked quote/candle responses passed 42 combinations: both assets, all seven timeframes, BUY/SELL/WAIT. Additional checks passed for risk-to-reward arithmetic, bullish/bearish structure, normal/high volatility, stale and closed quotes, failed quote/candle requests, insufficient history, missing EMA 200, quote expiry, local history behavior and responsive widths of 320, 360, 390 and 768 px. A mobile rendering was visually inspected. Browser navigation to the local server was blocked by the test environment, so end-to-end live feed, installed service-worker behavior and deployment remain to be verified on your own connection. Mock market data is not included in the application.

## DATA / RISK
The Biquote feed and endpoints remain the same as V3. Provider data is indicative, may be delayed or different from your broker, and may have limited historical coverage. Confirm prices and levels in your own broker terminal. The app is analysis-only, not an automated trading system. It does not guarantee returns. Manual UPDATE, initial page load and asset/timeframe selection request data; no background polling was added.
