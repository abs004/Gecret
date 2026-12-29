export default function Shell({ children }) {
  return (
    <div className="page">
      <header className="topbar">
        <span className="brand">
          <img
            className="brand-logo"
            src="/assets/gecret-logo-256.webp"
            alt="Gecret"
            width="72"
            height="72"
          />
          <span aria-hidden="true">Gecret</span>
        </span>
      </header>
      <main className="main">{children}</main>
      <footer className="foot">Anonymous messages, encrypted end to end.</footer>
    </div>
  );
}
