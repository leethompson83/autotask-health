"use client";

import { useMemo, useState } from "react";
import { ChangeCategory, RELEASE_NOTES } from "@/lib/releaseNotes";

const CATEGORY_TEXT_STYLE: Record<ChangeCategory, string> = {
  Feature: "text-blue-700",
  Engine: "text-purple-700",
  Infrastructure: "text-slate-700",
  Fix: "text-emerald-700",
};

function fmtReleaseDate(isoDate: string) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function ReleaseNotesSection() {
  const [categoryFilter, setCategoryFilter] = useState<"ALL" | ChangeCategory>("ALL");
  const [search, setSearch] = useState("");

  const filteredReleases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return RELEASE_NOTES.map((rel) => {
      const matchingChanges = rel.changes.filter((c) => {
        const catOk = categoryFilter === "ALL" || c.category === categoryFilter;
        const textOk =
          !q ||
          rel.version.toLowerCase().includes(q) ||
          rel.title.toLowerCase().includes(q) ||
          rel.summary.toLowerCase().includes(q) ||
          c.summary.toLowerCase().includes(q) ||
          (c.detail ?? "").toLowerCase().includes(q);
        return catOk && textOk;
      });
      return { ...rel, changes: matchingChanges };
    }).filter((rel) => rel.changes.length > 0);
  }, [categoryFilter, search]);

  const latest = RELEASE_NOTES[0];

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Release Notes &amp; Changelog</h2>
          <p className="mt-1 text-sm text-slate-600">
            History of dashboard improvements, rule engine threshold updates, sync worker additions, and fixes.
          </p>
        </div>
        <div className="text-xs text-slate-500 tabular-nums">
          Current release: <strong className="font-semibold text-slate-900">{latest.version}</strong> · Updated{" "}
          {fmtReleaseDate(latest.date)} · {RELEASE_NOTES.length} releases
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search release notes, flags, or features..."
          className="w-72 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
        />
        <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-1">
          {(["ALL", "Feature", "Engine", "Infrastructure", "Fix"] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`whitespace-nowrap rounded px-3 py-1 text-xs font-medium transition ${
                categoryFilter === cat
                  ? "bg-blue-600 text-white"
                  : "text-slate-600 hover:bg-white hover:text-slate-900"
              }`}
            >
              {cat === "ALL" ? "All Changes" : cat}
            </button>
          ))}
        </div>
      </div>

      {/* Release Timeline */}
      {filteredReleases.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white px-6 py-12 text-center">
          <p className="text-sm text-slate-600">No release notes match the current filter.</p>
          <button
            type="button"
            onClick={() => {
              setCategoryFilter("ALL");
              setSearch("");
            }}
            className="mt-3 rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {filteredReleases.map((release, idx) => (
            <article
              key={release.version}
              className="rounded-lg border border-slate-200 bg-white p-6"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span className="font-mono font-bold text-slate-900">{release.version}</span>
                    <span aria-hidden="true">·</span>
                    <span>{fmtReleaseDate(release.date)}</span>
                    {idx === 0 && categoryFilter === "ALL" && !search.trim() && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-blue-700">Latest</span>
                      </>
                    )}
                  </div>
                  <h3 className="mt-1 text-base font-bold text-slate-900">{release.title}</h3>
                  <p className="mt-1 text-sm text-slate-600">{release.summary}</p>
                </div>
              </div>

              <ul className="mt-4 divide-y divide-slate-100">
                {release.changes.map((item, i) => (
                  <li key={i} className="grid grid-cols-1 gap-2 py-3 first:pt-0 last:pb-0 sm:grid-cols-12">
                    <div className={`text-xs font-semibold sm:col-span-2 sm:pt-0.5 ${CATEGORY_TEXT_STYLE[item.category]}`}>
                      {item.category}
                    </div>
                    <div className="sm:col-span-10">
                      <div className="text-sm font-medium text-slate-900">{item.summary}</div>
                      {item.detail && (
                        <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{item.detail}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
