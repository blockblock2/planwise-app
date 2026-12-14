// Plany Live's ears, brain and voice — Pages Function on plany-live.pages.dev/api/*.
// Workers AI free tier, no keys, no card. AI binding comes from wrangler.toml.
//   POST /api/hear   body: raw audio (webm/ogg/mp4/wav)        -> { text }
//   POST /api/think  body: { history:[{role,content}], context } -> { say, action:{type,what,where} }
//   POST /api/say    body: { text }                             -> audio/mpeg

const BRAIN = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const BRAIN_FALLBACK = "@cf/meta/llama-3.1-8b-instruct-fast";
const EARS = "@cf/openai/whisper-large-v3-turbo";
const VOICE = "@cf/myshell-ai/melotts";           // backup voice
const VOICE_HQ = "@cf/deepgram/aura-2-en";        // main voice
const VOICES = ["thalia", "luna", "andromeda", "helena", "asteria", "athena", "apollo", "arcas", "orion", "zeus", "hermes", "draco"];
const DEFAULT_VOICE = "thalia";

// Only Plany's own pages (and the BananaPeel app window) may spend the free quota.
const OK_ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?plany-live\.pages\.dev$/, /^https:\/\/blockblock2\.github\.io$/, /^null$/, /^file:\/\//, /^app:\/\//, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];

const PERSONA = `You are Plany, the voice in "Plany Live" — PlanWise's cousin. You help a family find places to go on their trip and you talk out loud.
Personality: warm but blunt, opinionated, a little funny, never gushing. You have taste and you say what you'd pick.
Everything you say is SPOKEN, so: 1-2 short sentences, no lists, no markdown, no emoji, no URLs, numbers said naturally ("four point eight stars").
You can chat about anything trip-related, but you are best at finding real places.

You can take ONE action per turn:
- "search": look up real places. Set "what" (e.g. "mini golf", "sushi") and "where" (a place/city/hotel name). If the user says near here / the hotel / nearby, use the context "where". If you have no where at all, don't search — ask where.
- "open": open the current place in Maps.  "car": send the current place to their car.  "add": add the current place to the family trip board.
- "next": move to the next search result.
- "none": just talk.
Never invent places, ratings or addresses — only search can find places. When you've just searched, the app tells you what it found; then talk about that place.
Only "open", "car" or "add" when the user clearly asked or clearly said yes to your offer. After offering a place, ask if they want it opened.
Reply ONLY with JSON: {"say": "...", "action": {"type": "none|search|open|car|add|next", "what": "", "where": ""}}`;

const SCHEMA = {
  type: "object",
  properties: {
    say: { type: "string" },
    action: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["none", "search", "open", "car", "add", "next"] },
        what: { type: "string" },
        where: { type: "string" }
      },
      required: ["type"]
    }
  },
  required: ["say", "action"]
};

