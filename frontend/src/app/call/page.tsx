"use client";

import Link from "next/link";
import {
  ArrowLeft,
  AudioLines,
  CircleAlert,
  Clock3,
  HeartPulse,
  Languages,
  Mic,
  MicOff,
  PhoneOff,
  ShieldCheck,
  Video,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");
const WS_URL = API_URL.replace(/^http/, "ws");
const CHUNK_DURATION_MS = 3500;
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

type Role = "doctor" | "patient";
type Priority = "normal" | "urgent";
type TranslationMessage = {
  type: "translation";
  request_id: string;
  sender: Role;
  original_text: string;
  translated_text: string;
  cache_hit: boolean;
  latency_ms: number;
  audio_url: string | null;
};

function languageLabel(code: string | null) {
  if (!code) return "Waiting for participant";
  return LANGUAGES.find((item) => item.code === code)?.label || code.toUpperCase();
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : "Something went wrong. Please try again.";
}

export default function CallPage() {
  const [roomId, setRoomId] = useState("opd-101");
  const [role, setRole] = useState<Role>("doctor");
  const [language, setLanguage] = useState("en");
  const [priority, setPriority] = useState<Priority>("normal");
  const [joining, setJoining] = useState(false);
  const [joined, setJoined] = useState(false);
  const [peerPresent, setPeerPresent] = useState(false);
  const [peerConnected, setPeerConnected] = useState(false);
  const [peerLanguage, setPeerLanguage] = useState<string | null>(null);
  const [liveTranslate, setLiveTranslate] = useState(false);
  const [subtitle, setSubtitle] = useState<TranslationMessage | null>(null);
  const [history, setHistory] = useState<TranslationMessage[]>([]);
  const [generatingIds, setGeneratingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const websocketRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const segmentTimerRef = useRef<number | null>(null);
  const translatedAudioRef = useRef<HTMLAudioElement | null>(null);
  const generatingRef = useRef<Set<string>>(new Set());
  const ttsControllersRef = useRef<Map<string, AbortController>>(new Map());
  const liveTranslateRef = useRef(false);
  const peerLanguageRef = useRef<string | null>(null);
  const sourceLanguageRef = useRef("en");
  const priorityRef = useRef<Priority>("normal");
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);

  const stopRecording = useCallback(() => {
    liveTranslateRef.current = false;
    setLiveTranslate(false);
    if (segmentTimerRef.current !== null) {
      window.clearTimeout(segmentTimerRef.current);
      segmentTimerRef.current = null;
    }
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
  }, []);

  const cleanupResources = useCallback(() => {
    liveTranslateRef.current = false;
    if (segmentTimerRef.current !== null) window.clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    recorderRef.current = null;
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    pendingCandidatesRef.current = [];
    if (websocketRef.current) {
      websocketRef.current.onclose = null;
      websocketRef.current.close();
      websocketRef.current = null;
    }
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    translatedAudioRef.current?.pause();
    translatedAudioRef.current = null;
    ttsControllersRef.current.forEach((controller) => controller.abort());
    ttsControllersRef.current.clear();
    generatingRef.current.clear();
    peerLanguageRef.current = null;
  }, []);

  useEffect(() => () => cleanupResources(), [cleanupResources]);

  const createPeerConnection = useCallback((stream: MediaStream, socket: WebSocket) => {
    peerConnectionRef.current?.close();
    pendingCandidatesRef.current = [];
    const connection = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    peerConnectionRef.current = connection;
    stream.getTracks().forEach((track) => connection.addTrack(track, stream));

    connection.onicecandidate = (event) => {
      if (event.candidate && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "ice-candidate", candidate: event.candidate.toJSON() }));
      }
    };
    connection.ontrack = (event) => {
      const remoteStream = event.streams[0] || new MediaStream([event.track]);
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remoteStream;
    };
    connection.onconnectionstatechange = () => {
      setPeerConnected(connection.connectionState === "connected");
      if (connection.connectionState === "failed") {
        setError("The peer connection failed. Leave and rejoin the call to try again.");
      }
    };
    return connection;
  }, []);

  async function sendAudioChunk(blob: Blob) {
    const socket = websocketRef.current;
    const targetLanguage = peerLanguageRef.current;
    if (!liveTranslateRef.current || !targetLanguage || socket?.readyState !== WebSocket.OPEN) return;

    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      }
      if (!liveTranslateRef.current || socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({
        type: "audio_chunk",
        audio: window.btoa(binary),
        mime_type: blob.type,
        source_lang: sourceLanguageRef.current,
        target_lang: targetLanguage,
        priority: priorityRef.current,
      }));
    } catch (cause) {
      setError(`Could not send an audio segment: ${errorMessage(cause)}`);
    }
  }

  function recordNextSegment() {
    const stream = localStreamRef.current;
    if (!liveTranslateRef.current || !stream || !stream.active) return;
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stopRecording();
      setError("No microphone track is available for live translation.");
      return;
    }

    const preferredMimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
      .find((mimeType) => MediaRecorder.isTypeSupported(mimeType));
    const recorder = new MediaRecorder(
      new MediaStream(audioTracks),
      preferredMimeType ? { mimeType: preferredMimeType } : undefined,
    );
    recorderRef.current = recorder;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      segmentTimerRef.current = null;
      recorderRef.current = null;
      if (!liveTranslateRef.current) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (blob.size > 0) void sendAudioChunk(blob);
      try {
        recordNextSegment();
      } catch (cause) {
        stopRecording();
        setError(`Could not continue recording: ${errorMessage(cause)}`);
      }
    };
    recorder.onerror = () => {
      stopRecording();
      setError("Microphone recording stopped unexpectedly.");
    };
    recorder.start();
    segmentTimerRef.current = window.setTimeout(() => {
      if (recorder.state !== "inactive") recorder.stop();
    }, CHUNK_DURATION_MS);
  }

  function toggleLiveTranslate() {
    if (liveTranslateRef.current) {
      stopRecording();
      return;
    }
    if (!peerConnected || !peerLanguageRef.current) {
      setError("Wait for the other participant and their language before translating.");
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setError("This browser does not support microphone recording.");
      return;
    }
    setError(null);
    liveTranslateRef.current = true;
    setLiveTranslate(true);
    try {
      recordNextSegment();
    } catch (cause) {
      stopRecording();
      setError(`Could not start recording: ${errorMessage(cause)}`);
    }
  }

  function leaveCall() {
    cleanupResources();
    setJoining(false);
    setJoined(false);
    setPeerPresent(false);
    setPeerConnected(false);
    setPeerLanguage(null);
    setLiveTranslate(false);
    setSubtitle(null);
    setGeneratingIds(new Set());
    setError(null);
  }

  async function playTranslationAudio(entry: TranslationMessage) {
    if (generatingRef.current.has(entry.request_id)) return;
    setError(null);
    let audioUrl = entry.audio_url;

    if (!audioUrl) {
      generatingRef.current.add(entry.request_id);
      setGeneratingIds(new Set(generatingRef.current));
      const controller = new AbortController();
      ttsControllersRef.current.set(entry.request_id, controller);
      try {
        const response = await fetch(
          `${API_URL}/api/v1/tts/${encodeURIComponent(entry.request_id)}`,
          { method: "POST", signal: controller.signal },
        );
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(typeof body?.detail === "string" ? body.detail : "Audio generation failed.");
        }
        const result = (await response.json()) as { audio_url?: string };
        if (!result.audio_url) throw new Error("Audio generation returned no audio URL.");
        audioUrl = result.audio_url;
        setHistory((previous) => previous.map((item) =>
          item.request_id === entry.request_id ? { ...item, audio_url: audioUrl } : item,
        ));
        setSubtitle((previous) => previous?.request_id === entry.request_id
          ? { ...previous, audio_url: audioUrl }
          : previous,
        );
      } catch (cause) {
        if (!(cause instanceof Error && cause.name === "AbortError")) {
          setError(`Could not generate translated audio: ${errorMessage(cause)}`);
        }
        return;
      } finally {
        ttsControllersRef.current.delete(entry.request_id);
        generatingRef.current.delete(entry.request_id);
        setGeneratingIds(new Set(generatingRef.current));
      }
      if (controller.signal.aborted) return;
    }

    if (!audioUrl) return;
    translatedAudioRef.current?.pause();
    const audio = new Audio(`${API_URL}${audioUrl}`);
    translatedAudioRef.current = audio;
    try {
      await audio.play();
    } catch {
      setError("Your browser blocked audio playback. Click Play audio again.");
    }
  }

  async function joinCall() {
    const trimmedRoomId = roomId.trim();
    if (!trimmedRoomId || trimmedRoomId.length > 64) {
      setError("Enter a room ID of 1 to 64 characters.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera and microphone access is unavailable in this browser.");
      return;
    }

    setJoining(true);
    setError(null);
    setHistory([]);
    setSubtitle(null);
    sourceLanguageRef.current = language;
    priorityRef.current = priority;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localStreamRef.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;

      const socket = new WebSocket(
        `${WS_URL}/ws/room/${encodeURIComponent(trimmedRoomId)}/${role}`,
      );
      websocketRef.current = socket;
      createPeerConnection(stream, socket);

      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "language", language }));
        setJoined(true);
        setJoining(false);
      };
      socket.onmessage = (event) => {
        void (async () => {
          try {
            const message = JSON.parse(event.data) as Record<string, unknown>;
            const connection = peerConnectionRef.current;
            if (message.type === "peer_joined") {
              setPeerPresent(true);
              const knownLanguage = typeof message.language === "string" ? message.language : null;
              if (knownLanguage) {
                peerLanguageRef.current = knownLanguage;
                setPeerLanguage(knownLanguage);
              }
              if (role === "doctor" && connection?.signalingState === "stable") {
                const offer = await connection.createOffer();
                await connection.setLocalDescription(offer);
                socket.send(JSON.stringify({ type: "offer", sdp: offer }));
              }
            } else if (message.type === "language") {
              const value = typeof message.language === "string" ? message.language : null;
              peerLanguageRef.current = value;
              setPeerLanguage(value);
            } else if (message.type === "peer_left") {
              stopRecording();
              setPeerPresent(false);
              setPeerConnected(false);
              peerLanguageRef.current = null;
              setPeerLanguage(null);
              setSubtitle(null);
              if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
              if (localStreamRef.current) createPeerConnection(localStreamRef.current, socket);
            } else if (message.type === "offer" && connection) {
              await connection.setRemoteDescription(message.sdp as RTCSessionDescriptionInit);
              for (const candidate of pendingCandidatesRef.current) {
                await connection.addIceCandidate(candidate);
              }
              pendingCandidatesRef.current = [];
              const answer = await connection.createAnswer();
              await connection.setLocalDescription(answer);
              socket.send(JSON.stringify({ type: "answer", sdp: answer }));
            } else if (message.type === "answer" && connection) {
              await connection.setRemoteDescription(message.sdp as RTCSessionDescriptionInit);
              for (const candidate of pendingCandidatesRef.current) {
                await connection.addIceCandidate(candidate);
              }
              pendingCandidatesRef.current = [];
            } else if (message.type === "ice-candidate" && connection && message.candidate) {
              const candidate = message.candidate as RTCIceCandidateInit;
              if (connection.remoteDescription) await connection.addIceCandidate(candidate);
              else pendingCandidatesRef.current.push(candidate);
            } else if (message.type === "translation") {
              const translation = message as unknown as TranslationMessage;
              setHistory((previous) => [translation, ...previous].slice(0, 30));
              if (translation.sender !== role) {
                setSubtitle(translation);
              }
            } else if (message.type === "translation_error" || message.type === "error") {
              setError(typeof message.message === "string" ? message.message : "A call error occurred.");
            }
          } catch (cause) {
            setError(`Could not handle a call message: ${errorMessage(cause)}`);
          }
        })();
      };
      socket.onerror = () => setError("Could not connect to the call room.");
      socket.onclose = () => {
        cleanupResources();
        setJoined(false);
        setJoining(false);
        setPeerPresent(false);
        setPeerConnected(false);
        setPeerLanguage(null);
        setLiveTranslate(false);
        setGeneratingIds(new Set());
      };
    } catch (cause) {
      cleanupResources();
      setJoining(false);
      setGeneratingIds(new Set());
      setError(`Could not join the call: ${errorMessage(cause)}`);
    }
  }

  const otherRole = role === "doctor" ? "patient" : "doctor";

  return (
    <div className="page-shell min-h-screen">
      <div className="mx-auto max-w-7xl px-4 pb-12 sm:px-6 lg:px-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200/80 py-5">
          <Link href="/" className="flex items-center gap-3 text-slate-900">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-700 text-white shadow-lg shadow-teal-700/15">
              <HeartPulse aria-hidden="true" className="h-6 w-6" />
            </span>
            <span>
              <span className="block text-lg font-extrabold tracking-tight">SAHAYAK</span>
              <span className="block text-[11px] font-semibold uppercase tracking-[0.15em] text-slate-500">Telehealth room</span>
            </span>
          </Link>
          <Link href="/" className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:border-teal-300 hover:text-teal-700">
            <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Translation workspace
          </Link>
        </header>

        <main>
          <section className="pb-7 pt-10 sm:pt-12">
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-bold uppercase tracking-[0.12em] text-teal-700">
              <Video aria-hidden="true" className="h-3.5 w-3.5" /> Live care conversation
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">Doctor–Patient Video Call</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">
              Meet face to face and translate short speech segments into the other participant&apos;s language.
            </p>
          </section>

          <section className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-xl shadow-slate-200/35 sm:p-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1.3fr_1fr_1fr_1fr_auto] lg:items-end">
              <div>
                <label htmlFor="room-id" className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">Room ID</label>
                <input id="room-id" value={roomId} disabled={joined || joining} onChange={(event) => setRoomId(event.target.value)} maxLength={64} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-800 outline-none focus:border-teal-500 focus:ring-4 focus:ring-teal-100 disabled:bg-slate-50" />
              </div>
              <div>
                <label htmlFor="role" className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">Join as</label>
                <select id="role" value={role} disabled={joined || joining} onChange={(event) => setRole(event.target.value as Role)} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-800 outline-none focus:border-teal-500 focus:ring-4 focus:ring-teal-100 disabled:bg-slate-50">
                  <option value="doctor">Doctor</option><option value="patient">Patient</option>
                </select>
              </div>
              <div>
                <label htmlFor="spoken-language" className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">I speak</label>
                <select id="spoken-language" value={language} disabled={joined || joining} onChange={(event) => setLanguage(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-800 outline-none focus:border-teal-500 focus:ring-4 focus:ring-teal-100 disabled:bg-slate-50">
                  {LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="call-priority" className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">Priority</label>
                <select id="call-priority" value={priority} disabled={joined || joining} onChange={(event) => setPriority(event.target.value as Priority)} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-800 outline-none focus:border-teal-500 focus:ring-4 focus:ring-teal-100 disabled:bg-slate-50">
                  <option value="normal">Normal</option><option value="urgent">Urgent</option>
                </select>
              </div>
              {joined ? (
                <button type="button" onClick={leaveCall} className="inline-flex h-[46px] items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 text-sm font-bold text-white transition hover:bg-rose-700">
                  <PhoneOff aria-hidden="true" className="h-4 w-4" /> Leave Call
                </button>
              ) : (
                <button type="button" disabled={joining} onClick={() => void joinCall()} className="inline-flex h-[46px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 text-sm font-bold text-white transition hover:bg-teal-800 disabled:opacity-60">
                  <Video aria-hidden="true" className="h-4 w-4" /> {joining ? "Joining…" : "Join Call"}
                </button>
              )}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 text-xs font-semibold text-slate-500">
              <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 ${joined ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                <span className={`h-2 w-2 rounded-full ${joined ? "bg-emerald-500" : "bg-slate-400"}`} />
                {joined ? peerConnected ? "Call connected" : peerPresent ? "Connecting video…" : "Waiting for the other participant" : "Not in a call"}
              </span>
              {joined && <span>Room <strong className="text-slate-700">{roomId.trim()}</strong> · {languageLabel(language)} → {languageLabel(peerLanguage)}</span>}
              {priority === "urgent" && <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 text-rose-700"><Zap aria-hidden="true" className="h-3 w-3" /> Urgent</span>}
            </div>
            {error && <div role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"><CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
          </section>

          <section className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-5">
              <div className="grid gap-5 md:grid-cols-2">
                <div className="overflow-hidden rounded-3xl border border-slate-200 bg-slate-950 shadow-xl shadow-slate-200/35">
                  <div className="relative aspect-video bg-slate-900">
                    <video ref={localVideoRef} autoPlay muted playsInline className="h-full w-full object-cover" />
                    {!joined && !joining && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400"><Video aria-hidden="true" className="h-9 w-9" /><span className="text-sm">Camera preview appears when you join</span></div>}
                    <span className="absolute bottom-3 left-3 rounded-lg bg-slate-950/75 px-2.5 py-1.5 text-xs font-bold text-white">You · {role}</span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 text-sm text-white"><span className="font-semibold">Local video</span><span className="text-xs text-slate-400">{languageLabel(language)}</span></div>
                </div>
                <div className="overflow-hidden rounded-3xl border border-slate-200 bg-slate-950 shadow-xl shadow-slate-200/35">
                  <div className="relative aspect-video bg-slate-900">
                    <video ref={remoteVideoRef} autoPlay playsInline className="h-full w-full object-cover" />
                    {!peerConnected && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400"><Languages aria-hidden="true" className="h-9 w-9" /><span className="text-sm">Waiting for {otherRole} video</span></div>}
                    <span className="absolute left-3 top-3 rounded-lg bg-slate-950/75 px-2.5 py-1.5 text-xs font-bold text-white">{otherRole}</span>
                    {subtitle && <div aria-live="polite" className="absolute inset-x-3 bottom-3 rounded-xl bg-slate-950/85 px-4 py-3 text-center text-sm font-semibold leading-6 text-white shadow-lg">{subtitle.translated_text}</div>}
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 text-sm text-white"><span className="font-semibold">Remote video</span><span className="text-xs text-slate-400">{languageLabel(peerLanguage)}</span></div>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/30">
                <div className="flex items-center gap-3">
                  <span className={`flex h-11 w-11 items-center justify-center rounded-xl ${liveTranslate ? "bg-teal-100 text-teal-700" : "bg-slate-100 text-slate-600"}`}>
                    {liveTranslate ? <AudioLines aria-hidden="true" className="h-5 w-5" /> : <Mic aria-hidden="true" className="h-5 w-5" />}
                  </span>
                  <div><p className="text-sm font-bold text-slate-900">Live voice translation</p><p className="mt-0.5 text-xs text-slate-500">Sends a complete audio segment every 3.5 seconds</p></div>
                </div>
                <button type="button" disabled={!joined || !peerConnected || !peerLanguage} onClick={toggleLiveTranslate} aria-pressed={liveTranslate} className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${liveTranslate ? "bg-rose-50 text-rose-700 hover:bg-rose-100" : "bg-teal-700 text-white hover:bg-teal-800"}`}>
                  {liveTranslate ? <MicOff aria-hidden="true" className="h-4 w-4" /> : <Mic aria-hidden="true" className="h-4 w-4" />}
                  {liveTranslate ? "Stop Translation" : "Live Translate"}
                </button>
              </div>
            </div>

            <aside className="min-h-[370px] overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-lg shadow-slate-200/30">
              <div className="border-b border-slate-100 px-5 py-5">
                <div className="flex items-center gap-2 text-slate-900"><Languages aria-hidden="true" className="h-5 w-5 text-teal-700" /><h2 className="text-lg font-bold">Live transcript</h2></div>
                <p className="mt-1 text-xs text-slate-500">Subtitles arrive first. Play audio only when needed.</p>
              </div>
              {history.length === 0 ? (
                <div className="flex min-h-[275px] flex-col items-center justify-center px-6 text-center"><AudioLines aria-hidden="true" className="mb-3 h-8 w-8 text-slate-300" /><p className="text-sm font-semibold text-slate-700">No speech translated yet</p><p className="mt-1 text-xs leading-5 text-slate-500">Turn on Live Translate once both participants connect.</p></div>
              ) : (
                <div className="max-h-[550px] divide-y divide-slate-100 overflow-y-auto">
                  {history.map((item) => (
                    <article key={item.request_id} className="px-5 py-4">
                      <div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs font-bold uppercase tracking-wide text-slate-600">{item.sender}</span><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${item.cache_hit ? "bg-teal-50 text-teal-700" : "bg-slate-100 text-slate-600"}`}>CACHE {item.cache_hit ? "HIT" : "MISS"}</span></div>
                      <p className="text-xs leading-5 text-slate-500">{item.original_text}</p>
                      <p className="mt-1 text-sm font-semibold leading-6 text-slate-800">{item.translated_text}</p>
                      <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-slate-500"><span className="inline-flex items-center gap-1"><Clock3 aria-hidden="true" className="h-3 w-3" />{item.latency_ms} ms</span><button type="button" disabled={generatingIds.has(item.request_id)} onClick={() => void playTranslationAudio(item)} className="font-bold text-teal-700 hover:text-teal-800 disabled:cursor-wait disabled:opacity-60">{generatingIds.has(item.request_id) ? "Generating..." : "Play audio"}</button></div>
                    </article>
                  ))}
                </div>
              )}
            </aside>
          </section>
          <p className="mt-7 flex items-center justify-center gap-1.5 text-center text-xs text-slate-400"><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />Camera and microphone tracks stop when you leave the call.</p>
        </main>
      </div>
    </div>
  );
}
