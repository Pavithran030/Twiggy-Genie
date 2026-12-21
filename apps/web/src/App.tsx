import { useEffect, useState } from "react";
import { api, type AppMeta, type UserProfile } from "./lib/api";
import { AuthPage } from "./pages/AuthPage";
import { WorkspacePage } from "./pages/WorkspacePage";

export function App() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [meta, setMeta] = useState<AppMeta | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([api.meta().catch(() => null), api.me().catch(() => null)])
      .then(([m, u]) => {
        setMeta(m);
        setProfile(u);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FFF8F0] text-sm text-[#6A5D52]">
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!profile) {
    return <AuthPage onAuthenticated={(u) => setProfile(u)} />;
  }

  return (
    <WorkspacePage
      profile={profile}
      meta={meta}
      onProfileChange={setProfile}
      onLogout={async () => {
        await api.logout().catch(() => undefined);
        setProfile(null);
      }}
    />
  );
}
