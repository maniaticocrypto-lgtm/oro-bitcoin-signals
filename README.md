# ORO & BITCOIN SIGNALS - V3 DATA FEED FIX

## TEST LOCALLY BEFORE DEPLOYING (WINDOWS)
1. Extract the ZIP into its own folder.
2. Open that folder in File Explorer, click the address bar, type `cmd` and press Enter.
3. Run `python -m http.server 8766 --bind 127.0.0.1`.
4. Open `http://127.0.0.1:8766/` in Chrome or Edge. Keep the command window open during the test.
5. Select GOLD and BITCOIN, then M5 and H1. Check that MARKET PRICE and the quote timestamp populate, and that RSI, MACD and other available indicators populate. A WAIT result can be valid. A closed market shows the last mid quote and blocks active trade levels.
6. If a feed fails, the status and explanation identify whether the quote or candles failed. Do not deploy until the actual feed is verified on your connection. Stop the local server with Ctrl+C.

## UPDATE ON GITHUB PAGES (ONLY AFTER LOCAL VERIFICATION)
1. Open your `oro-bitcoin-signals` repository on GitHub.
2. Upload the seven extracted files directly to the repository root (not the ZIP or its containing folder) and commit them, replacing files with the same names.
3. Once GitHub Pages has published the commit, open the website in Chrome, refresh, then close and reopen the installed PWA. Check the footer shows V3. If it is still V2, refresh the website again after the service worker updates.

## CHANGES FROM V2
- Corrects biquote's response parsing: `bars`, `openTime`, `isOpen`, `mid`, `bid`, `ask`, `timestamp`, `marketState`, `stale`, `quoteAgeSeconds`.
- Uses the positive mid quote or bid/ask midpoint, never the zero CFD `last` value. Fetches quote and candles independently. Allows the provider's last known quote to be displayed with its actual state/time, but never treats stale or closed-market data as a new trade setup.
- Sorts candles oldest first, rejects duplicates, invalid/future bars and the unfinished candle. Requires 60 valid closed candles. Uses a true EMA 200 only when at least 200 are available; otherwise displays N/A. Some biquote rolling windows contain fewer than 200 bars.
- Calculates chronological EMA and MACD series, Wilder RSI and ATR. Keeps the 90% confluence threshold and the original ATR level multipliers. Neutral votes are included in the denominator; only available indicators vote (5 or 6 factors). A 90% threshold with 5 or 6 factors requires all available factors to agree. The score is not a win probability.
- WAIT shows no actionable entry, stop or targets. Signals are blocked when quote freshness cannot be verified or the last closed bar is more than two selected intervals old. The reference entry is the last closed candle price, not the execution quote. Quote freshness expires after five minutes; a new update is required.
- The UPDATE button, initial page open and asset/timeframe selection fetch data. No periodic background network refresh, no automated execution and no broker login.
- Includes timeout/error messages, cancellation of obsolete requests on selection changes, resilient local history and a V3 network-first PWA shell cache. CSS and original layout are preserved; a small quote state/time line and confluence coverage label are added.

## TEST STATUS
JavaScript syntax checks passed. Automated Node.js tests using a mocked DOM and synthetic responses matching the documented API passed for both symbols, all seven timeframes, BUY/SELL/WAIT calculations, price/candle errors, stale/closed data, missing EMA 200, quote expiry, malformed local history, and rapid asset switching. Live API requests could not be verified from the development environment; a real browser/PWA integration check on your own connection is still required. No synthetic prices are included in the deployed app.

## DATA / RISK
Source documentation: https://biquote.io/docs/ . Provider data is indicative, may be delayed, unavailable or different from Exness, and may have limited historical coverage. Confirm all prices and levels in your broker terminal and test on demo. Analysis only; no guaranteed results.
