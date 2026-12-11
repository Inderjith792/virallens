"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient, type User } from "@supabase/supabase-js";

type Doc = { id: string; name: string; status: string; active_version: number | null; created_at: string; pendingVersion?: boolean; pendingVersionStatus?: string | null };
type Version = { id: string; version: number; status: string; page_count: number | null; sha256: string; extraction_warning: string | null; lastError: string | null; jobStatus: string | null; created_at: string };
type Citation = { documentId: string; documentName: string; version: number; page: number; excerpt: string; chunkId: string };
type Message = { role: "user" | "assistant"; content: string; citations?: Citation[]; insufficientEvidence?: boolean };
type AiProvider = "openai" | "gemini" | "anthropic" | "groq";
type AiSettings = { provider: AiProvider; model: string; configured: boolean };
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const api = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");

function renderInlineMarkdown(value: string) {
  return value.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index} className="font-semibold text-violet-950">{part.slice(2, -2)}</strong>;
    if (part.startsWith("*") && part.endsWith("*")) return <em key={index}>{part.slice(1, -1)}</em>;
    return <span key={index}>{part}</span>;
  });
}

type MarkdownBlock =
  | { type: "paragraph"; lines: string[] }
  | { type: "heading"; text: string }
  | { type: "list"; lines: string[]; ordered: boolean };

function MarkdownAnswer({ content }: { content: string }) {
  const blocks: MarkdownBlock[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      blocks.push({ type: "heading", text: headingMatch[1] ?? line });
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    const numberedMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (bulletMatch || numberedMatch) {
      const ordered = numberedMatch !== null;
      const itemText = (ordered ? numberedMatch?.[1] : bulletMatch?.[1]) ?? line;
      const previous = blocks[blocks.length - 1];
      if (previous?.type === "list" && previous.ordered === ordered) previous.lines.push(itemText);
      else blocks.push({ type: "list", lines: [itemText], ordered });
      continue;
    }

    const previous = blocks[blocks.length - 1];
    if (previous?.type === "paragraph") previous.lines.push(line);
    else blocks.push({ type: "paragraph", lines: [line] });
  }

  return (
    <div className="markdown-answer space-y-3">
      {blocks.map((block, index) => {
        if (block.type === "heading") {
          return <h3 key={index} className="pt-1 font-semibold text-violet-950">{renderInlineMarkdown(block.text)}</h3>;
        }
        if (block.type === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return <Tag key={index} className={block.ordered ? "list-decimal space-y-1 pl-5" : "list-disc space-y-1 pl-5"}>{block.lines.map((line, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(line)}</li>)}</Tag>;
        }
        return <p key={index} className="whitespace-pre-wrap leading-7">{block.lines.map((line, lineIndex) => <span key={lineIndex}>{lineIndex > 0 && <br />}{renderInlineMarkdown(line)}</span>)}</p>;
      })}
    </div>
  );
}

