// SPDX-FileCopyrightText: 2026 Dirk Wahrheit
// SPDX-License-Identifier: Apache-2.0
//
// The bus bridge's filters as a table: every PGN either side has carried
// since boot, with its canboat name, plus the ones already listed, and a box
// to tick per row. Saving writes the same "bridge" settings the Config page
// shows as text, so either page can edit them.
import { useEffect, useMemo, useState } from "preact/hooks";
import { errText, get, put, type ConfigDoc, type PutResult } from "../../espos/ui/src/api";
import { Badge, Msg, Row } from "../../espos/ui/src/app";
import names from "./pgn-names.json";

const NAMES = names as Record<string, string>;

/** espos_n2k's kNetworkManagementPgns: these cross whatever the filter says. */
const ALWAYS = new Set([59392, 59904, 60160, 60416, 60928, 65240, 126208, 126464, 126993, 126996, 126998]);

/** BridgeFilter::kMaxPgns, and the settings' maxLength. */
const MAX_PGNS = 64;
const MAX_TEXT = 512;

type Mode = "pass_all" | "allow" | "block";
type DirKey = "a_to_b" | "b_to_a";

interface DirStatus { mode: Mode; pgns: number; sources: number; forwarded: number; filtered: number; dropped: number }
interface BusStatus { running: boolean; frames: number; errors: number; bus_off: number }
interface BridgeStatus { running: boolean; bus_b: BusStatus | null; a_to_b?: DirStatus; b_to_a?: DirStatus }
/** [pgn, frames, filtered, last source, age ms] */
type SeenRow = [number, number, number, number, number];
interface SeenDir { overflow: number; pgns: SeenRow[] }
type SeenDoc = Record<DirKey, SeenDir | null>;

interface Draft { mode: Mode; pgns: number[]; sources: string }

const DIRS: { key: DirKey; title: string; from: string }[] = [
  { key: "a_to_b", title: "NMEA 2000 → second bus", from: "NMEA 2000" },
  { key: "b_to_a", title: "Second bus → NMEA 2000", from: "second bus" },
];

const MODE_HELP: Record<Mode, string> = {
  pass_all: "Every frame crosses. Pick allow or block to filter.",
  allow: "Only the ticked PGNs cross (from the sources below, if any), plus network management.",
  block: "Everything crosses except the ticked PGNs (from the sources below, if any).",
};

const nameOf = (pgn: number) => NAMES[String(pgn)] ?? "";

function parsePgns(text: unknown): number[] {
  if (typeof text !== "string") return [];
  return [...new Set(text.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 0))];
}

function draftOf(cfg: Record<string, unknown>, key: DirKey): Draft {
  const mode = cfg[`${key}_mode`];
  return {
    mode: mode === "allow" || mode === "block" ? mode : "pass_all",
    pgns: parsePgns(cfg[`${key}_pgns`]),
    sources: typeof cfg[`${key}_sources`] === "string" ? (cfg[`${key}_sources`] as string) : "",
  };
}

const same = (a: Draft, b: Draft) =>
  a.mode === b.mode && a.sources.trim() === b.sources.trim() &&
  a.pgns.length === b.pgns.length && [...a.pgns].sort().join() === [...b.pgns].sort().join();

