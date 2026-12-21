import { useEffect, useState, type FormEvent } from "react";
import { Copy, KeyRound, ShieldCheck, Trash2 } from "lucide-react";
import { ALLERGENS, CITIES, DIETS, type City, type Diet } from "@twiggy/contracts";
import { api, formatINR, type McpTokenInfo, type UserProfile } from "../lib/api";

export function ProfilePage({
  profile,
  onProfileUpdated
}: {
  profile: UserProfile;
  onProfileUpdated: (next: UserProfile) => void;
}) {
  const [diet, setDiet] = useState<Diet>(profile.diet);
  const [allergens, setAllergens] = useState<string[]>(profile.allergens);
  const [budget, setBudget] = useState(profile.default_budget);
  const [memoryOptIn, setMemoryOptIn] = useState(profile.memory_opt_in);
  const [newCity, setNewCity] = useState<City>(profile.address.city);
  const [newAddrLine, setNewAddrLine] = useState(profile.address.address_line);
  const [tokens, setTokens] = useState<McpTokenInfo[]>([]);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [tokenLabel, setTokenLabel] = useState("MCP Inspector");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDiet(profile.diet);
    setAllergens(profile.allergens);
    setBudget(profile.default_budget);
    setMemoryOptIn(profile.memory_opt_in);
    setNewCity(profile.address.city);
    setNewAddrLine(profile.address.address_line);
  }, [profile]);

  useEffect(() => {
    api
      .listMcpTokens()
      .then(setTokens)
      .catch(() => undefined);
  }, []);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const updated = await api.updateProfile({
        diet,
        allergens,
        default_budget: budget,
        memory_opt_in: memoryOptIn
      });
      onProfileUpdated(updated);
      setMsg("Profile saved (version updated). Any pending checkout previews were invalidated.");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save profile.");
    } finally {
      setBusy(false);
    }
  };

  const saveAddress = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const updated = await api.createAddress({
        label: "Primary",
        city: newCity,
        address_line: newAddrLine,
        make_default: true
      });
      onProfileUpdated(updated);
      setMsg("Delivery address updated. Pending quotes invalidated.");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not update address.");
    } finally {
      setBusy(false);
    }
  };

  const mintMcpToken = async () => {
    setBusy(true);
    setErr(null);
    try {
      const created = await api.createMcpToken(tokenLabel, 24);
      setFreshToken(created.token);
      setTokens(await api.listMcpTokens());
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not create MCP token.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (hashId: string) => {
    await api.revokeMcpToken(hashId);
    setTokens(await api.listMcpTokens());
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#29231E]">
          Profile & safety rules
        </h1>
        <p className="text-xs text-[#6A5D52]">
          Restrictions changed here are immutable during Genie chat. Updating them increments your
          profile version (currently v{profile.version}) and invalidates pending quotes.
        </p>
      </div>

      {msg && (
        <div className="rounded-xl border border-[#B8DEC9] bg-[#E6F4ED] p-3 text-xs text-[#287A56]">
          {msg}
        </div>
      )}
      {err && (
        <div
          role="alert"
          className="rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-3 text-xs text-[#B42318]"
        >
          {err}
        </div>
      )}

      <form
        onSubmit={saveProfile}
        className="space-y-4 rounded-2xl border border-[#E6D7C6] bg-white p-5"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-[#29231E]">
          <ShieldCheck className="h-4 w-4 text-[#287A56]" />
          <span>Dietary & spending constraints</span>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="prof-diet" className="block text-xs font-semibold text-[#29231E]">
              Diet
            </label>
            <select
              id="prof-diet"
              value={diet}
              onChange={(e) => setDiet(e.target.value as Diet)}
              className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2 text-sm"
            >
              {DIETS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="prof-budget" className="block text-xs font-semibold text-[#29231E]">
              Default budget ceiling (INR ₹)
            </label>
            <input
              id="prof-budget"
              type="number"
              min={1}
              max={100000}
              value={budget}
              onChange={(e) => setBudget(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2 text-sm tabular-nums"
            />
          </div>
        </div>

        <div>
          <span className="block text-xs font-semibold text-[#29231E]">Declared allergens</span>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {ALLERGENS.map((a) => {
              const active = allergens.includes(a);
              return (
                <button
                  key={a}
                  type="button"
                  onClick={() =>
                    setAllergens((prev) =>
                      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
                    )
                  }
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    active
                      ? "border-[#B42318] bg-[#FDE8E6] text-[#B42318]"
                      : "border-[#E6D7C6] bg-[#FAF1E6]/60 text-[#29231E]"
                  }`}
                >
                  {active ? `Excluded: ${a}` : a}
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-[#29231E]">
          <input
            type="checkbox"
            checked={memoryOptIn}
            onChange={(e) => setMemoryOptIn(e.target.checked)}
            className="rounded border-[#E6D7C6]"
          />
          <span>
            Remember favorite cuisines from delivered orders (always subject to current
            restrictions)
          </span>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={async () => {
              await api.clearPreferences();
              setMsg("Saved order preference memory cleared.");
            }}
            className="text-xs font-medium text-[#6A5D52] hover:underline"
          >
            Clear saved memory
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-[#C64B2E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#A63D24] disabled:opacity-50"
          >
            Save rules (current cap {formatINR(profile.default_budget_paise)})
          </button>
        </div>
      </form>

      <form
        onSubmit={saveAddress}
        className="space-y-4 rounded-2xl border border-[#E6D7C6] bg-white p-5"
      >
        <h2 className="text-sm font-semibold text-[#29231E]">Delivery city & locality</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="prof-city" className="block text-xs font-semibold text-[#29231E]">
              City
            </label>
            <select
              id="prof-city"
              value={newCity}
              onChange={(e) => setNewCity(e.target.value as City)}
              className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2 text-sm"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="prof-addr" className="block text-xs font-semibold text-[#29231E]">
              Locality label
            </label>
            <input
              id="prof-addr"
              type="text"
              required
              value={newAddrLine}
              onChange={(e) => setNewAddrLine(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2 text-sm"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl border border-[#E6D7C6] bg-[#FAF1E6] px-4 py-2 text-xs font-semibold text-[#29231E] hover:bg-[#EFE1D1]"
        >
          Update delivery location
        </button>
      </form>

      {/* Scoped MCP Bearer Tokens */}
      <div className="space-y-4 rounded-2xl border border-[#E6D7C6] bg-white p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#29231E]">
          <KeyRound className="h-4 w-4 text-[#C64B2E]" />
          <span>External MCP bearer tokens</span>
        </div>
        <p className="text-xs text-[#6A5D52]">
          Create a scoped, expiring token to connect MCP Inspector or an external client directly to{" "}
          <code className="rounded bg-[#FAF1E6] px-1">/mcp</code>. Tokens are shown once and stored
          hashed (SHA-256).
        </p>

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={tokenLabel}
            onChange={(e) => setTokenLabel(e.target.value)}
            placeholder="Token label"
            className="flex-1 rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2 text-xs"
          />
          <button
            type="button"
            disabled={busy}
            onClick={mintMcpToken}
            className="rounded-xl bg-[#29231E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3F362E]"
          >
            Generate token
          </button>
        </div>

        {freshToken && (
          <div className="rounded-xl border border-[#B8DEC9] bg-[#E6F4ED] p-3 text-xs">
            <div className="font-semibold text-[#287A56]">Copy now — shown once:</div>
            <div className="mt-1 flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-white px-2 py-1 text-[11px] text-[#29231E]">
                {freshToken}
              </code>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(freshToken)}
                className="rounded-lg bg-white p-1.5 ring-1 ring-[#B8DEC9]"
                aria-label="Copy token"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <ul className="divide-y divide-[#E6D7C6]/70 text-xs">
          {tokens.map((t) => (
            <li key={t.hash_id} className="flex items-center justify-between py-2.5">
              <div>
                <div className="font-semibold text-[#29231E]">{t.label}</div>
                <div className="text-[11px] text-[#6A5D52]">
                  Scopes: {t.scopes.join(", ")} · Expires {new Date(t.expires_at).toLocaleString()}
                  {t.revoked_at ? " · Revoked" : ""}
                </div>
              </div>
              {!t.revoked_at && (
                <button
                  type="button"
                  onClick={() => revoke(t.hash_id)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[#B42318] hover:bg-[#FDE8E6]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Revoke
                </button>
              )}
            </li>
          ))}
          {tokens.length === 0 && (
            <li className="py-2 text-[#6A5D52]">No external MCP tokens issued yet.</li>
          )}
        </ul>
      </div>
    </div>
  );
}
