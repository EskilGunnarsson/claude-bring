// The pages people see: the sign-in page claude.ai opens, and a home page with setup steps.
// No scripts, works on a phone.

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function loginPage(o: { clientName?: string; redirectHost?: string; error?: string }): string {
  const form = o.clientName
    ? `<p class="muted"><strong>${esc(o.clientName)}</strong> (${esc(o.redirectHost ?? "")}) wants to read and change your Bring! shopping lists. Sign in with your own Bring! account.</p>
      <form method="post">
        <label for="email">Bring! email</label>
        <input id="email" name="email" type="email" autocomplete="username" required>
        <label for="password">Bring! password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
        <button type="submit">Allow access</button>
      </form>
      <p class="muted small">Your password is only sent to Bring to sign in and is never stored.
      If you sign in to Bring with Google or Apple, set a password in the Bring app first.</p>`
    : "";
  return shell(`${o.error ? `<p class="error" role="alert">${esc(o.error)}</p>` : ""}
  ${form}`);
}

export function homePage(mcpUrl: string): string {
  return shell(`<p class="muted">Use your Bring! shopping lists from Claude, on your phone or at claude.ai.
  Works with your own Bring account.</p>
  <ol>
    <li>In a browser, open <strong>claude.ai → Settings → Connectors</strong>.</li>
    <li>Choose <strong>Add custom connector</strong>, name it <strong>Bring</strong>, and use this URL:
      <code>${esc(mcpUrl)}</code></li>
    <li>Keep the suggested settings (<em>Sign in now</em>, <em>Register automatically</em>) and click <strong>Add</strong>.</li>
    <li>Click <strong>Connect</strong> and sign in with your Bring! email and password.</li>
    <li>On your phone, reopen the Claude app. In a chat, tap <strong>+</strong> and turn on <strong>Bring</strong>.</li>
  </ol>`);
}

function shell(body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bring for Claude</title>
<style>
  :root { --bg:#f6f5f1; --card:#fff; --text:#1d1c1a; --muted:#6b6862; --line:#e2dfd8; --accent:#c2412d; --on:#fff; --err:#b3261e; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#1a1918; --card:#252321; --text:#f1efea; --muted:#a29e96; --line:#3a3733; --accent:#e0644f; --on:#1a1918; --err:#ff8a80; }
  }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  main { max-width:420px; margin:0 auto; padding:40px 16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:20px; }
  h1 { font-size:24px; margin:0 0 14px; }
  .muted { color:var(--muted); font-size:15px; margin:0 0 6px; }
  label { display:block; font-size:14px; font-weight:600; margin:14px 0 6px; }
  input { width:100%; padding:11px 12px; font:inherit; color:var(--text); background:var(--bg); border:1px solid var(--line); border-radius:9px; }
  button { margin-top:18px; width:100%; padding:12px; font:inherit; font-weight:600; background:var(--accent); color:var(--on); border:0; border-radius:9px; }
  .error { color:var(--err); font-size:14px; margin:0 0 10px; }
  .small { font-size:13px; margin-top:14px; }
  ol { padding-left:20px; margin:12px 0 0; }
  li { margin-bottom:8px; }
  code { display:block; word-break:break-all; font-size:13px; background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:8px; margin-top:6px; }
</style></head>
<body><main><div class="card">
  <h1>Bring! for Claude</h1>
  ${body}
</div></main></body></html>`;
}
