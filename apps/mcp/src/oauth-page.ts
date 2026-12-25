import { createHash } from "node:crypto";

/** The one page strangers can open: plain HTML with no script, nothing loaded, and nothing on it about this engine or its owner. */

const STYLE = `
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText}
main{box-sizing:border-box;width:100%;max-width:26rem;padding:1.5rem}
h1{margin:0 0 .75rem;font-size:1.375rem;line-height:1.25}
p{margin:0 0 1rem}
label{display:block;margin-bottom:.375rem;font-weight:600}
input,button{box-sizing:border-box;width:100%;min-height:2.75rem;border-radius:.625rem;font:inherit}
input{padding:0 .75rem;border:1px solid GrayText;background:Field;color:FieldText;font-family:ui-monospace,monospace}
button{margin-top:.75rem;border:0;background:#1d6b4f;color:#fff;font-weight:600;cursor:pointer}
:focus-visible{outline:3px solid Highlight;outline-offset:2px}
.wrong{padding:.625rem .75rem;border:1px solid #c0392b;border-radius:.625rem}
small{color:GrayText}
`;

export const PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // No form-action: browsers hold every later redirect of a form's answer to it, and where the apps' own pages lead is theirs to change.
  // Nothing from a request is ever put on a page, so no form but ours can be there.
  "content-security-policy": [
    "default-src 'none'",
    `style-src 'sha256-${createHash("sha256").update(STYLE).digest("base64")}'`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; "),
  // The address holds the app's request: it is nobody else's to read.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

/** Every text on it is ours: nothing from the request is ever put on a page. */
const page = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body><main><h1>${title}</h1>
${body}
</main></body>
</html>
`;

export const codePage = (app: string, wrong?: string): string =>
  page(
    `Connect ${app} to diversify`,
    `${wrong ? `<p class="wrong" role="alert">${wrong}</p>\n` : ""}<form method="post">
<label for="code">Code from your panel</label>
<input id="code" name="code" required autofocus autocomplete="off" autocapitalize="off" spellcheck="false">
<button>Connect</button>
</form>
<p><br><small>Settings › Agents &amp; API keys › Apps on the internet. Go on only if you opened this page from ${app} yourself.</small></p>`,
  );

export const messagePage = (title: string, text: string): string => page(title, `<p>${text}</p>`);
