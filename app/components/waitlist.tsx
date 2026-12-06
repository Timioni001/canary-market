"use client";

// Mainnet waitlist. The Turnstile check loads only after the visitor submits,
// so the landing page pays nothing for it until then.

import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { Turnstile } from "@/components/turnstile";

type Phase = "idle" | "check" | "sending" | "done" | "error";

export function Waitlist() {
  const [email, setEmail] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState("");

  async function send(token: string | null) {
    if (!token) return;
    setPhase("sending");
    const { status, data } = await apiPost("/waitlist", { email, token });
    if (status === 200) setPhase("done");
    else { setPhase("error"); setMessage(data.message ?? "Something went wrong. Try again."); }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setPhase("check");
  }

  if (phase === "done") {
    return <p className="mx-auto mt-10 max-w-md text-sm text-ink-2" role="status">You are on the list. We will email you once before mainnet, and only then.</p>;
  }
  return (
    <form onSubmit={submit} className="mx-auto mt-10 max-w-md text-left" aria-label="Join the mainnet waitlist">
      <label htmlFor="waitlist-email" className="text-sm font-medium">Get one email when mainnet opens</label>
      <div className="mt-2 flex gap-2">
        <input id="waitlist-email" type="email" required autoComplete="email" spellCheck={false} placeholder="you@example.com"
          value={email} onChange={(e) => { setEmail(e.target.value); if (phase !== "idle") setPhase("idle"); }}
          className="field h-12 flex-1 font-sans" />
        <button type="submit" disabled={phase === "sending"} className="pill-line h-12 px-5">{phase === "sending" ? "Joining…" : "Join"}</button>
      </div>
      {(phase === "check" || phase === "sending") && <div className="mt-3"><Turnstile action="waitlist" onToken={send} /></div>}
      {phase === "error" && <p className="mt-2 text-sm text-ink" role="alert">{message}</p>}
      <p className="mt-2 text-xs text-ink-3">No spam and no sharing. Protected by Cloudflare Turnstile.</p>
    </form>
  );
}