export default function Home() {
  const supabase = useMemo(() => url && key ? createClient(url, key) : null, []);
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [docs, setDocs] = useState<Doc[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [versions, setVersions] = useState<Record<string, Version[]>>({});
  const [expandedVersions, setExpandedVersions] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [showAiSettings, setShowAiSettings] = useState(false);
  const [aiSettings, setAiSettings] = useState<AiSettings>({ provider: "groq", model: "llama-3.3-70b-versatile", configured: false });
  const [aiProvider, setAiProvider] = useState<AiProvider>("groq");
  const [aiModel, setAiModel] = useState("llama-3.3-70b-versatile");
  const [aiKey, setAiKey] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [availableModels, setAvailableModels] = useState<Array<{ value: string; label: string }>>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const [puzzleIndex, setPuzzleIndex] = useState<0 | 1 | 2>(0);
  const [puzzleChoice, setPuzzleChoice] = useState<number | null>(null);
  const [jigsawTiles, setJigsawTiles] = useState<number[]>([2, 0, 1, 3, 4, 5, 6, 7, 8]);
  const [jigsawSelected, setJigsawSelected] = useState<number | null>(null);
  const [jigsawMoves, setJigsawMoves] = useState(0);
  const [jigsawSolved, setJigsawSolved] = useState(false);
  const jigsawArt = [
    ["☁️", "🌤️", "☁️", "🌿", "🌞", "🌿", "🌲", "⛰️", "🌲"],
    ["🌊", "🌊", "🐚", "🌊", "🏝️", "🌊", "🐠", "🌊", "🪸"],
    ["🌌", "✨", "🌙", "🏔️", "❄️", "🏔️", "🌲", "❄️", "🌲"]
  ] as const;
  const jigsawColors = ["#c4b5fd", "#f9a8d4", "#93c5fd", "#a7f3d0", "#fde68a", "#fda4af", "#67e8f9", "#c4b5fd", "#86efac"] as const;
  const shuffleJigsaw = () => {
    const next = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [next[i], next[j]] = [next[j]!, next[i]!];
    }
    if (next.every((tile, index) => tile === index)) [next[0], next[1]] = [next[1]!, next[0]!];
    setJigsawTiles(next);
    setJigsawSelected(null);
    setJigsawMoves(0);
    setJigsawSolved(false);
  };
  const selectJigsawTile = (index: number) => {
    if (jigsawSolved) return;
    if (jigsawSelected === null) { setJigsawSelected(index); return; }
    if (jigsawSelected === index) { setJigsawSelected(null); return; }
    const next = [...jigsawTiles];
    [next[jigsawSelected], next[index]] = [next[index]!, next[jigsawSelected]!];
    setJigsawTiles(next);
    setJigsawMoves((moves) => moves + 1);
    setJigsawSelected(null);
    setJigsawSolved(next.every((tile, position) => tile === position));
  };
  const puzzles = [{ prompt: "What comes next?", sequence: "2 · 4 · 8 · 16 · ?", choices: [24,30,32,36], answer: 32, hint: "Each number doubles." }, { prompt: "Find the missing number", sequence: "3 · 6 · 11 · 18 · ?", choices: [25,26,27,28], answer: 27, hint: "Add 3, then 5, then 7, then 9." }, { prompt: "Complete the pattern", sequence: "1 · 1 · 2 · 3 · 5 · ?", choices: [6,7,8,9], answer: 8, hint: "Add the previous two numbers." }] as const;
  const activePuzzle = puzzles[puzzleIndex];
  const isPlatformOwner = user?.email?.toLowerCase() === "indru.01@gmail.com";

  const getToken = useCallback(async () => {
    if (!supabase) throw new Error("Supabase is not configured.");
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (!data.session?.access_token) throw new Error("Your session expired. Please sign in again.");
    return data.session.access_token;
  }, [supabase]);

  const apiRequest = useCallback(async (path: string, init: RequestInit = {}) => {
    const token = await getToken();
    const response = await fetch(`${api}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }
    });
    if (response.status === 204) return null;
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message ?? "The request could not be completed.");
    return payload;
  }, [getToken]);

  const loadDocs = useCallback(async () => {
    const data = await apiRequest("/api/documents");
    const nextDocs = (data?.documents ?? []) as Doc[];
    setDocs(nextDocs);
    setSelected((current) => current.filter((id) => nextDocs.some((doc) => doc.id === id)));
    setVersions((current) => Object.fromEntries(Object.entries(current).filter(([id]) => nextDocs.some((doc) => doc.id === id))));
  }, [apiRequest]);

  const loadVersions = useCallback(async (id: string) => {
    try {
      const data = await apiRequest(`/api/documents/${id}/versions`);
      setVersions((current) => ({ ...current, [id]: data?.versions ?? [] }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load version history.");
    }
  }, [apiRequest]);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => setUser(session?.user ?? null));
    return () => subscription.unsubscribe();
  }, [supabase]);


  useEffect(() => {
    if (!user || user.email?.toLowerCase() !== "indru.01@gmail.com") { setShowAiSettings(false); return; }
    void apiRequest("/api/ai/settings").then((data) => {
      const settings = data?.settings as AiSettings;
      if (settings) { setAiSettings(settings); setAiProvider(settings.provider); setAiModel(settings.model); }
    }).catch((error) => setNotice(error instanceof Error ? error.message : "Could not load AI settings."));
  }, [user, apiRequest]);

  async function refreshAiModels(provider = aiProvider, apiKey = aiKey) {
    setModelsBusy(true);
    try {
      const data = await apiRequest("/api/ai/models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider, apiKey }) });
      const models = (data?.models ?? []) as Array<{ value: string; label: string }>;
      setAvailableModels(models);
      if (models.length) {
        setAiModel((current) => models.some((model) => model.value === current) ? current : (models[0]?.value ?? ""));
        setNotice(`Loaded ${models.length} available models from ${provider}.`);
      } else {
        setAiModel("");
        setNotice("The provider returned no compatible text-generation models for this API key.");
      }
    } catch (error) {
      setAvailableModels([]);
      setAiModel("");
      setNotice(error instanceof Error ? error.message : "Could not load provider models.");
    } finally { setModelsBusy(false); }
  }
  async function saveAiSettings() {
    setAiBusy(true);
    try {
      const data = await apiRequest("/api/ai/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: aiProvider, model: aiModel, apiKey: aiKey }) });
      setAiSettings(data.settings); setAiKey(""); setNotice("Your AI provider is saved securely.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not save AI settings."); }
    finally { setAiBusy(false); }
  }
  async function testAiSettings() {
    setAiBusy(true);
    try { await apiRequest("/api/ai/test", { method: "POST" }); setNotice("AI provider connection successful."); setShowAiSettings(false); }
    catch (error) { setNotice(error instanceof Error ? error.message : "AI connection test failed."); }
    finally { setAiBusy(false); }
  }
  async function removeAiSettings() {
    setAiBusy(true);
    try {
      await apiRequest("/api/ai/settings", { method: "DELETE" });
      setAiSettings({ provider: "groq", model: "llama-3.3-70b-versatile", configured: false });
      setAiProvider("groq"); setAiModel("llama-3.3-70b-versatile"); setAiKey("");
      setNotice("AI provider removed. Evidence-only mode is active.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not remove AI settings."); }
    finally { setAiBusy(false); }
  }

  useEffect(() => {
    if (user) void loadDocs().catch((error) => setNotice(error instanceof Error ? error.message : "Could not load documents."));
    else {
      setDocs([]);
      setSelected([]);
      setVersions({});
      setMessages([]);
    }
  }, [user, loadDocs]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  useEffect(() => {
    if (!user || !docs.some((doc) => doc.pendingVersion || doc.status === "processing")) return;
    const timer = window.setInterval(() => {
      void loadDocs().catch((error) => setNotice(error instanceof Error ? error.message : "Could not refresh document status."));
      if (expandedVersions) void loadVersions(expandedVersions);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [user, docs, expandedVersions, loadDocs, loadVersions]);

  async function auth() {
    if (!supabase) return setNotice("Configure the NEXT_PUBLIC Supabase environment variables.");
    setBusy(true);
    try {
      const result = mode === "signup"
        ? await supabase.auth.signUp({ email, password })
        : await supabase.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (mode === "signup" && !result.data.session) setNotice("Check your email to confirm your account, then sign in.");
      else setUser(result.data.user);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Authentication failed.");
    } finally { setBusy(false); }
  }

  async function sendFile(file: File, id?: string) {
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setNotice("Only PDF files are accepted.");
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setNotice("This PDF is larger than the 25 MB upload limit.");
      return;
    }
    setBusy(true);
    setNotice(id ? "Indexing replacement version…" : "Uploading and indexing PDF…");
    try {
      const form = new FormData();
      form.append("file", file);
      const result = await apiRequest(id ? `/api/documents/${id}/versions` : "/api/documents", { method: "POST", body: form });
      setNotice(id
        ? `Version ${result.version} is queued for indexing. It will become active after processing succeeds.`
        : "Your PDF is safely uploaded and queued for indexing.");
      if (!id && result.document?.id) setSelected((current) => [...new Set([...current, result.document.id])]);
      await loadDocs();
      if (id) await loadVersions(id);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "PDF processing failed.");
    } finally { setBusy(false); }
  }

  async function ask() {
    const value = question.trim();
    if (!value || busy) return;
    if (!selected.length) {
      setNotice("Select at least one document before asking a question.");
      return;
    }
    setQuestion("");
    setMessages((current) => [...current, { role: "user", content: value }]);
    setBusy(true);
    try {
      const data = await apiRequest("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: value, documentIds: selected })
      });
      setMessages((current) => [...current, {
        role: "assistant", content: data.answer, citations: data.citations,
        insufficientEvidence: data.insufficientEvidence
      }]);
    } catch (error) {
      setMessages((current) => [...current, { role: "assistant", content: error instanceof Error ? error.message : "Request failed." }]);
    } finally { setBusy(false); }
  }

  async function retryVersion(documentId: string, version: number) {
    setBusy(true);
    try {
      await apiRequest(`/api/documents/${documentId}/versions/${version}/retry`, { method: "POST" });
      setNotice(`Version ${version} has been queued for reprocessing.`);
      await loadDocs();
      await loadVersions(documentId);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Retry failed.");
    } finally { setBusy(false); }
  }

  async function downloadActive(id: string) {
    try {
      const data = await apiRequest(`/api/documents/${id}/download`);
      const anchor = window.document.createElement("a");
      anchor.href = data.signedUrl;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.click();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Download failed.");
    }
  }

  async function remove(id: string) {
    if (!window.confirm("Permanently delete this document and every stored version?")) return;
    setBusy(true);
    try {
      await apiRequest(`/api/documents/${id}`, { method: "DELETE" });
      await loadDocs();
      setNotice("Document and indexed content deleted.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Delete failed.");
    } finally { setBusy(false); }
  }

  if (!user) return (
    <main className="grid min-h-screen place-items-center p-6">
      <section className="w-full max-w-md rounded-3xl border bg-white p-8 shadow-xl">
        <div className="font-semibold">ViralLens</div>
        <h1 className="mt-8 text-3xl font-semibold">{mode === "signin" ? "Welcome back" : "Create your account"}</h1>
        <p className="mt-2 text-sm text-black/50">Private document intelligence. Evidence you can verify.</p>
        <form className="mt-8 space-y-4" onSubmit={(event) => { event.preventDefault(); void auth(); }}>
          <label className="block text-xs font-medium">Email
            <input className="mt-2 w-full rounded-xl border p-3 text-sm" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
          <label className="block text-xs font-medium">Password
            <input className="mt-2 w-full rounded-xl border p-3 text-sm" type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <button disabled={busy} className="w-full rounded-xl bg-ink p-3 text-sm text-white disabled:opacity-50">{busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}</button>
        </form>
        <button className="mt-5 text-sm text-accent" onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>{mode === "signin" ? "New here? Create an account" : "Already registered? Sign in"}</button>
        {notice && <p role="status" className="mt-4 text-sm text-rose-600">{notice}</p>}
      </section>
    </main>
  );

  return (
    <main className="min-h-screen app-shell">
      <header className="app-header flex items-center justify-between border-b px-6 py-4">
        <strong className="brand-mark"><span className="brand-orb">V</span> ViralLens</strong>
        <div className="flex items-center gap-4 text-xs text-black/50">
          <span>{user.email}</span>
          {isPlatformOwner && <button className="settings-trigger rounded-lg border px-3 py-2" onClick={() => setShowAiSettings((value) => !value)}>{aiSettings.configured ? "✦ Platform AI · Settings" : "✦ Configure Platform AI"}</button>}
          <button className="rounded-lg border px-3 py-2" onClick={() => void supabase?.auth.signOut()}>Sign out</button>
        </div>
      </header>

      {isPlatformOwner && showAiSettings && <section className="settings-panel mx-auto mt-5 max-w-7xl rounded-2xl border p-5">
        <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">Platform AI engine</h2><p className="mt-1 text-xs text-black/50">Configure the shared ViralLens AI engine. All users use this centrally managed provider; credentials remain server-side and encrypted.</p></div><span className={aiSettings.configured ? "rounded-full bg-emerald-50 px-3 py-1 text-xs text-emerald-700" : "rounded-full bg-amber-50 px-3 py-1 text-xs text-amber-700"}>{aiSettings.configured ? "Connected" : "Evidence-only mode"}</span></div>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <label className="text-xs font-medium">Provider<select className="mt-2 w-full rounded-xl border p-3 text-sm" value={aiProvider} onChange={(event) => { const value = event.target.value as AiProvider; setAiProvider(value); setAiModel(""); setAvailableModels([]); }}>{/* provider options */}<option value="groq">Groq</option><option value="openai">OpenAI</option><option value="gemini">Google Gemini</option><option value="anthropic">Anthropic Claude</option></select></label>
          <label className="text-xs font-medium">Available model<select className="mt-2 w-full rounded-xl border p-3 text-sm" value={aiModel} onChange={(event) => setAiModel(event.target.value)} disabled={!availableModels.length || modelsBusy}><option value="">{modelsBusy ? "Loading models…" : "Refresh models to load options"}</option>{availableModels.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <label className="text-xs font-medium">API key<input className="mt-2 w-full rounded-xl border p-3 text-sm" type="password" autoComplete="new-password" placeholder="Platform provider API key" value={aiKey} onChange={(event) => setAiKey(event.target.value)} /></label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2"><button disabled={modelsBusy || (!aiKey.trim() && !aiSettings.configured)} onClick={() => void refreshAiModels()} className="rounded-xl border px-4 py-2 text-sm disabled:opacity-40">{modelsBusy ? "Loading models…" : "Refresh available models"}</button><button disabled={aiBusy || !aiModel || (!aiKey.trim() && (!aiSettings.configured || aiSettings.provider !== aiProvider))} onClick={() => void saveAiSettings()} className="rounded-xl bg-ink px-4 py-2 text-sm text-white disabled:opacity-40">{aiBusy ? "Please wait…" : "Save provider"}</button><button disabled={aiBusy || !aiSettings.configured} onClick={() => void testAiSettings()} className="rounded-xl border px-4 py-2 text-sm disabled:opacity-40">Test connection</button><button disabled={aiBusy || !aiSettings.configured} onClick={() => void removeAiSettings()} className="rounded-xl border px-4 py-2 text-sm text-rose-600 disabled:opacity-40">Remove key</button></div>
        <p className="mt-3 text-[11px] text-black/45">Models are fetched from the selected provider. The encrypted platform key is used by ViralLens for every user.</p>
      </section>}
      <div className="mx-auto grid max-w-[1600px] gap-5 p-5 xl:grid-cols-[300px_minmax(520px,1fr)_280px] lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="workspace-panel rounded-2xl border p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Your documents</h2>
            <span className="text-xs text-black/40">{docs.length}</span>
          </div>
          <label className="mt-5 flex cursor-pointer justify-center rounded-xl border-2 border-dashed p-5 text-sm hover:bg-stone-50">
            ＋ Upload PDF
            <input className="hidden" type="file" accept="application/pdf,.pdf" disabled={busy} onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void sendFile(file);
              event.currentTarget.value = "";
            }} />
          </label>
          <p className="mt-2 text-[11px] text-black/40">PDF · max 25 MB · searchable text required</p>
          <div className="mt-4 flex gap-3 text-xs">
            <button className="text-accent" onClick={() => setSelected(docs.map((doc) => doc.id))}>Select all</button>
            <button className="text-accent" onClick={() => setSelected([])}>Clear selection</button>
            <button className="ml-auto text-black/50" onClick={() => void loadDocs()}>Refresh</button>
          </div>
          <div className="mt-4 space-y-2">
            {docs.map((doc) => (
              <div key={doc.id} className="rounded-xl border p-3">
                <div className="flex items-center gap-2">
                  <input aria-label={`Select ${doc.name}`} type="checkbox" checked={selected.includes(doc.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, doc.id] : current.filter((id) => id !== doc.id))} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{doc.name}</p>
                    <p className="mt-1 text-[10px] text-black/40">{doc.pendingVersion ? `Indexing v${(doc.active_version ?? 0) + 1}` : doc.status} · active v{doc.active_version ?? "—"}</p>
                  </div>
                  <button className="text-xs text-accent" disabled={busy || !doc.active_version} onClick={() => void downloadActive(doc.id)}>Download</button>
                  <button className="text-xs text-rose-600" disabled={busy} onClick={() => void remove(doc.id)}>Delete</button>
                </div>
                <div className="mt-3 flex items-center gap-4 text-xs">
                  <label className="cursor-pointer text-accent">Upload new version
                    <input className="hidden" type="file" accept="application/pdf,.pdf" disabled={busy} onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void sendFile(file, doc.id);
                      event.currentTarget.value = "";
                    }} />
                  </label>
                  <button className="text-black/50" onClick={() => {
                    const next = expandedVersions === doc.id ? null : doc.id;
                    setExpandedVersions(next);
                    if (next && !versions[doc.id]) void loadVersions(doc.id);
                  }}>{expandedVersions === doc.id ? "Hide history" : "Version history"}</button>
                </div>
                {expandedVersions === doc.id && (
                  <div className="mt-3 border-t pt-3">
                    {(versions[doc.id] ?? []).length ? (versions[doc.id] ?? []).map((version) => (
                      <div key={version.id} className="flex justify-between py-2 text-[11px]">
                        <span>Version {version.version} · {version.page_count ?? "?"} pages</span>
                        <span className={version.version === doc.active_version ? "font-semibold text-emerald-700" : "text-black/45"}>{version.version === doc.active_version ? "Active" : version.status}</span>
                        {version.extraction_warning && <p className="basis-full text-[10px] text-amber-700">{version.extraction_warning}</p>}
                        {version.lastError && <p className="basis-full text-[10px] text-rose-700">Processing failed: {version.lastError}</p>}
                        {version.status === "failed" && <button disabled={busy} className="basis-full text-left text-[10px] font-medium text-accent" onClick={() => void retryVersion(doc.id, version.version)}>Retry indexing</button>}
                      </div>
                    )) : <p className="text-[11px] text-black/40">No version history available.</p>}
                  </div>
                )}
              </div>
            ))}
            {!docs.length && <p className="py-5 text-center text-xs text-black/40">No documents yet. Upload a PDF to begin.</p>}
          </div>
        </aside>
        <section className="chat-panel flex h-[calc(100vh-112px)] min-h-[560px] flex-col rounded-2xl border">
          <div className="chat-heading border-b p-5">
            <div className="flex items-center gap-3"><span className="chat-orb">✦</span><div><h1 className="font-semibold">Your document copilot</h1><p className="mt-1 text-xs text-black/55">Ask naturally. Explore ideas. Every document answer stays grounded in your sources.</p></div></div>
          </div>
          <div className="chat-stream min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">
            {!messages.length && <div className="grid min-h-[45vh] place-items-center text-center">
              <div><div className="text-3xl">⌕</div><h2 className="mt-3 font-medium">What would you like to understand?</h2><p className="mt-2 text-sm text-black/45">Select documents and ask a question about their contents.</p></div>
            </div>}
            {messages.map((message, index) => (
              <article key={index} className={message.role === "user" ? "ml-auto max-w-[85%] rounded-2xl bg-ink p-4 text-sm text-white" : "max-w-[90%] rounded-2xl bg-stone-50 p-4 text-sm"}>
                {message.role === "assistant" && <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-black/35">ViralLens</p>}
                <MarkdownAnswer content={message.content} />
                {message.insufficientEvidence && <p className="mt-3 text-xs text-amber-700">Insufficient evidence in selected sources.</p>}
                {!!message.citations?.length && <div className="mt-4 border-t pt-3">
                  <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-black/40">Sources</p>
                  {message.citations.map((citation) => (
                    <details key={citation.chunkId} className="mb-2 rounded-lg border bg-white p-3">
                      <summary className="cursor-pointer text-xs font-medium">{citation.documentName} · Page {citation.page} · v{citation.version}</summary>
                      <p className="mt-2 text-xs leading-5 text-black/60">{citation.excerpt}</p>
                    </details>
                  ))}
                </div>}
              </article>
            ))}
            {busy && <div className="assistant-thinking max-w-[90%] rounded-2xl p-4"><div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-black/40">ViralLens is thinking</div><div className="flex items-center gap-2"><span className="thinking-dot" /><span className="thinking-dot delay-1" /><span className="thinking-dot delay-2" /><span className="ml-2 text-xs text-black/50">Reading context and composing a grounded answer…</span></div></div>}
            <div ref={chatEndRef} />
          </div>
          <form className="chat-composer border-t p-4" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
            <div className="flex gap-2">
              <input value={question} onChange={(event) => setQuestion(event.target.value)} disabled={busy || !docs.length} placeholder={docs.length ? "Ask anything about your documents…" : "Upload a document to start"} className="chat-input min-w-0 flex-1 rounded-xl border px-4 py-3 text-sm" />
              <button disabled={busy || !question.trim() || !selected.length} className="ask-button rounded-xl px-5 text-sm text-white disabled:opacity-40">{busy ? "Thinking…" : "Ask ✦"}</button>
            </div>
          </form>
        </section>
        <aside className="brain-games hidden space-y-4 xl:block">
          <div className="game-hero overflow-hidden rounded-2xl p-5 text-white">
            <div className="text-xs font-semibold uppercase tracking-[.2em] text-white/75">Mind playground</div>
            <div className="mt-3 text-3xl">🧩 ✨</div>
            <h2 className="mt-3 text-lg font-semibold">A little brain break?</h2>
            <p className="mt-1 text-xs leading-5 text-white/80">Quick puzzles to stretch your pattern recognition while you explore your documents.</p>
          </div>
          <div className="game-card rounded-2xl border p-4">
            <div className="flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wider text-violet-700">Daily IQ spark</span><span className="text-lg">🔮</span></div>
            <h3 className="mt-3 font-semibold">{activePuzzle.prompt}</h3>
            <p className="mt-2 rounded-xl bg-gradient-to-r from-violet-50 via-fuchsia-50 to-sky-50 p-3 text-center text-lg font-semibold tracking-widest text-violet-950">{activePuzzle.sequence}</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {activePuzzle.choices.map((choice) => <button key={choice} onClick={() => setPuzzleChoice(choice)} className={"game-choice rounded-xl border px-3 py-2 text-sm font-semibold " + (puzzleChoice === choice ? (choice === activePuzzle.answer ? "correct" : "incorrect") : "")}>{choice}</button>)}
            </div>
            {puzzleChoice !== null && <p className={"mt-3 rounded-lg p-2 text-xs leading-5 " + (puzzleChoice === activePuzzle.answer ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800")}>{puzzleChoice === activePuzzle.answer ? "Brilliant! That's correct. 🎉" : "Not quite — have another look."} {activePuzzle.hint}</p>}
            <button onClick={() => { setPuzzleIndex((current) => ((current + 1) % puzzles.length) as 0 | 1 | 2); setPuzzleChoice(null); }} className="game-next mt-4 w-full rounded-xl px-3 py-2 text-sm font-semibold text-white">Next puzzle →</button>
          </div>
          <div className="game-card jigsaw-card rounded-2xl border p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-sky-700">Jigsaw studio</span>
              <span className="text-lg">🧩</span>
            </div>
            <h3 className="mt-3 font-semibold">Piece it together</h3>
            <p className="mt-1 text-xs leading-5 text-black/50">Tap one tile, then another to swap them. Rebuild the picture!</p>
            <div className="mt-3 flex items-center justify-between text-[11px] text-black/50">
              <span>{jigsawMoves} moves</span><span>{jigsawSolved ? "Picture complete!" : "3 × 3 picture puzzle"}</span>
            </div>
            <div className="jigsaw-board mt-2 grid grid-cols-3 gap-1.5" aria-label="Interactive 3 by 3 jigsaw puzzle">
              {jigsawTiles.map((tile, position) => <button key={position} type="button" aria-label={"Puzzle tile " + (position + 1)} aria-pressed={jigsawSelected === position} onClick={() => selectJigsawTile(position)} className={"jigsaw-tile relative flex aspect-square items-center justify-center overflow-hidden rounded-xl text-2xl sm:text-3xl " + (jigsawSelected === position ? "jigsaw-selected" : "")} style={{ background: "linear-gradient(145deg," + jigsawColors[tile] + ",#ffffff)" }}>
                <span className="drop-shadow-sm">{jigsawArt[0][tile]}</span>
                <span className="absolute bottom-1 right-1 rounded-md bg-white/65 px-1 text-[9px] font-bold text-slate-600">{tile + 1}</span>
              </button>)}
            </div>
            {jigsawSolved && <p className="mt-3 rounded-xl bg-emerald-50 p-2 text-xs font-semibold text-emerald-700">Amazing! You rebuilt the picture in {jigsawMoves} moves. 🎉</p>}
            <button type="button" onClick={shuffleJigsaw} className="game-next mt-3 w-full rounded-xl px-3 py-2 text-sm font-semibold text-white">Shuffle puzzle ↻</button>
          </div>
          <div className="game-card rounded-2xl border p-4">
            <div className="flex items-center gap-2"><span className="text-xl">🎨</span><span className="text-xs font-semibold uppercase tracking-wider text-fuchsia-700">Focus reset</span></div>
            <p className="mt-2 text-sm font-medium">Give your mind a 20-second reset.</p>
            <p className="mt-1 text-xs leading-5 text-black/50">Look away from the screen, take a slow breath, then come back with fresh eyes.</p>
            <div className="mt-3 flex gap-1"><span className="h-2 flex-1 rounded-full bg-violet-300"/><span className="h-2 flex-1 rounded-full bg-fuchsia-300"/><span className="h-2 flex-1 rounded-full bg-sky-300"/><span className="h-2 flex-1 rounded-full bg-amber-300"/></div>
          </div>
        </aside>
      </div>
      {notice && <div role="status" className="fixed bottom-4 left-1/2 max-w-[90vw] -translate-x-1/2 rounded-xl bg-ink px-4 py-3 text-sm text-white shadow-xl">
        {notice}<button className="ml-4 text-white/60" onClick={() => setNotice("")}>×</button>
      </div>}
    </main>
  );
}
