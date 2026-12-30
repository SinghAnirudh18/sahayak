# SAHAYAK backend

Run these commands from the `backend` directory. Use Python 3.11 or newer.

1. Copy the environment template and set `GROQ_API_KEY` for Groq Whisper fallback and medical translation in `.env`:

   ```powershell
   Copy-Item .env.example .env
   ```

   To use Gnani STT first, set `STT_PROVIDER=gnani` and `GNANI_API_KEY` in `.env`, and install `ffmpeg` so it is available on your `PATH`. If the key is blank, STT uses Groq directly. Gnani or ffmpeg failures also fall back to Groq. Audio files under 3000 bytes are skipped before either provider is called.

2. Start PostgreSQL and Redis:

   ```powershell
   docker compose up -d
   ```

3. Install the Python dependencies:

   ```powershell
   pip install -r requirements.txt
   ```

4. Start the Celery worker in a terminal:

   ```powershell
   celery -A app.core.celery_app worker --loglevel=info -Q urgent,normal --pool=solo
   ```

   `--pool=solo` is needed on Windows. The worker listens to both named queues, with urgent listed first.

5. Start the API in another terminal:

   ```powershell
   uvicorn app.main:app --reload --port 8000
   ```

6. Run the cold-versus-warm cache benchmark with a local audio file:

   ```powershell
   python scripts/test_pipeline.py sample.mp3
   ```

The script sends Hindi speech for English translation twice, waits for each result, and prints the cache hit and latency comparison. A previously warmed cache may make the first run a cache hit too.

## Live video call

With the same API server running, open `http://localhost:3000/call` in two browser windows. Enter the same room ID, join once as **Doctor** and once as **Patient**, and choose the language each person speaks. Allow camera and microphone access, then turn on **Live Translate** to send 3.5-second audio segments through the existing translation services. Subtitles arrive without waiting for speech synthesis; each transcript's **Play audio** button calls `POST /api/v1/tts/{request_id}` only when needed. Live call chunks run in the API process; the Celery worker is used by the file upload endpoint.

The room manager is in memory, so run one API process for a room. The current call setup uses a public STUN server and has no room authentication or TURN relay; add those before using it outside a local demo or with real patient data.
