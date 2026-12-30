"use client";

import Link from "next/link";
import {
  Activity,
  ArrowRight,
  AudioLines,
  ChevronDown,
  CircleAlert,
  Clock3,
  FileAudio2,
  HeartPulse,
  Languages,
  RefreshCw,
  ShieldCheck,
  UploadCloud,
  Video,
  Zap,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(
  /\/+$/,
  "",
);

const LANGUAGES = [
  { code: "hi", label: "Hindi" },
  { code: "en", label: "English" },
  { code: "ta", label: "Tamil" },
  { code: "te", label: "Telugu" },
  { code: "bn", label: "Bengali" },
  { code: "mr", label: "Marathi" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
] as const;

type Priority = "normal" | "urgent";
type TranslationStatus = "pending" | "processing" | "completed" | "failed";

type TranslationRecord = {
  request_id: string;
  status: TranslationStatus;
  priority: Priority;
  source_lang: string;
  target_lang: string;
  original_text: string;
  translated_text: string | null;
  cache_hit: boolean;
  latency_ms: number | null;
  audio_url: string | null;
  created_at: string;
};

type UploadResponse = Pick<TranslationRecord, "request_id" | "status" | "priority">;

function languageLabel(code: string) {
  if (code === "auto") return "Auto-detect";
  return LANGUAGES.find((language) => language.code === code)?.label || code.toUpperCase();
}

function formatTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

async function apiError(response: Response) {
  const body = await response.json().catch(() => null);
  return typeof body?.detail === "string"
    ? body.detail
    : `Request failed (${response.status})`;
}

function StatusBadge({ status }: { status: TranslationStatus }) {
  const styles: Record<TranslationStatus, string> = {
    pending: "bg-slate-100 text-slate-600 ring-slate-200",
    processing: "bg-sky-50 text-sky-700 ring-sky-200",
    completed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    failed: "bg-rose-50 text-rose-700 ring-rose-200",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] ring-1 ring-inset ${styles[status]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {status}
    </span>
  );
}

function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] ring-1 ring-inset ${
        priority === "urgent"
          ? "bg-rose-50 text-rose-700 ring-rose-200"
          : "bg-slate-100 text-slate-600 ring-slate-200"
      }`}
    >
      {priority === "urgent" && <Zap aria-hidden="true" className="h-3 w-3" />}
      {priority}
    </span>
  );
}

function CacheBadge({ hit }: { hit: boolean }) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold tracking-[0.08em] ring-1 ring-inset ${
        hit
          ? "bg-teal-50 text-teal-700 ring-teal-200"
          : "bg-slate-100 text-slate-600 ring-slate-200"
      }`}
    >
      CACHE {hit ? "HIT" : "MISS"}
    </span>
  );
}

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [sourceLang, setSourceLang] = useState("auto");
  const [targetLang, setTargetLang] = useState("en");
  const [priority, setPriority] = useState<Priority>("normal");
  const [result, setResult] = useState<TranslationRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<TranslationRecord[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const pollController = useRef<AbortController | null>(null);

  const loadLogs = useCallback(async (signal?: AbortSignal) => {
    setLogsLoading(true);
    setLogsError(null);
    try {
      const response = await fetch(`${API_URL}/api/v1/logs`, {
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new Error(await apiError(response));
      setLogs((await response.json()) as TranslationRecord[]);
    } catch (cause) {
      if (cause instanceof Error && cause.name !== "AbortError") {
        setLogsError(cause.message);
      }
    } finally {
      if (!signal?.aborted) setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadLogs(controller.signal);
    return () => {
      controller.abort();
      pollController.current?.abort();
    };
  }, [loadLogs]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || submitting) return;

    pollController.current?.abort();
    const controller = new AbortController();
    pollController.current = controller;
    setSubmitting(true);
    setError(null);
    setResult(null);

    const formData = new FormData();
    formData.append("file", file);
    formData.append("source_lang", sourceLang);
    formData.append("target_lang", targetLang);
    formData.append("priority", priority);

    try {
      const response = await fetch(`${API_URL}/api/v1/translate-voice`, {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(await apiError(response));
      const submitted = (await response.json()) as UploadResponse;
      setResult({
        request_id: submitted.request_id,
        status: submitted.status,
        priority: submitted.priority,
        source_lang: sourceLang,
        target_lang: targetLang,
        original_text: "",
        translated_text: null,
        cache_hit: false,
        latency_ms: null,
        audio_url: null,
        created_at: new Date().toISOString(),
      });

      while (!controller.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        if (controller.signal.aborted) break;

        const statusResponse = await fetch(
          `${API_URL}/api/v1/status/${encodeURIComponent(submitted.request_id)}`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!statusResponse.ok) throw new Error(await apiError(statusResponse));
        const latest = (await statusResponse.json()) as TranslationRecord;
        setResult(latest);
        if (latest.status === "completed" || latest.status === "failed") {
          void loadLogs();
          break;
        }
      }
    } catch (cause) {
      if (cause instanceof Error && cause.name !== "AbortError") {
        setError(cause.message);
      }
    } finally {
      if (pollController.current === controller) {
        pollController.current = null;
        setSubmitting(false);
      }
    }
  }

  return (
    <div className="page-shell min-h-screen">
      <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200/80 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-700 text-white shadow-lg shadow-teal-700/15">
              <HeartPulse aria-hidden="true" className="h-6 w-6" strokeWidth={2.2} />
            </div>
            <div>
              <p className="text-lg font-extrabold tracking-tight text-slate-900">SAHAYAK</p>
              <p className="text-[11px] font-semibold uppercase tracking-[0.15em] text-slate-500">
                Healthcare language bridge
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="hidden items-center gap-2 rounded-full border border-teal-100 bg-white/80 px-3.5 py-2 text-xs font-semibold text-teal-800 shadow-sm sm:flex">
              <ShieldCheck aria-hidden="true" className="h-4 w-4" />
              Clearer conversations, better care
            </div>
            <Link href="/call" className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-teal-800">
              <Video aria-hidden="true" className="h-4 w-4" /> Start video call
            </Link>
          </div>
        </header>

        <main>
          <section className="max-w-4xl pb-8 pt-12 sm:pt-16">
            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-bold uppercase tracking-[0.12em] text-teal-700">
              <Activity aria-hidden="true" className="h-3.5 w-3.5" />
              Voice translation workspace
            </div>
            <h1 className="text-4xl font-extrabold leading-tight tracking-tight text-slate-900 sm:text-5xl">
              SAHAYAK — Multilingual Healthcare Voice Translator
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg">
              Turn a spoken care conversation into clear translated text and audio.
              Choose the languages, set the priority, and follow each request live.
            </p>
          </section>

          <section className="grid items-start gap-6 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]">
            <form
              onSubmit={handleSubmit}
              className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-xl shadow-slate-200/35 sm:p-7"
            >
              <div className="mb-7 flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
                  <AudioLines aria-hidden="true" className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-slate-900">Translate a voice note</h2>
                  <p className="mt-1 text-sm text-slate-500">Upload audio and choose how it should be handled.</p>
                </div>
              </div>

              <label
                htmlFor="audio-file"
                className="group flex min-h-40 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-teal-200 bg-teal-50/45 px-5 py-6 text-center transition hover:border-teal-400 hover:bg-teal-50 focus-within:border-teal-500 focus-within:ring-4 focus-within:ring-teal-100"
              >
                <input
                  id="audio-file"
                  type="file"
                  accept="audio/*"
                  className="sr-only"
                  disabled={submitting}
                  onChange={(event) => setFile(event.target.files?.[0] || null)}
                />
                <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white text-teal-700 shadow-sm">
                  {file ? <FileAudio2 aria-hidden="true" className="h-5 w-5" /> : <UploadCloud aria-hidden="true" className="h-5 w-5" />}
                </span>
                <span className="max-w-full truncate text-sm font-bold text-slate-800">
                  {file ? file.name : "Choose an audio file"}
                </span>
                <span className="mt-1 text-xs text-slate-500">
                  {file
                    ? `${(file.size / (1024 * 1024)).toFixed(2)} MB selected · click to change`
                    : "MP3, WAV, or another supported audio format"}
                </span>
              </label>

              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="source-lang" className="mb-2 block text-sm font-semibold text-slate-700">
                    Source language
                  </label>
                  <div className="relative">
                    <select
                      id="source-lang"
                      value={sourceLang}
                      disabled={submitting}
                      onChange={(event) => setSourceLang(event.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 pr-10 text-sm font-medium text-slate-800 outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-100 disabled:opacity-60"
                    >
                      <option value="auto">Auto-detect</option>
                      {LANGUAGES.map((language) => (
                        <option key={language.code} value={language.code}>{language.label}</option>
                      ))}
                    </select>
                    <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-3.5 h-4 w-4 text-slate-400" />
                  </div>
                </div>
                <div>
                  <label htmlFor="target-lang" className="mb-2 block text-sm font-semibold text-slate-700">
                    Target language
                  </label>
                  <div className="relative">
                    <select
                      id="target-lang"
                      value={targetLang}
                      disabled={submitting}
                      onChange={(event) => setTargetLang(event.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 pr-10 text-sm font-medium text-slate-800 outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-100 disabled:opacity-60"
                    >
                      {LANGUAGES.map((language) => (
                        <option key={language.code} value={language.code}>{language.label}</option>
                      ))}
                    </select>
                    <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-3.5 h-4 w-4 text-slate-400" />
                  </div>
                </div>
              </div>

              <div className="mt-6">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-700">Request priority</span>
                  <span className="text-xs text-slate-400">Choose based on care urgency</span>
                </div>
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1.5" role="group" aria-label="Request priority">
                  <button
                    type="button"
                    aria-pressed={priority === "normal"}
                    disabled={submitting}
                    onClick={() => setPriority("normal")}
                    className={`rounded-lg px-3 py-2.5 text-sm font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:opacity-60 ${priority === "normal" ? "bg-white text-teal-800 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
                  >
                    Normal
                  </button>
                  <button
                    type="button"
                    aria-pressed={priority === "urgent"}
                    disabled={submitting}
                    onClick={() => setPriority("urgent")}
                    className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2.5 text-sm font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 disabled:opacity-60 ${priority === "urgent" ? "bg-rose-600 text-white shadow-sm shadow-rose-200" : "text-slate-500 hover:text-rose-700"}`}
                  >
                    <Zap aria-hidden="true" className="h-4 w-4" /> Urgent
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={!file || submitting}
                className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-teal-700/15 transition hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none"
              >
                {submitting ? (
                  <>
                    <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                    Translating voice…
                  </>
                ) : (
                  <>
                    Translate Voice <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </>
                )}
              </button>
              <p className="mt-3 text-center text-xs text-slate-400">Your request status updates automatically.</p>
            </form>

            <section aria-live="polite" aria-busy={submitting} className="min-h-[514px] rounded-3xl border border-slate-200/80 bg-white p-5 shadow-xl shadow-slate-200/35 sm:p-7">
              <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
                    <Languages aria-hidden="true" className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold tracking-tight text-slate-900">Live translation</h2>
                    <p className="mt-1 text-sm text-slate-500">Follow the request from speech to audio.</p>
                  </div>
                </div>
                {result && <StatusBadge status={result.status} />}
              </div>

              {error && (
                <div role="alert" className="mb-5 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
                  <CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {!result ? (
                <div className="flex min-h-[362px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-6 text-center">
                  <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-white text-teal-600 shadow-sm">
                    <AudioLines aria-hidden="true" className="h-8 w-8" />
                  </div>
                  <h3 className="text-base font-bold text-slate-800">Ready when you are</h3>
                  <p className="mt-2 max-w-xs text-sm leading-6 text-slate-500">
                    Upload a voice note to see the transcript, translation, and spoken result here.
                  </p>
                </div>
              ) : (
                <div>
                  <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-5">
                    <PriorityBadge priority={result.priority} />
                    <span className="text-xs font-semibold text-slate-400">
                      {languageLabel(result.source_lang)} <span aria-hidden="true">→</span> {languageLabel(result.target_lang)}
                    </span>
                    {result.status === "completed" && <CacheBadge hit={result.cache_hit} />}
                    {result.latency_ms !== null && (
                      <span className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-slate-500">
                        <Clock3 aria-hidden="true" className="h-3.5 w-3.5" /> {result.latency_ms} ms
                      </span>
                    )}
                  </div>

                  <div className="space-y-4 py-5">
                    <div className="rounded-2xl border border-slate-100 bg-slate-50/80 p-4">
                      <p className="mb-2 text-xs font-bold uppercase tracking-[0.11em] text-slate-500">Original speech</p>
                      <p className="min-h-12 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">
                        {result.original_text || (result.status === "failed" ? "Transcript unavailable" : "Transcribing audio…")}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-teal-100 bg-teal-50/60 p-4">
                      <p className="mb-2 text-xs font-bold uppercase tracking-[0.11em] text-teal-700">Translated text</p>
                      <p className="min-h-12 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">
                        {result.translated_text || (result.status === "failed" ? "Translation unavailable" : "Waiting for translation…")}
                      </p>
                    </div>
                  </div>

                  {result.status === "completed" && result.audio_url ? (
                    <div className="rounded-2xl border border-slate-200 p-4">
                      <div className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-800">
                        <AudioLines aria-hidden="true" className="h-4 w-4 text-teal-700" />
                        Spoken translation
                      </div>
                      <audio controls preload="none" src={`${API_URL}${result.audio_url}`} className="w-full" aria-label="Translated audio" />
                    </div>
                  ) : result.status === "failed" ? (
                    <div className="rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
                      This request failed. Please try again with a clear audio file.
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 rounded-xl bg-sky-50 px-4 py-3 text-sm font-medium text-sky-700">
                      <span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-sky-300 border-t-sky-700" />
                      {result.status === "pending" ? "Waiting in the queue…" : "Processing your request…"}
                    </div>
                  )}
                </div>
              )}
            </section>
          </section>

          <section className="mt-8 overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-xl shadow-slate-200/35">
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-7">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                  <Activity aria-hidden="true" className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-slate-900">Audit logs</h2>
                  <p className="mt-1 text-sm text-slate-500">Recent translation requests and response times.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void loadLogs()}
                disabled={logsLoading}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:border-teal-300 hover:text-teal-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:opacity-50"
              >
                <RefreshCw aria-hidden="true" className={`h-4 w-4 ${logsLoading ? "animate-spin" : ""}`} />
                Refresh
              </button>
            </div>

            {logsError && (
              <div role="alert" className="mx-5 mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 sm:mx-7">
                Could not load audit logs: {logsError}
              </div>
            )}

            <div className="overflow-x-auto border-t border-slate-100">
              <table className="w-full min-w-[1050px] text-left text-sm">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-3.5 sm:pl-7">Timestamp</th>
                    <th scope="col" className="px-4 py-3.5">Priority</th>
                    <th scope="col" className="px-4 py-3.5">Languages</th>
                    <th scope="col" className="px-4 py-3.5">Original text</th>
                    <th scope="col" className="px-4 py-3.5">Translation</th>
                    <th scope="col" className="px-4 py-3.5">Cache</th>
                    <th scope="col" className="px-4 py-3.5">Latency</th>
                    <th scope="col" className="px-4 py-3.5 sm:pr-7">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.map((log) => (
                    <tr key={log.request_id} className="transition hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-5 py-4 text-xs font-medium text-slate-600 sm:pl-7">{formatTimestamp(log.created_at)}</td>
                      <td className="px-4 py-4"><PriorityBadge priority={log.priority} /></td>
                      <td className="whitespace-nowrap px-4 py-4 text-xs font-semibold text-slate-700">
                        {languageLabel(log.source_lang)} <span className="px-1 text-slate-400">→</span> {languageLabel(log.target_lang)}
                      </td>
                      <td className="max-w-[210px] px-4 py-4"><span title={log.original_text || ""} className="block truncate text-slate-600">{log.original_text || "—"}</span></td>
                      <td className="max-w-[210px] px-4 py-4"><span title={log.translated_text || ""} className="block truncate text-slate-600">{log.translated_text || "—"}</span></td>
                      <td className="px-4 py-4">{log.status === "completed" ? <CacheBadge hit={log.cache_hit} /> : <span className="text-slate-400">—</span>}</td>
                      <td className="whitespace-nowrap px-4 py-4 text-xs font-semibold text-slate-600">{log.latency_ms === null ? "—" : `${log.latency_ms} ms`}</td>
                      <td className="px-4 py-4 sm:pr-7"><StatusBadge status={log.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {logs.length === 0 && (
                <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                  <Activity aria-hidden="true" className="mb-3 h-7 w-7 text-slate-300" />
                  <p className="text-sm font-semibold text-slate-700">{logsLoading ? "Loading recent requests…" : "No translations yet"}</p>
                  <p className="mt-1 text-xs text-slate-500">Completed requests will appear here.</p>
                </div>
              )}
            </div>
          </section>
          <p className="mt-6 text-center text-xs text-slate-400">SAHAYAK · Helping care teams communicate across languages</p>
        </main>
      </div>
    </div>
  );
}
