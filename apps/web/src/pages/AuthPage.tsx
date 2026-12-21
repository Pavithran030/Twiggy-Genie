import { useState, type FormEvent } from "react";
import { CheckCircle2, ShieldCheck, UtensilsCrossed } from "lucide-react";
import { ALLERGENS, CITIES, DIETS, type City, type Diet } from "@twiggy/contracts";
import { api, type UserProfile } from "../lib/api";

export function AuthPage({ onAuthenticated }: { onAuthenticated: (user: UserProfile) => void }) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<City>("Bengaluru");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<string[]>(["peanut"]);
  const [budget, setBudget] = useState(500);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") {
        const res = await api.login({ email, password });
        onAuthenticated(res.user);
      } else {
        const res = await api.signup({
          email,
          password,
          city,
          diet,
          allergens,
          budget
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FFF8F0] px-4 py-8 sm:py-12">
      <div className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-[1.05fr_1fr] lg:items-center">
        {/* Left: product pitch & illustrative safety receipt */}
        <div className="space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#E6D7C6] bg-white px-3 py-1 text-xs font-medium text-[#29231E]">
            <UtensilsCrossed className="h-3.5 w-3.5 text-[#C64B2E]" />
            <span>Twiggy Genie</span>
          </div>

          <div>
            <h1 className="font-display text-4xl font-semibold tracking-tight text-[#29231E] sm:text-5xl">
              From conversation to a constraint-verified meal.
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-[#6A5D52]">
              Order across six Indian cities using natural language. Every diet rule, declared
              allergen, budget ceiling, ETA, and checkout approval is enforced deterministically on
              the server before an order can be placed.
            </p>
          </div>

          {/* Illustrative trust preview */}
          <div className="max-w-md rounded-2xl border border-[#B8DEC9] bg-[#F5FBF8] p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#29231E]">
                <ShieldCheck className="h-5 w-5 text-[#287A56]" />
                <span>Sample safety receipt</span>
              </div>
              <span className="rounded-full bg-[#E6F4ED] px-2 py-0.5 text-[11px] font-medium text-[#287A56]">
                Example
              </span>
            </div>
            <ul className="mt-3 space-y-2 text-xs text-[#29231E]">
              {[
                ["Diet rule", "veg verified in catalog"],
                ["Declared allergens", "peanut excluded (0 matches)"],
                ["Budget limit", "₹272 of ₹299.99 ceiling"],
                ["Simulated ETA", "20 min (12 prep + 8 travel)"],
                ["Checkout consent", "Expiring single-use quote"]
              ].map(([k, v]) => (
                <li key={k} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[#6A5D52]">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#287A56]" />
                    {k}
                  </span>
                  <span className="font-medium tabular-nums">{v}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t border-[#D3E8DC] pt-2 text-[10px] text-[#6A5D52]">
              Simulated platform for evaluation. Dataset tags do not certify real-world allergy or
              cross-contact safety.
            </p>
          </div>
        </div>

        {/* Right: Signup / Login card */}
        <div className="rounded-3xl border border-[#E6D7C6] bg-white p-6 shadow-sm sm:p-8">
          <div className="flex gap-1 rounded-xl bg-[#FAF1E6] p-1">
            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setError(null);
              }}
              className={`flex-1 rounded-lg py-2 text-xs font-semibold transition ${
                mode === "signup" ? "bg-white text-[#29231E] shadow-xs" : "text-[#6A5D52]"
              }`}
            >
              Create account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`flex-1 rounded-lg py-2 text-xs font-semibold transition ${
                mode === "login" ? "bg-white text-[#29231E] shadow-xs" : "text-[#6A5D52]"
              }`}
            >
              Sign in
            </button>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-[#29231E]">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-semibold text-[#29231E]">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === "signup" ? 8 : 1}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === "signup" ? "At least 8 characters" : "Your password"}
                className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2.5 text-sm"
              />
            </div>

            {mode === "signup" && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="auth-city"
                      className="block text-xs font-semibold text-[#29231E]"
                    >
                      City
                    </label>
                    <select
                      id="auth-city"
                      value={city}
                      onChange={(e) => setCity(e.target.value as City)}
                      className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2.5 text-sm"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="auth-diet"
                      className="block text-xs font-semibold text-[#29231E]"
                    >
                      Diet
                    </label>
                    <select
                      id="auth-diet"
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as Diet)}
                      className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2.5 text-sm"
                    >
                      {DIETS.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="auth-budget"
                    className="block text-xs font-semibold text-[#29231E]"
                  >
                    Default order budget (INR ₹)
                  </label>
                  <input
                    id="auth-budget"
                    type="number"
                    min={50}
                    max={100000}
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value))}
                    className="mt-1 w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3 py-2.5 text-sm tabular-nums"
                  />
                </div>

                <div>
                  <span className="block text-xs font-semibold text-[#29231E]">
                    Declared allergens to exclude
                  </span>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {ALLERGENS.map((a) => {
                      const active = allergens.includes(a);
                      return (
                        <button
                          key={a}
                          type="button"
                          onClick={() => toggleAllergen(a)}
                          className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                            active
                              ? "border-[#B42318] bg-[#FDE8E6] text-[#B42318]"
                              : "border-[#E6D7C6] bg-[#FAF1E6]/60 text-[#29231E] hover:bg-[#FAF1E6]"
                          }`}
                        >
                          {active ? `Exclude ${a}` : a}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-3 text-xs text-[#B42318]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-[#C64B2E] px-4 py-3 text-sm font-semibold text-white hover:bg-[#A63D24] disabled:opacity-50"
            >
              {busy ? "Working..." : mode === "signup" ? "Start ordering with Genie" : "Sign in"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
