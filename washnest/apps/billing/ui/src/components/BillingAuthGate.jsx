import { createContext, useEffect, useState } from "react";

export const BillingAuthContext = createContext(null);
import { LockKeyhole, LogOut, ShieldCheck } from "lucide-react";
import toast, { Toaster } from "react-hot-toast";
import { getAuthStatus, loginAdmin, logoutAdmin } from "../api";

export default function BillingAuthGate({ children }) {
  const [status, setStatus] = useState(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(true);

  const refresh = async () => {
    setChecking(true);
    try {
      setStatus(await getAuthStatus());
    } catch (error) {
      setStatus({ configured: true, authenticated: false, error: error.message });
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => { refresh(); }, []);

  const signIn = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const next = await loginAdmin(email, password);
      setStatus(next);
      setPassword("");
      toast.success("Signed in to Wash Nest Billing");
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const signOut = async () => {
    try {
      await logoutAdmin();
      setStatus({ configured: true, authenticated: false });
    } catch (error) {
      toast.error(error.message);
    }
  };

  if (checking || !status) {
    return <div className="admin-loading"><ShieldCheck size={22} aria-hidden="true" /> Checking secure billing session…</div>;
  }

  if (!status.configured) {
    return (
      <section className="admin-gate">
        <div className="admin-gate__mark"><LockKeyhole size={26} /></div>
        <p className="eyebrow">Billing configuration required</p>
        <h1>Cloud billing is not configured</h1>
        <p className="admin-gate__intro">Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the Cloudflare Pages build environment, then redeploy. Do not enter or publish a service-role key in the frontend.</p>
      </section>
    );
  }

  if (!status.authenticated) {
    return (
      <section className="admin-gate" aria-labelledby="billing-login-title">
        <Toaster position="top-right" toastOptions={{ duration: 3500, style: { borderRadius: "8px", color: "#172554", fontWeight: 600 } }} />
        <div className="admin-gate__mark"><LockKeyhole size={26} aria-hidden="true" /></div>
        <p className="eyebrow">Secure billing workspace</p>
        <h1 id="billing-login-title">Sign in to Wash Nest</h1>
        <p className="admin-gate__intro">Use a Supabase Auth account that has an active entry in the Wash Nest staff register.</p>
        {status.error && <p role="alert" className="form-error">{status.error}</p>}
        <form onSubmit={signIn}>
          <div className="form-group">
            <label htmlFor="billing-email">Staff email</label>
            <input id="billing-email" className="form-input" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required autoFocus />
          </div>
          <div className="form-group">
            <label htmlFor="billing-password">Password</label>
            <input id="billing-password" className="form-input" type="password" autoComplete="current-password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required />
          </div>
          <button className="btn btn--primary btn--lg admin-gate__submit" type="submit" disabled={submitting}>
            <ShieldCheck size={18} aria-hidden="true" /> {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </section>
    );
  }

  return (
    <BillingAuthContext.Provider value={status}>
      <>
      <Toaster position="top-right" toastOptions={{ duration: 3500, style: { borderRadius: "8px", color: "#172554", fontWeight: 600 } }} />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "0.75rem", padding: "0.55rem 1.5rem", borderBottom: "1px solid var(--border, #e5e7eb)", background: "var(--surface, #fff)", fontSize: "0.8rem" }}>
        <span style={{ color: "var(--text-muted, #64748b)" }}>
          <ShieldCheck size={14} aria-hidden="true" style={{ verticalAlign: "middle", marginRight: 5 }} />
          {status.profile?.display_name || "Staff"} · {status.role}
        </span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={signOut}><LogOut size={14} aria-hidden="true" /> Sign out</button>
      </div>
      {children}
      </>
    </BillingAuthContext.Provider>
  );
}
