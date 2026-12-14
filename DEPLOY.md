# Deploy to plany-live.pages.dev

One command from this folder. It deploys the pages and the AI (functions/api) together:

    npx wrangler pages deploy

The first time, Wrangler asks to create the "plany-live" project; say yes. The AI binding comes from wrangler.toml and uses Cloudflare Workers AI's free tier, so there are no keys and no card.
