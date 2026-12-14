import React from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary, OnScreenKeyboard } from "@bargames/gamekit/client";
import { basePath } from "@bargames/sdk/client";
import { DeskPage } from "./pages/DeskPage";
import { AdminPage } from "./pages/AdminPage";
import { HomePage } from "./pages/HomePage";
import "./index.css";

// One page per path: "/" (a guest, or staff on their way in), "/desk" (the lending desk: the
// iPad at the bar, or a box screen given the "desk" view), "/admin" (the list and settings).
// Under a prefix (SDK 0.10.0) the page is at /houseitems/desk: drop the prefix before matching.
const base = basePath();
const bare = base && (location.pathname === base || location.pathname.startsWith(base + "/")) ? location.pathname.slice(base.length) : location.pathname;
const path = bare.replace(/\/+$/, "") || "/";
const Page = path === "/desk" ? DeskPage : path === "/admin" ? AdminPage : HomePage;

function CrashScreen({ reload }: { reload: () => void }) {
  return (
    <div className="page center">
      <h1>Something broke</h1>
      <p className="muted">Reloading usually fixes it.</p>
      <button className="primary" onClick={reload}>
        Reload
      </button>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary fallback={(_error, reload) => <CrashScreen reload={reload} />}>
      <Page />
    </ErrorBoundary>
    {/* Kit 0.10: big keys under a focused field on the box's own touch screens (a desk screen
        plugged into the box has no keyboard). Hidden on phones, iPads and PCs. */}
    <OnScreenKeyboard />
  </React.StrictMode>,
);
