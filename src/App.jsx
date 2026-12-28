import Shell from "./components/Shell.jsx";
import SendPage from "./pages/SendPage.jsx";

// "/to/<handle>" (with optional trailing slash). Anything else is not a send link.
const HANDLE_PATH = /^\/to\/([^/]+)\/?$/;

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
