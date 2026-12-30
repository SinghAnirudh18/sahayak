# SAHAYAK frontend

Requires Node.js 20.9 or newer. The FastAPI backend should be running at `http://localhost:8000`.

```powershell
cd frontend
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). To use another API address, copy `.env.example` to `.env.local`, change `NEXT_PUBLIC_API_URL`, and restart the dev server. The default is `http://localhost:8000`.

Open [http://localhost:3000/call](http://localhost:3000/call) in two browser windows for a video call. Join the same room as Doctor and Patient, choose each participant's spoken language, then enable Live Translate. Subtitles appear as translations arrive; click **Play audio** on a transcript to generate or replay its speech. Camera and microphone access requires a secure context; `localhost` works for local development.
