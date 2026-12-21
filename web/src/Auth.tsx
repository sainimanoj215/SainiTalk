import { useState, type FormEvent } from "react";
import { sendPasswordResetEmail } from "firebase/auth";
import { auth } from "./firebase";
import { askToJoin, me, noMember, signIn, signOut, signUp } from "./session";
import { say, useStore } from "./store";
import { Spinner } from "./ui";

const why = (e: unknown) => {
  const c = (e as { code?: string }).code ?? "";
  if (/invalid-credential|wrong-password|user-not-found/.test(c)) return "Wrong e-mail or password";
  if (/email-already/.test(c)) return "This e-mail already has an account. Sign in instead";
  if (/weak-password/.test(c)) return "Use at least 6 characters for the password";
  if (/invalid-email/.test(c)) return "Check the e-mail address";
  if (/network/.test(c)) return "No connection";
  if (/too-many/.test(c)) return "Too many tries. Wait a few minutes";
  console.warn(e);
  return "Something went wrong. Try again";
};

export function Auth() {
  const [joining, setJoining] = useState(false), [name, setName] = useState(""), [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [error, setError] = useState(""), [wait, setWait] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(""); setWait(true);
    try { if (joining) await signUp(name, email.trim(), password); else await signIn(email.trim(), password); }
    catch (x) { setError(why(x)); setWait(false); }
  };
  const forgot = async () => {
    if (!email.trim()) return setError("Type your e-mail first");
    try { await sendPasswordResetEmail(auth, email.trim()); say("Check your e-mail for a link to set a new password"); } catch (x) { setError(why(x)); }
  };
  return (
    <main className="auth"><form onSubmit={submit}>
      <img src="/logo-192.png" alt="" />
      <h1>Saini Talk</h1>
      <p className="hint">{joining ? "Create your account. The family admin then lets you in." : "The family's own chat"}</p>
      {joining && <input required maxLength={40} placeholder="Your name" aria-label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}
      <input required type="email" placeholder="E-mail" aria-label="E-mail" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input required type="password" minLength={6} placeholder="Password" aria-label="Password" autoComplete={joining ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
      <p className="error" role="alert">{error}</p>
      <button className="primary" disabled={wait || (joining && !name.trim())}>{wait ? <Spinner /> : joining ? "Create account" : "Sign in"}</button>
      <button type="button" className="text" onClick={() => { setJoining(!joining); setError(""); }}>{joining ? "I already have an account" : "Create an account"}</button>
      {!joining && <button type="button" className="text" onClick={forgot}>Forgot password?</button>}
    </form></main>
  );
}

/** Signed in, but not let in (yet). */
export function Waiting() {
  const m = useStore(me), missing = useStore(noMember);
  const [name, setName] = useState("");
  return (
    <main className="auth"><div>
      <img src="/logo-192.png" alt="" />
      {missing || !m ? <form className="auth-name" onSubmit={(e) => { e.preventDefault(); void askToJoin(name).catch((x) => say(why(x))); }}>
        <h1>One more step</h1><input required maxLength={40} placeholder="Your name" aria-label="Your name" value={name} onChange={(e) => setName(e.target.value)} /><button className="primary">Ask to join</button>
      </form> : m.status === "blocked" ? <><h1>No access</h1><p className="hint">The family admin has closed this account's access.</p></>
        : <><h1>Almost there, {m.name}</h1><p className="hint">The family admin needs to approve you. This page opens the chat by itself once that is done.</p></>}
      <button className="text" onClick={() => void signOut()}>Sign out</button>
    </div></main>
  );
}
