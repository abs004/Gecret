import { useEffect, useRef, useState } from "react";

/**
 * Shows the handle together with the recovery code, with a copy button and a clear
 * once-only warning. The code is passed in memory and never stored or transmitted here.
 */
export default function RecoveryDetails({ handle, recoveryCode }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // If the handle changes (e.g. after handle_taken), copied state is no longer accurate.
  useEffect(() => {
    setCopied(false);
    setCopyError(false);
  }, [handle, recoveryCode]);

  async function copyDetails() {
    setCopyError(false);
    const text = `Handle: @${handle}\nRecovery code: ${recoveryCode}\n`;
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(text);
      if (mounted.current) setCopied(true);
    } catch {
      if (mounted.current) setCopyError(true);
    }
  }

  return (
    <div className="recovery-details">
      <div className="recovery-row">
        <span className="recovery-label">Handle</span>
        <span className="recovery-value">@{handle}</span>
      </div>
      <div className="recovery-row">
        <span className="recovery-label">Recovery code</span>
        <code className="recovery-code">{recoveryCode}</code>
      </div>
      <button type="button" className="btn btn-secondary btn-small" onClick={copyDetails}>
        {copied ? "Copied" : "Copy handle + code"}
      </button>
      {copyError ? (
        <p className="hint" role="alert">
          Couldn't copy automatically. Select the handle and recovery code above and copy them manually.
        </p>
      ) : null}
      <p className="hint">
        Save both your handle and recovery code somewhere safe and private. The recovery code is shown
        only once and lets you restore access to your inbox on a new device. Anyone with it can read your
        messages.
      </p>
    </div>
  );
}
