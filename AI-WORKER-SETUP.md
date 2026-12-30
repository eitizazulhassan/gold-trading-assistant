# Gold Trading Assistant — secure live execution Worker

This Worker keeps Binance API credentials out of the public GitHub Pages app. The app's 🧠 AI tab uses it only after a manual live-order confirmation.

## Scope and safeguards

- Supports **XAUUSDT USD-M Futures only**. PAXG spot live execution is deliberately disabled.
- Accepts only BUY/SELL market entries with stop-loss and take-profit protection.
- Uses reduce-only STOP_MARKET and TAKE_PROFIT_MARKET exits.
- Default limits: maximum $10 estimated risk, $500 notional, 5x leverage and 0.25% signal-to-mark price drift.
- If either protective order fails, it attempts to close the entry and returns an error. Check Binance positions and open orders after any error.
- The browser never receives the Binance API key or secret.
- This is not a guarantee against exchange outages, partial fills, slippage, liquidation or API failure.

## Deploy with Cloudflare Workers

1. Create a Worker in Cloudflare and deploy `gold-ai-worker.js` (or use Wrangler).
2. Add these **Worker secrets** (not GitHub files and not app fields):
   - `BOT_ACCESS_TOKEN`: a long random private token used by the app to authenticate.
   - `BINANCE_API_KEY`: a dedicated Binance API key with USD-M Futures trading permission only.
   - `BINANCE_API_SECRET`: matching secret.
3. Add Worker variables:
   - `ALLOWED_ORIGIN`: your exact GitHub Pages origin, e.g. `https://eitizazulhassan.github.io`. If your Pages URL differs, use that exact origin.
   - `MAX_RISK_USD`: `10` (raise only after reviewing risk).
   - `MAX_NOTIONAL_USD`: `500`.
   - `MAX_ENTRY_DRIFT_PCT`: `0.25`.
   - `BINANCE_BASE_URL`: omit for real Binance, or set to `https://testnet.binancefuture.com` for Futures Testnet.
4. Deploy, then enter the Worker URL and BOT_ACCESS_TOKEN in the app's 🧠 AI tab and press **Test secure connection**.

Example Wrangler commands:

```bash
npx wrangler deploy gold-ai-worker.js --name gold-ai-execution
npx wrangler secret put BOT_ACCESS_TOKEN
npx wrangler secret put BINANCE_API_KEY
npx wrangler secret put BINANCE_API_SECRET
```

Set the non-secret variables in the Cloudflare Worker dashboard or Wrangler configuration. Test with Binance Futures Testnet first. Do not enable withdrawals on the API key; use the smallest possible permissions and capital.

## Important operational note

The Worker uses Binance USD-M Futures one-way position mode. Do not use it if the account is configured for Hedge Mode. Verify leverage, position mode, symbol filters, minimum quantity, actual fills and both protective orders in Binance before relying on it. The browser UI also requires a valid AI-approved signal and a second confirmation before submitting a live order.
