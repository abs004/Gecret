import { Suspense, lazy } from "react";
import Shell from "./components/Shell.jsx";
import SendPage from "./pages/SendPage.jsx";

// "/to/<handle>" (with optional trailing slash). Anything else is not a send link.
const HANDLE_PATH = /^\/to\/([^/]+)\/?$/;
const INBOX_PATH = /^\/inbox\/?$/;
const SETUP_PATH = /^\/setup\/?$/;
const RECOVER_PATH = /^\/recover\/?$/;

// Owner pages (keys, IndexedDB, decryption) are split into lazy chunks so the public
// send page stays small.
const InboxPage = lazy(() => import("./pages/InboxPage.jsx"));
const SetupPage = lazy(() => import("./pages/SetupPage.jsx"));
const RecoverPage = lazy(() => import("./pages/RecoverPage.jsx"));

function LoadingCard() {
  return (
    <Shell>
      <section className="card status" aria-busy="true">
        <span className="spinner" aria-hidden="true" />
        <p className="status-body">Loading…</p>
      </section>
    </Shell>
  );
}

function lazyOwnerPage(Page) {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Page />
    </Suspense>
  );
}

function readHandle(pathname) {
  const match = HANDLE_PATH.exec(pathname);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return "";
  }
}

export default function App() {
  if (INBOX_PATH.test(window.location.pathname)) return lazyOwnerPage(InboxPage);
  if (SETUP_PATH.test(window.location.pathname)) return lazyOwnerPage(SetupPage);
  if (RECOVER_PATH.test(window.location.pathname)) return lazyOwnerPage(RecoverPage);

  const handle = readHandle(window.location.pathname);
  if (handle === undefined) {
    return (
      <Shell>
        <section className="card status">
          <h1 className="status-title">Nothing to see here</h1>
          <p className="status-body">
            This is a private inbox link. Open the link someone shared with you to send them an
            anonymous message.
          </p>
        </section>
      </Shell>
    );
  }
  return <SendPage handle={handle} />;
}
