# Khana Makhana Partners

Sign-up site for makhana suppliers and regular buyers, in India or abroad.

One of three linked sites: `Khana-Makhana-main` (shop), `khana-makhana-admin` (admin) and `khana-makhana-extra` (partners). Each is a Cloudflare Worker, and all three use the same D1 database, `khana-makhana` (already created), so a change in admin shows in the shop.

## One-time setup in Cloudflare
1. Workers & Pages → Create → Import a repository → pick this repo.
2. Project name: `khana-makhana-extra` (keep this exact name, the sites link to each other by it).
3. Build command: leave empty. Deploy command: `npx wrangler deploy`.

The site opens at https://khana-makhana-extra.vg-strikes.workers.dev. Every push to `main` redeploys it.

## Admin password
Stored scrambled in the database, never in this repo. To change it, add a **Secret** named `ADMIN_PASSWORD` with the same value to all three Workers (Settings → Variables and Secrets).

## Changing the code
`public/` and `src/` are generated. The originals are in `Khana-Makhana-main/kit`. With the three repos side by side, edit there, run `python3 khana-makhana-main/kit/tools/build.py`, then commit and push all three.

Shoppers’ names, phones and addresses are never stored: they go only into the WhatsApp message the buyer sends.
