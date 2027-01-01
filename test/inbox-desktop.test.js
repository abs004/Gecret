import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(path.join(root, "src/styles.css"), "utf8");
const inbox = readFileSync(path.join(root, "src/pages/InboxPage.jsx"), "utf8");
const shell = readFileSync(path.join(root, "src/components/Shell.jsx"), "utf8");
const story = readFileSync(path.join(root, "src/components/StoryCardExport.jsx"), "utf8");

function mediaBlock(query) {
  const start = css.indexOf(`@media (${query})`);
  assert.notEqual(start, -1, `expected ${query} media block`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}") depth -= 1;
    if (depth === 0) return css.slice(start, index + 1);
  }
  throw new Error(`unclosed media block: ${query}`);
}

function rule(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "s").exec(source);
  assert.ok(match, `expected rule for ${selector}`);
  return match[1];
}

test("desktop inbox uses one centred ~680px column with even card spacing", () => {
  assert.match(shell, /className = ""/);
  assert.match(shell, /className=\{className \? `page \$\{className\}` : "page"\}/);
  assert.match(
    inbox,
    /<Shell topAction=\{topAction\} className="page-inbox">\s*<section className="card inbox">/,
  );

  // Mobile/tablet container remains the existing 480px layout.
  assert.match(rule(css, ".page"), /max-width:\s*480px;/);
  assert.equal(css.includes("@media (min-width: 1500px)"), false);

  const desktop = mediaBlock("min-width: 900px");
  assert.match(rule(desktop, ".page.page-inbox"), /max-width:\s*728px;/);
  assert.match(rule(desktop, ".page-inbox .card.inbox"), /padding:\s*24px;/);

  const list = rule(desktop, ".page-inbox .message-list");
  assert.match(list, /display:\s*flex;/);
  assert.match(list, /flex-direction:\s*column;/);
  assert.match(list, /align-items:\s*stretch;/);
  assert.match(list, /gap:\s*16px;/);
  assert.doesNotMatch(list, /grid-template-columns|display:\s*grid/);

  // Header, refresh, settings, copy-link and cards share the same centred card column.
  assert.match(inbox, /<header className="inbox-head">[\s\S]*className="inbox-refresh"[\s\S]*className="inbox-menu-btn"/);
  assert.match(inbox, /<div className="inbox-share">[\s\S]*inbox-copy-link/);
});

test("desktop cards keep content height, readable line length, larger short text and one footer row", () => {
  const card = rule(css, ".message-card");
  assert.match(card, /min-width:\s*0;/);
  assert.match(rule(css, ".message-body"), /min-width:\s*0;/);
  assert.match(rule(css, ".message-body"), /overflow-wrap:\s*anywhere;/);
  assert.match(rule(css, ".message-body"), /white-space:\s*pre-wrap;/);
  assert.match(rule(css, ".message-body"), /font-size:\s*18px;/);

  const desktop = mediaBlock("min-width: 900px");
  const desktopCard = rule(desktop, ".page-inbox .message-card");
  assert.match(desktopCard, /min-width:\s*0;/);
  assert.match(desktopCard, /height:\s*auto;/);
  assert.match(desktopCard, /padding:\s*18px 20px;/);

  assert.match(
    rule(desktop, ".page-inbox .message-card.is-short .message-body"),
    /font-size:\s*20px;/,
  );
  assert.match(
    rule(desktop, ".page-inbox .message-foot"),
    /flex-wrap:\s*nowrap;/,
  );
  assert.match(
    rule(desktop, ".page-inbox .message-actions"),
    /flex-wrap:\s*nowrap;/,
  );
  assert.match(
    rule(desktop, ".page-inbox .message-confirm"),
    /flex-wrap:\s*nowrap;/,
  );

  assert.match(inbox, /const SHORT_MESSAGE_MAX_CHARS = 120;/);
  assert.match(inbox, /message\.status === "ok" && message\.text\.length <= SHORT_MESSAGE_MAX_CHARS/);
  assert.match(inbox, /isShortMessage\(message\) \? " is-short" : ""/);
});

