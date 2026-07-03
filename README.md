# The Bathroom Touch - Sample Quoting Agent

An LLM-backed, embeddable chat widget that gives visitors a **free, instant
bathroom estimate** (full refit / ensuite / wetroom / repair, domestic +
commercial) and captures the lead (name, postcode, phone, email). Built as a
**sample** for The Bathroom Touch, Northampton - not a live client deployment.

This is a fork of the Verdi Cooling (air-con) quoting agent, itself forked from
the NM Bau renovation quoting agent: **same architecture, widget UX and chat
flow**; the content, branding and pricing here are bathroom-fitting specific.
The lead-to-email (Resend) feature from the earlier forks was removed entirely
since this is a sample, not a production deployment.

A persistent banner (in `public/index.html`) and a header CTA (in
`public/widget.js`) make it obvious this is a sample built for a specific
prospect, with a real booking link back to the person who built it - separate
from the in-character "book your free survey" line the fictional company's
chat assistant gives its fictional customers.

## How it works

- The **AI model only drives the English conversation** - it never does arithmetic.
- The **price is computed deterministically** in `api/faq-agent.js` (`buildQuote`)
  from a job-type + sizing + finish-tier model, so the total can never be
  miscalculated by the model.
- Every line is shown as a **range**, the headline total is the sum of those
  ranges, and the quote always says it's **confirmed on a free survey**.
- Each turn the model emits a hidden `<!--DATA:{...}-->` state block; the backend
  parses it, advances the flow, shows quick-reply chips, a progress bar and a live
  estimate banner, then logs the lead server-side.

### The bathroom quote flow

1. **Job type** - full refit / ensuite / cloakroom / wetroom conversion / repair
2. **Refit family** (fullrefit/ensuite/wetroom) - property (domestic/commercial)
   -> room size -> suite (bath+shower or shower-only, full refit only) -> finish
   tier (budget/mid/premium) -> timing -> contact -> optional *refine* (floor
   access, fixture position, electrics) for a tighter range
3. **Repair** - property -> reported issue -> timing -> contact

## Pricing

All figures live in the `MODEL` block at the top of `api/faq-agent.js` with a
full **PRICING ASSUMPTIONS** comment - edit the numbers there only. Built from
triangulated 2026 UK guides (Checkatrade, MyBuilder, BestBuilders, Bathroom
Mountain, renovationcosts.co.uk, FMB):

- Full bathroom (mid-range): £4,500-£9,000, budget refresh £2,500-£4,000
- Ensuite (shower/WC/basin, no bath): £4,500-£8,500 mid-range
- Wetroom / high-end conversion: £12,000-£25,000+
- Strip-out/old suite removal: £600-£1,000; repositioning fixtures can add
  £2,000-£3,000
- Repair: call-out ~£70-£120 + indicative repair band by reported issue

`node test-quote.mjs` checks every scenario still overlaps the published market
bands - run it after any pricing edit.

## Environment variables

Copy `.env.example` to `.env` and fill in. On Vercel, set these under
**Project -> Settings -> Environment Variables**.

| Variable | Required | What it's for |
|---|---|---|
| `AI_PROVIDER` | yes | `gemini` (free tier) or `openai` |
| `GEMINI_API_KEY` | if gemini | Google AI Studio key ([aistudio.google.com/apikey](https://aistudio.google.com/apikey)) |
| `GEMINI_MODEL` | no | default `gemini-2.5-flash` |
| `OPENAI_API_KEY` | if openai | OpenAI key |
| `OPENAI_MODEL` | no | default `gpt-4o-mini` |
| `CALENDLY_URL` | no | your own booking link, shown on the "this is a sample" CTA |
| `ALLOWED_ORIGINS` | no | comma-separated origins to lock the API to |
| `RL_CHAT_PER_MIN` | no | per-IP chat rate limit |

**Minimum to run:** one AI provider key (`GEMINI_API_KEY` is the easiest, free).

## Run locally

```bash
npm run dev          # node server.js  ->  http://localhost:8888
# or pick a port:  PORT=8899 node server.js
npm test             # node test-quote.mjs  (pricing calibration)
```

Open the demo page at the URL above; the chat launcher is bottom-right. Mobile is
first-class: under 600px the window goes full-screen (safe-area aware).

## Deploy to a new Vercel project

1. `npm i -g vercel` (if not installed), then `vercel login`.
2. From this folder: `vercel` (links/creates a new project) then `vercel --prod`.
   Or push to GitHub and **Import Project** at vercel.com.
3. Add the environment variables above in the Vercel dashboard (Production +
   Preview), then redeploy.
4. There's no build step - `public/` is served statically and `api/faq-agent.js`
   runs as a serverless function. `vercel.json` sets the security headers (CSP, etc.).
5. Turn on **Vercel Web Analytics** for the project (Project -> Analytics) to see
   real visits/CTA clicks - the page already ships the `/_vercel/insights/script.js`
   snippet and `widget.js` fires custom events through the same `window.va()`.

## Branding / logo

`public/logo.jpg` is the real logo, provided by the client's Facebook page.
Colours live in `public/style.css` (green `#2FA84A` / bright `#46C24F`,
charcoal `#13241A`, CTA green `#1F9A38` / `#16812B`).
