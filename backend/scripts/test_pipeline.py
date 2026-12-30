"""Submit the same audio twice and compare translation cache latency."""

import argparse
import sys
import time
from pathlib import Path

import requests


BASE_URL = "http://localhost:8000/api/v1"
POLL_INTERVAL_SECONDS = 0.5


def run_once(
    session: requests.Session, audio_path: Path, timeout_seconds: float
) -> dict:
    with audio_path.open("rb") as audio_file:
        response = session.post(
            f"{BASE_URL}/translate-voice",
            files={"file": (audio_path.name, audio_file, "application/octet-stream")},
            data={
                "source_lang": "hi",
                "target_lang": "en",
                "priority": "urgent",
            },
            timeout=30,
        )
    response.raise_for_status()
    request_id = response.json()["request_id"]

    deadline = time.monotonic() + timeout_seconds
    while True:
        response = session.get(f"{BASE_URL}/status/{request_id}", timeout=30)
        response.raise_for_status()
        result = response.json()
        if result["status"] in {"completed", "failed"}:
            return result
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Request {request_id} did not finish in {timeout_seconds:g}s")
        time.sleep(POLL_INTERVAL_SECONDS)


def print_run(number: int, result: dict) -> None:
    expected_hit = number == 2
    print(f"Run {number} (expected cache_hit={expected_hit}):")
    print(f"  request_id:      {result['request_id']}")
    print(f"  status:          {result['status']}")
    print(f"  cache_hit:       {result['cache_hit']}")
    print(f"  original_text:   {result['original_text']}")
    print(f"  translated_text: {result['translated_text']}")
    print(f"  latency_ms:      {result['latency_ms']}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio_file", type=Path, help="Local audio file to translate")
    parser.add_argument(
        "--timeout-seconds",
        type=float,
        default=300,
        help="Maximum wait per run (default: 300)",
    )
    args = parser.parse_args()

    if not args.audio_file.is_file():
        parser.error(f"Audio file does not exist: {args.audio_file}")
    if args.timeout_seconds <= 0:
        parser.error("--timeout-seconds must be positive")

    try:
        with requests.Session() as session:
            first = run_once(session, args.audio_file, args.timeout_seconds)
            print_run(1, first)
            if first["status"] == "failed":
                print("Run 1 failed; cannot compare cache latency.", file=sys.stderr)
                return 1

            print()
            second = run_once(session, args.audio_file, args.timeout_seconds)
            print_run(2, second)
            if second["status"] == "failed":
                print("Run 2 failed; cannot compare cache latency.", file=sys.stderr)
                return 1
    except (requests.RequestException, TimeoutError, KeyError, ValueError) as exc:
        print(f"Benchmark failed: {exc}", file=sys.stderr)
        return 1

    first_latency = first["latency_ms"]
    second_latency = second["latency_ms"]
    if first_latency is not None and first_latency > 0 and second_latency is not None:
        speedup = (first_latency - second_latency) / first_latency * 100
        print(f"\nSpeedup: {speedup:.1f}%")
    else:
        print("\nSpeedup: unavailable (missing or zero latency)")

    if first["cache_hit"] or not second["cache_hit"]:
        print("Cache results differ from the expected cold-then-warm pattern.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
