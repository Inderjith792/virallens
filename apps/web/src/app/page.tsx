const capabilities = [
  { number: "01", title: "Private by design", detail: "Your workspace is isolated. Your documents are never shared with other accounts." },
  { number: "02", title: "Answers with receipts", detail: "Every response is designed to point back to the page and passage it came from." },
  { number: "03", title: "Versions that stay current", detail: "New uploads are indexed as versions, so stale content can be retired deliberately." }
];

export default function Home() {
  return (
    <main className="min-h-screen">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-6 py-7">
        <a href="/" className="flex items-center gap-3 font-semibold tracking-tight"><span className="grid h-9 w-9 place-items-center rounded-xl bg-ink text-sm text-white">V</span> ViralLens</a>
        <span className="rounded-full border border-black/10 bg-white/70 px-4 py-2 text-xs text-black/60">DOCUMENT INTELLIGENCE</span>
      </header>
      <section className="mx-auto grid max-w-7xl gap-12 px-6 pb-24 pt-16 lg:grid-cols-[1.05fr_.95fr] lg:items-center lg:pt-24">
        <div>
          <p className="mb-6 text-xs font-semibold uppercase tracking-[.22em] text-accent">Your documents. Clear answers.</p>
          <h1 className="max-w-3xl text-5xl font-semibold leading-[1.04] tracking-[-.055em] sm:text-6xl lg:text-7xl">Know what’s inside <span className="text-accent">every document.</span></h1>
          <p className="mt-7 max-w-xl text-lg leading-8 text-black/60">Ask questions across your files and get answers grounded in the original source — with the page references to verify them.</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <a href="#workspace" className="rounded-xl bg-ink px-6 py-3.5 text-sm font-medium text-white shadow-lg shadow-black/10 transition hover:-translate-y-0.5">Explore workspace <span aria-hidden>↗</span></a>
            <span className="flex items-center gap-2 px-3 text-sm text-black/50"><span className="h-2 w-2 rounded-full bg-emerald-500"/> Evidence-first AI</span>
          </div>
          <div className="mt-16 grid max-w-xl grid-cols-3 gap-5 border-t border-black/10 pt-6">
            <div><div className="text-2xl font-semibold">01</div><div className="mt-1 text-xs text-black/45">Upload</div></div>
            <div><div className="text-2xl font-semibold">02</div><div className="mt-1 text-xs text-black/45">Understand</div></div>
            <div><div className="text-2xl font-semibold">03</div><div className="mt-1 text-xs text-black/45">Verify</div></div>
          </div>
        </div>
        <div id="workspace" className="rounded-[2rem] border border-black/10 bg-white p-5 shadow-2xl shadow-black/[.07] sm:p-7">
          <div className="flex items-center justify-between border-b border-black/5 pb-5">
            <div><p className="text-sm font-semibold">Your workspace</p><p className="mt-1 text-xs text-black/40">A considered home for your knowledge</p></div>
            <span className="rounded-full bg-violet-50 px-3 py-1.5 text-[11px] font-medium text-accent">PRIVATE</span>
          </div>
          <div className="mt-6 rounded-2xl border-2 border-dashed border-black/10 bg-[#fbfaf8] px-5 py-9 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-white text-xl shadow-sm">↥</div>
            <p className="mt-4 text-sm font-semibold">Bring your documents into focus</p>
            <p className="mt-2 text-xs text-black/45">PDF documents · Private workspace</p>
            <p className="mt-5 inline-flex rounded-lg bg-ink px-4 py-2.5 text-xs font-medium text-white">Upload documents <span className="ml-2 opacity-60">→</span></p>
            <p className="mt-3 text-[10px] text-black/35">Workspace interface preview — sign-in and upload API are not yet enabled.</p>
          </div>
          <div className="mt-5 space-y-3">
            {["Employment agreement.pdf", "Operations handbook.pdf"].map((name, i) => <div key={name} className="flex items-center gap-3 rounded-xl border border-black/5 px-4 py-3"><span className="grid h-9 w-9 place-items-center rounded-lg bg-rose-50 text-xs text-rose-600">PDF</span><div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{name}</p><p className="mt-1 text-[10px] text-black/40">Example document · {i ? "18" : "42"} pages</p></div><span className="text-[10px] text-black/35">Preview</span></div>)}
          </div>
          <div className="mt-6 rounded-xl bg-[#f7f6f2] p-4"><p className="text-[10px] font-semibold uppercase tracking-widest text-black/35">Ask your documents</p><div className="mt-3 flex items-center justify-between rounded-lg border border-black/5 bg-white px-3 py-3 text-xs text-black/35">What does my agreement say about notice? <span className="text-accent">↗</span></div></div>
        </div>
      </section>
      <section className="border-y border-black/5 bg-white/70">
        <div className="mx-auto grid max-w-7xl gap-8 px-6 py-14 md:grid-cols-3">
          {capabilities.map((item) => <article key={item.number}><p className="text-xs font-semibold text-accent">{item.number}</p><h2 className="mt-4 text-lg font-semibold tracking-tight">{item.title}</h2><p className="mt-2 max-w-xs text-sm leading-6 text-black/55">{item.detail}</p></article>)}
        </div>
      </section>
      <footer className="mx-auto flex max-w-7xl flex-wrap justify-between gap-3 px-6 py-8 text-xs text-black/40"><span>ViralLens © 2026</span><span>Answers you can trace.</span></footer>
    </main>
  );
}