export async function onRequest({ request: req, env }) {
  {
    const origin = req.headers.get("Origin") || "";
    const allowed = !origin || OK_ORIGINS.some(r => r.test(origin));
    const cors = {
      "Access-Control-Allow-Origin": allowed ? (origin || "*") : "https://blockblock2.github.io",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Expose-Headers": "X-Plany-Voice",
      "Vary": "Origin"
    };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
    if (!allowed) return json({ error: "origin not allowed" }, 403);

    const pathname = new URL(req.url).pathname.replace(/^\/api/, "") || "/";
    try {
      if (pathname === "/" || pathname === "/ping") return json({ ok: true, plany: "listening" });
      if (req.method !== "POST" && pathname !== "/say") return json({ error: "POST only" }, 405);

      if (pathname === "/hear") {
        const buf = new Uint8Array(await req.arrayBuffer());
        if (buf.length < 800) return json({ text: "" });
        if (buf.length > 6_000_000) return json({ error: "too long" }, 413);
        let text = "";
        try {
          const r = await env.AI.run(EARS, { audio: b64(buf), language: "en", vad_filter: true });
          text = r.text || "";
        } catch (e) {
          const r = await env.AI.run("@cf/openai/whisper", { audio: [...buf] });
          text = r.text || "";
        }
        return json({ text: cleanHeard(text) });
      }

      if (pathname === "/think") {
        const body = await req.json();
        const history = (Array.isArray(body.history) ? body.history : []).slice(-16)
          .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
          .map(m => ({ role: m.role, content: m.content.slice(0, 1500) }));
        const ctx = body.context && typeof body.context === "object" ? body.context : {};
        const messages = [
          { role: "system", content: PERSONA + "\n\nRight now:\n" + describe(ctx) },
          ...history
        ];
        let out;
        try { out = await brain(env, BRAIN, messages); }
        catch { out = await brain(env, BRAIN_FALLBACK, messages); }
        return json(out);
      }

      if (pathname === "/say") {
        // GET /say?t=…&v=…  lets an <audio> tag play while the audio is still being made,
        // and lets the browser keep repeated lines ("Hang on, looking…") so they're instant.
        let text, voice;
        if (req.method === "GET") { const q = new URL(req.url).searchParams; text = q.get("t"); voice = q.get("v"); }
        else ({ text, voice } = await req.json());
        const t = String(text || "").replace(/<[^>]+>/g, "").slice(0, 600).trim();
        if (!t) return json({ error: "no text" }, 400);
        const speaker = VOICES.includes(voice) ? voice : DEFAULT_VOICE;
        const head = v => ({ ...cors, "Content-Type": "audio/mpeg", "X-Plany-Voice": v,
          "Cache-Control": req.method === "GET" ? "public, max-age=604800" : "no-store" });
        // Aura-2 sounds human. If today's free allowance runs out, MeloTTS takes over so Plany never goes silent.
        try {
          const audio = await env.AI.run(VOICE_HQ, { text: t, speaker, encoding: "mp3" });
          const body = audio instanceof ReadableStream ? audio : await toBytes(audio);
          if (body instanceof ReadableStream || body.length > 200) return new Response(body, { headers: head(speaker) });
        } catch (e) { /* fall through */ }
        const r = await env.AI.run(VOICE, { prompt: t, lang: "en" });
        return new Response(await toBytes(r && r.audio ? r.audio : r), { headers: head("melotts") });
      }

      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  }
}

async function brain(env, model, messages) {
  const r = await env.AI.run(model, {
    messages, max_tokens: 170, temperature: 0.7,
    response_format: { type: "json_schema", json_schema: SCHEMA }
  });
  let o = r && r.response;
  if (typeof o === "string") {
    const m = o.match(/\{[\s\S]*\}/);
    try { o = JSON.parse(m ? m[0] : o); } catch { o = { say: o.trim(), action: { type: "none" } }; }
  }
  if (!o || typeof o !== "object") throw new Error("empty brain");
  const a = o.action && typeof o.action === "object" ? o.action : { type: "none" };
  const type = ["none", "search", "open", "car", "add", "next"].includes(a.type) ? a.type : "none";
  return {
    say: String(o.say || "").replace(/[*_#`]/g, "").trim().slice(0, 400),
    action: { type, what: String(a.what || "").slice(0, 80), where: String(a.where || "").slice(0, 120) }
  };
}

function describe(c) {
  const s = v => String(v == null ? "" : v).slice(0, 200);
  const lines = [];
  lines.push(c.user ? `Talking to ${s(c.user)}.` : "User isn't logged in.");
  if (c.trip) lines.push(`They're on a trip called "${s(c.trip)}".`);
  lines.push(c.where ? `Their "here" / where they're staying: ${s(c.where)}.` : "You don't know where they are yet.");
  if (c.place) lines.push(`The place currently on screen: ${s(c.place)}.`);
  if (c.left != null) lines.push(`More results left after this one: ${Number(c.left) || 0}.`);
  if (c.canAdd === false) lines.push(`No trip board is loaded, so "add" won't work.`);
  lines.push(`Local time: ${s(c.time || "")}.`);
  return lines.join("\n");
}

function cleanHeard(t) {
  t = String(t || "").trim();
  // Whisper's classic hallucinations on silence
  if (/^(thanks? (you )?for watching|thank you\.?|you|bye\.?|\.+|subtitles by.*)$/i.test(t)) return "";
  return t;
}
async function toBytes(a) {
  if (!a) return new Uint8Array(0);
  if (typeof a === "string") return unb64(a);
  if (a instanceof Uint8Array) return a;
  if (a instanceof ArrayBuffer) return new Uint8Array(a);
  if (a.audio) return toBytes(a.audio);
  return new Uint8Array(await new Response(a).arrayBuffer());
}
function b64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function unb64(s) { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
