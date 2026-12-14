# plany-ai

Plany Live's ears, brain and voice, running on Cloudflare Workers AI (free tier, no API keys, no card).

- `POST /hear`: audio in, text out (Whisper)
- `POST /think`: conversation in, `{ say, action }` out (Llama 3.3 70B, with 3.1 8B as backup)
- `POST /say`: text in, mp3 out (MeloTTS)

Deploy: `cd worker && npx wrangler deploy`. It lands at https://plany-ai.acute-percent5v.workers.dev.