function fmtAge(ms: number): string {
  if (ms < 2000) return "now";
  const s = Math.round(ms / 1000);
  if (s < 120) return `${s} s ago`;
  if (s < 7200) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** A typed entry: "127245", or a line picked from the list ("127245 Rudder"). */
function pgnFromInput(text: string): number | null {
  const m = /^\s*(\d{1,6})(?:\s+(.*?))?\s*$/.exec(text);
  if (m?.[1]) {
    // A number alone, or the list's line for that number; "127245.5" or a
    // number with another PGN's name is not a choice to guess at.
    const name = m[2];
    if (name === undefined || name.toLowerCase() === nameOf(Number(m[1])).toLowerCase()) return Number(m[1]);
    return null;
  }
  const t = text.trim().toLowerCase();
  if (!t) return null;
  // Some names are shared (proprietary PGNs of the same makers); a name that
  // fits more than one number is not a choice the page can make.
  const hits = Object.entries(NAMES).filter(([, n]) => n.toLowerCase() === t);
  return hits.length === 1 && hits[0] ? Number(hits[0][0]) : null;
}

/** BridgeFilter::add_pgn's rule: a PDU1 PGN never has a destination byte. */
function validPgn(pgn: number): boolean {
  if (pgn > 0x3ffff) return false;
  return ((pgn >> 8) & 0xff) >= 240 || (pgn & 0xff) === 0;
}

export function BridgePage() {
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [seen, setSeen] = useState<SeenDoc | null>(null);
  const [saved, setSaved] = useState<Record<DirKey, Draft> | null>(null);
  const [drafts, setDrafts] = useState<Record<DirKey, Draft> | null>(null);
  const [msg, setMsg] = useState("");
  const [pollErr, setPollErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);

  /** Reads the stored settings. `only` refreshes one direction's draft and
   * keeps the other's unsaved edits. */
  const loadConfig = (only?: DirKey) =>
    get<ConfigDoc>("/config?ns=bridge").then((d) => {
      const c = d["bridge"] ?? {};
      const s = { a_to_b: draftOf(c, "a_to_b"), b_to_a: draftOf(c, "b_to_a") };
      setSaved(s);
      setDrafts((cur) => (only && cur ? { ...cur, [only]: s[only] } : s));
    }, (e: unknown) => setMsg(errText(e)));

  useEffect(() => {
    void loadConfig();
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Chained, not an interval: a slow device never has two polls in flight.
    const poll = async () => {
      try {
        const [st, sn] = await Promise.all([get<BridgeStatus>("/bridge"), get<SeenDoc>("/bridge/pgns")]);
        if (stop) return;
        setStatus(st);
        setSeen(sn);
        setPollErr("");
      } catch (e) {
        if (!stop) setPollErr(errText(e));
      }
      if (!stop) timer = setTimeout(() => void poll(), 3000);
    };
    void poll();
    return () => { stop = true; clearTimeout(timer); };
  }, []);

  const edit = (key: DirKey, patch: Partial<Draft>) =>
    setDrafts((d) => (d ? { ...d, [key]: { ...d[key], ...patch } } : d));

  async function save(key: DirKey) {
    if (!drafts) return;
    const d = drafts[key];
    setBusy(true); setMsg(""); setOk("");
    try {
      const pgns = [...d.pgns].sort((a, b) => a - b).join(", ");
      if (pgns.length > MAX_TEXT) throw new Error(`The PGN list is longer than ${MAX_TEXT} characters.`);
      const r = await put<PutResult>("/config", {
        bridge: { [`${key}_mode`]: d.mode, [`${key}_pgns`]: pgns, [`${key}_sources`]: d.sources.trim() },
      });
      await loadConfig(key);
      setOk(r.changed.length ? "Saved. The filter applies now; no restart needed." : "No change.");
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const bus = status?.bus_b;
  return (
    <>
      <h1>Bridge</h1>
      <Msg text={msg} />
      <Msg text={pollErr} />
      <Msg text={ok} kind="ok" />
      {status && !status.running && (
        <Msg kind="warn" text="The bridge is switched on but not running. The log says why (pins, bitrate, the second transceiver); the settings are under Config → Bus bridge." />
      )}
      {bus && (
        <section class="card">
          <h2>Second bus <Badge kind={bus.running ? "ok" : "bad"}>{bus.running ? "running" : "stopped"}</Badge></h2>
          <Row k="Frames">{bus.frames}</Row>
          <Row k="Errors">{bus.errors}{bus.bus_off ? <span class="muted"> · bus off {bus.bus_off}×</span> : null}</Row>
        </section>
      )}
      {drafts && saved && DIRS.map((dir) => (
        <Direction
          key={dir.key}
          dir={dir}
          draft={drafts[dir.key]}
          savedPgns={saved[dir.key].pgns}
          dirty={!same(drafts[dir.key], saved[dir.key])}
          counters={status?.[dir.key]}
          seen={seen?.[dir.key] ?? null}
          busy={busy}
          onEdit={(p) => edit(dir.key, p)}
          onSave={() => void save(dir.key)}
          onReset={() => setDrafts((d) => (d ? { ...d, [dir.key]: saved[dir.key] } : d))}
        />
      ))}
      <datalist id="pgn-names">
        {Object.entries(NAMES).map(([pgn, n]) => <option key={pgn} value={`${pgn} ${n}`} />)}
      </datalist>
    </>
  );
}

interface DirectionProps {
  dir: { key: DirKey; title: string; from: string };
  draft: Draft;
  savedPgns: number[];
  dirty: boolean;
  counters: DirStatus | undefined;
  seen: SeenDir | null;
  busy: boolean;
  onEdit: (patch: Partial<Draft>) => void;
  onSave: () => void;
  onReset: () => void;
}

function Direction({ dir, draft, savedPgns, dirty, counters, seen, busy, onEdit, onSave, onReset }: DirectionProps) {
  const [add, setAdd] = useState("");
  const [addErr, setAddErr] = useState("");

  // Seen PGNs, then listed ones the bus has not carried (yet), so a list can
  // be prepared before the device is fitted. Each part by number: an order
  // by traffic would move rows under the cursor between two polls. A listed
  // PGN stays until the next save even when unticked, so a slip can be undone.
  const rows = useMemo(() => {
    const bySeen = new Map((seen?.pgns ?? []).map((r) => [r[0], r]));
    const listed = [...new Set([...savedPgns, ...draft.pgns])].filter((p) => !bySeen.has(p));
    const byNumber = (a: number, b: number) => a - b;
    return [
      ...[...bySeen.keys()].sort(byNumber).map((pgn) => ({ pgn, row: bySeen.get(pgn) ?? null })),
      ...listed.sort(byNumber).map((pgn) => ({ pgn, row: null as SeenRow | null })),
    ];
  }, [seen, savedPgns, draft.pgns]);

  const filtering = draft.mode !== "pass_all";
  // Edits wait for a save in flight, whose reload would overwrite them.
  const locked = !filtering || busy;
  const tick = draft.mode === "block" ? "Block" : "Pass";
  const toggle = (pgn: number, on: boolean) =>
    onEdit({ pgns: on ? [...draft.pgns, pgn] : draft.pgns.filter((p) => p !== pgn) });

  function addPgn() {
    const pgn = pgnFromInput(add);
    if (pgn === null || !validPgn(pgn)) { setAddErr("Not one PGN. Type its number, or pick a line from the list."); return; }
    if (ALWAYS.has(pgn)) { setAddErr(`${pgn} is network management and always crosses.`); return; }
    if (!draft.pgns.includes(pgn)) {
      if (draft.pgns.length >= MAX_PGNS) { setAddErr(`A direction holds at most ${MAX_PGNS} PGNs.`); return; }
      onEdit({ pgns: [...draft.pgns, pgn] });
    }
    setAdd(""); setAddErr("");
  }

  return (
    <section class="card" style="margin-top:1rem">
      <h2>{dir.title} {dirty && <Badge kind="warn">not saved</Badge>}</h2>
      {counters && (
        <p class="small muted">
          {counters.forwarded} forwarded · {counters.filtered} filtered · {counters.dropped} dropped
        </p>
      )}
      <div class="row">
        <label>Mode{" "}
          <select value={draft.mode} disabled={busy} onChange={(e) => onEdit({ mode: (e.target as HTMLSelectElement).value as Mode })}>
            <option value="pass_all">pass all</option>
            <option value="allow">allow listed</option>
            <option value="block">block listed</option>
          </select>
        </label>
        <span class="small muted">{MODE_HELP[draft.mode]}</span>
      </div>
      {filtering && draft.pgns.length === 0 && draft.sources.trim() !== "" && (
        // BridgeFilter: an empty PGN list matches every PGN once the source
        // list names something.
        <Msg kind="warn" text={draft.mode === "allow"
          ? "No PGN ticked, so every PGN from the listed sources crosses."
          : "No PGN ticked, so every PGN from the listed sources is blocked (network management still crosses)."} />
      )}

      <table style="margin-top:.75rem">
        <thead>
          <tr>
            <th>{tick}</th><th>PGN</th><th>Name</th><th>Frames</th><th>Filtered</th><th>Source</th><th>Last</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={7} class="muted">Nothing from the {dir.from} yet.</td></tr>
          )}
          {rows.map(({ pgn, row }) => {
            const always = ALWAYS.has(pgn);
            return (
              <tr key={pgn}>
                <td>
                  {always ? <Badge kind="muted">always</Badge> : (
                    <input
                      type="checkbox"
                      aria-label={`${tick} ${pgn}`}
                      checked={draft.pgns.includes(pgn)}
                      disabled={locked || (!draft.pgns.includes(pgn) && draft.pgns.length >= MAX_PGNS)}
                      onChange={(e) => toggle(pgn, (e.target as HTMLInputElement).checked)}
                    />
                  )}
                </td>
                <td class="mono">{pgn}</td>
                <td>{nameOf(pgn) || <span class="muted">unknown</span>}</td>
                <td>{row ? row[1] : <span class="muted">–</span>}</td>
                <td>{row ? row[2] : <span class="muted">–</span>}</td>
                <td>{row ? row[3] : <span class="muted">–</span>}</td>
                <td class="small">{row ? fmtAge(row[4]) : <span class="muted">not seen</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {seen && seen.overflow > 0 && (
        <p class="small muted">{seen.overflow} frames of further PGNs are not in the table, which holds 96.</p>
      )}

      <div class="row" style="margin-top:.75rem">
        <input
          type="text"
          list="pgn-names"
          placeholder="Add a PGN: number or name"
          value={add}
          disabled={locked}
          onInput={(e) => setAdd((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => { if (e.key === "Enter") addPgn(); }}
          style="flex:1;min-width:12rem"
        />
        <button disabled={locked || !add.trim()} onClick={addPgn}>Add</button>
      </div>
      <Msg text={addErr} kind="warn" />

      <div class="row" style="margin-top:.75rem">
        <label>Sources{" "}
          <input
            type="text"
            inputMode="numeric"
            placeholder="all"
            value={draft.sources}
            disabled={locked}
            onInput={(e) => onEdit({ sources: (e.target as HTMLInputElement).value })}
          />
        </label>
        <span class="small muted">Addresses 0 to 253 the list applies to; empty means every source.</span>
      </div>

      <div class="row spread" style="margin-top:1rem">
        <span class="small muted">{draft.pgns.length} of {MAX_PGNS} PGNs listed</span>
        <div class="row">
          <button disabled={busy || !dirty} onClick={onReset}>Undo</button>
          <button class="primary" disabled={busy || !dirty} onClick={onSave}>Save</button>
        </div>
      </div>
    </section>
  );
}