test("desktop share dialog is two columns, height-bound and scrolls each pane internally", () => {
  // Base/mobile modal still scrolls as a whole and stacks to one column under 640px.
  assert.match(rule(css, ".story-modal"), /overflow-y:\s*auto;/);
  const mobile = mediaBlock("max-width: 640px");
  assert.match(
    rule(mobile, ".story-body,\n  .story-modal-split .story-body"),
    /grid-template-columns:\s*1fr;/,
  );

  const desktop = mediaBlock("min-width: 900px");
  assert.match(desktop, /\.story-modal-backdrop\s*\{[^}]*overflow:\s*hidden;/s);
  const modal = rule(desktop, ".story-modal:not(.story-modal-loading)");
  assert.match(modal, /display:\s*flex;/);
  assert.match(modal, /flex-direction:\s*column;/);
  assert.match(modal, /width:\s*min\(1040px,\s*100%\);/);
  assert.match(modal, /max-height:\s*calc\(100dvh - 48px\);/);
  assert.match(modal, /overflow:\s*hidden;/);

  const body = rule(desktop, ".story-body,\n  .story-modal-split .story-body");
  assert.match(
    body,
    /grid-template-columns:\s*minmax\(0,\s*1\.15fr\)\s*minmax\(300px,\s*0\.85fr\);/,
  );
  assert.match(body, /grid-template-rows:\s*minmax\(0,\s*1fr\);/);
  assert.match(body, /min-height:\s*0;/);
  assert.match(body, /overflow:\s*hidden;/);

  const panes = rule(desktop, ".story-preview-column,\n  .story-controls");
  assert.match(panes, /min-height:\s*0;/);
  assert.match(panes, /overflow-y:\s*auto;/);
  assert.match(panes, /overscroll-behavior:\s*contain;/);
});

test("inbox and share controls have hover, visible keyboard focus and Escape dismissal", () => {
  assert.match(css, /\.btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\);/s);
  assert.match(css, /\.link-btn:hover\s*\{/);
  assert.match(css, /\.link-btn:focus-visible\s*\{[^}]*outline:/s);
  assert.match(css, /\.inbox-refresh:focus-visible\s*\{[^}]*outline:/s);
  assert.match(css, /\.inbox-menu-btn:focus-visible\s*\{[^}]*outline:/s);
  assert.match(css, /\.inbox-menu-item:hover,\s*\.inbox-menu-item:focus-visible\s*\{/s);
  assert.match(css, /\.message-card:hover\s*\{/);
  assert.match(css, /\.message-delete:focus-visible\s*\{[^}]*outline:/s);
  assert.match(css, /\.story-close:focus-visible\s*\{[^}]*outline:/s);
  assert.match(css, /\.story-swatch-input:focus-visible \+ \.story-swatch-chip\s*\{[^}]*outline:/s);
  assert.match(
    css,
    /\.story-swatch:has\(\.story-swatch-input:not\(:disabled\)\):hover \.story-swatch-chip\s*\{/s,
  );
  assert.match(css, /\.checkbox-field input\[type="checkbox"\]:focus-visible\s*\{[^}]*outline:/s);
  assert.match(css, /\.story-slider-field input\[type="range"\]:focus-visible\s*\{[^}]*outline:/s);

  assert.match(story, /role="dialog"/);
  assert.match(story, /aria-modal="true"/);
  assert.match(story, /event\.key !== "Escape"/);
  assert.match(story, /window\.addEventListener\("keydown", onKeyDown\)/);
  assert.match(story, /onClose\(\)/);

  // Settings menu, logout alertdialog and reset-warning alertdialog all dismiss with Escape.
  assert.ok((inbox.match(/event\.key !== "Escape"/g) || []).length >= 3);
  assert.match(inbox, /role="alertdialog"[\s\S]*aria-labelledby="logout-confirm-title"/);
  assert.match(inbox, /role="alertdialog"[\s\S]*aria-labelledby="reset-warning-title"/);
  assert.match(inbox, /if \(resetPhase !== "warning"\) return;[\s\S]*cancelReset\(\);/);
});
