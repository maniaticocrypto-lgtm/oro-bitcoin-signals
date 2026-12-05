# GOLD & BTC SIGNALS - V13 FULL WEBSITE

Upgrade the existing V12 PWA, preserving the original black-and-gold design, current signal and signal explanation. Deploy the V13 Cloudflare upgrade first, run its migration, and verify health and push from the existing device. Then upload **all nine files** in this ZIP to the same GitHub repository root. Never upload cloud files, keys or database configuration. Close/reopen the installed PWA after Pages publishes; check the footer says V13. Do not reinstall, clear storage, or re-pair the device.

## Changes

- TP1 minimum reward/risk 1:1.25; TP2 1:1.75, checked before display rounding in all three gates (structure, extra costs, live entry validity). Same 90% minimum confluence, selected-asset automatic scanner, M5/M15/M30/H1 entries, H4/D1 internal context, two structure-based targets and SL. Same original entry expiry and drift guard. No M1 signals. No extra costs by default. Biquote is not Exness; verify executable prices. No automatic trade execution.
- No tracking deadline in the V13 cloud backend. Original entry validity is separate. The history reports in progress, TP1 hit while tracking, TP2 hit, SL hit, TP1 then SL, tracking with data gap, or unverified. It cannot assume a win from a price seen after a missing interval. A legacy timeout record can reopen; historical data may be insufficient to verify its final outcome.
- Recent Signal History removes the long source description and version suffix beside dates. A short cloud-history-unavailable warning appears only if needed. Device-only results are labeled NOT TRACKED, not counted as cloud wins/losses. CLEAR LOCAL affects only local history. Recent history displays up to twelve records.
- Performance Intelligence removes baseline text and the ten-completed-signal restriction. Rankings from first completed result include N, and ties are labeled TIE; no results yet shows only with no eligible result. Rates are based on verified completed sampled outcomes; active and unverified outcomes are not counted as wins or losses. Small samples and mixed rule cohorts are provisional, not a backtest, win probability or actual broker profits. Existing cloud results and local history are retained. Expanded stats refresh with the dashboard approximately each minute while visible.
- Cloud Health, last-selected asset, notification navigation, paired device, three high-impact news events and advisory warnings retained. Existing service worker cache version upgraded to V13, storage keys unchanged.

## Local QA and limitations

Isolated Chromium with mock market/cloud responses passed 390px and 320px layout, clean history and single completed-signal statistics, threshold validation and no horizontal overflow. JavaScript syntax and backend regression tests passed. Actual production GitHub/PWA installation, Biquote quote history, Cloudflare quota use and Android push delivery after deployment still require verification. Simulated preview data is not a current signal.
