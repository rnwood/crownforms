import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { initAll } from "govuk-frontend";
import type { RendererMode } from "@crownforms/core";
import { GovUkPage } from "@crownforms/renderer";
import { LandingPage } from "./LandingPage";
import { AchieveFormPage, type RemoteState } from "./AchieveFormPage";
import { FormPage } from "./FormPage";
import { ServerFormPage } from "./ServerFormPage";
import { isFormSlug, type RemoteFormResult } from "./corpus";

const LIVE_STORAGE_KEY = "crownforms.playground.live";

const FlowDesignerPage = lazy(() => import("./FlowDesignerPage").then((module) => ({ default: module.FlowDesignerPage })));

export type PlaygroundView = "preview" | "designer" | "flow";

interface RouteState {
  slug: string | null;
  mode: RendererMode;
  view: PlaygroundView;
  remote: RemoteState | null;
}

function readRemoteFromStorage(): RemoteState | null {
  try {
    const raw = window.sessionStorage.getItem(LIVE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RemoteState;
    if (parsed?.result?.tree?.root && typeof parsed.sourceUrl === "string") return parsed;
  } catch {
    // Session storage may be unavailable or full; the live form simply reloads.
  }
  return null;
}

function writeRemoteToStorage(remote: RemoteState | null): void {
  try {
    if (remote) window.sessionStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(remote));
    else window.sessionStorage.removeItem(LIVE_STORAGE_KEY);
  } catch {
    // Ignore quota/security errors; the form remains usable in memory.
  }
}

function readRoute(): RouteState {
  const params = new URLSearchParams(window.location.search);
  const slug = params.get("form");
  const mode: RendererMode = params.get("mode") === "compatibility" ? "compatibility" : "gds";
  const requestedView = params.get("view");
  const view: PlaygroundView = requestedView === "designer" ? "designer" : requestedView === "flow" ? "flow" : "preview";
  const remote = slug === "live" ? readRemoteFromStorage() : null;
  return { slug, mode, view, remote };
}

function buildUrl(slug: string | null, mode: RendererMode, view: PlaygroundView = "preview"): string {
  if (!slug) return "/";
  const params = new URLSearchParams();
  params.set("form", slug);
  if (view !== "preview") params.set("view", view);
  if (mode === "compatibility") params.set("mode", "compatibility");
  return `/?${params.toString()}`;
}

function RemoteMissing({ onExit }: { onExit: () => void }) {
  return (
    <GovUkPage
      serviceName="CrownForms playground"
      homepageUrl="https://www.gov.uk/"
      phase="alpha"
      phaseText="This is a new service – your feedback will help us to improve it."
    >
      <h1 className="govuk-heading-xl">This live form is no longer loaded</h1>
      <p className="govuk-body">
        Live public forms are retrieved on demand and are only kept for the current browser session. Return to the
        playground and load the public URL again.
      </p>
      <a
        className="govuk-button"
        href="/"
        onClick={(event) => {
          event.preventDefault();
          onExit();
        }}
      >
        Back to the playground
      </a>
    </GovUkPage>
  );
}

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => readRoute());

  useEffect(() => {
    const handlePopState = () => setRoute(readRoute());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Initialise GOV.UK Frontend's progressive-enhancement modules after route
  // changes. Form widgets are React-controlled; this covers page chrome such as
  // the mobile service-navigation toggle and double-click protection.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        initAll();
      } catch (error) {
        console.error("GOV.UK Frontend initialisation failed", error);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [route.slug, route.view]);

  useEffect(() => {
    window.scrollTo(0, 0);
    // Defensive cleanup for Fluent UI modal focus scopes when route changes
    // happen directly from a dialog (for example, creating a new form).
    const root = document.getElementById("root");
    root?.removeAttribute("aria-hidden");
    root?.removeAttribute("inert");
  }, [route.slug, route.view, route.mode]);

  const pushRoute = useCallback((next: RouteState) => {
    window.history.pushState({}, "", buildUrl(next.slug, next.mode, next.view));
    setRoute(next);
  }, []);

  const handleOpenForm = useCallback(
    (slug: string, view: PlaygroundView = "preview") => {
      pushRoute({ slug, mode: "gds", view, remote: null });
    },
    [pushRoute],
  );

  const handleOpenDesigner = useCallback(
    (slug: string) => {
      pushRoute({ slug, mode: "gds", view: "designer", remote: null });
    },
    [pushRoute],
  );

  const handleOpenRemote = useCallback(
    (result: RemoteFormResult, sourceUrl: string) => {
      const remote: RemoteState = { result, sourceUrl };
      writeRemoteToStorage(remote);
      pushRoute({ slug: "live", mode: "gds", view: "preview", remote });
    },
    [pushRoute],
  );

  const handleOpenFlow = useCallback(
    (formId: string) => {
      pushRoute({ slug: `form:${formId}`, mode: "gds", view: "flow", remote: null });
    },
    [pushRoute],
  );

  const handleExit = useCallback(() => {
    pushRoute({ slug: null, mode: "gds", view: "preview", remote: null });
  }, [pushRoute]);

  const handleModeChange = useCallback((mode: RendererMode) => {
    setRoute((current) => {
      if (!current.slug) return current;
      window.history.replaceState({}, "", buildUrl(current.slug, mode, current.view));
      return { ...current, mode };
    });
  }, []);

  const handleViewChange = useCallback((view: PlaygroundView) => {
    setRoute((current) => {
      if (!current.slug) return current;
      window.history.replaceState({}, "", buildUrl(current.slug, current.mode, view));
      return { ...current, view };
    });
  }, []);

  const handlePreviewSavedDraft = useCallback(
    (draftSlug: string) => {
      pushRoute({ slug: draftSlug, mode: route.mode, view: "preview", remote: null });
    },
    [pushRoute, route.mode],
  );

  if (!route.slug) {
    return (
      <LandingPage
        onOpenForm={(slug) => handleOpenForm(slug, "preview")}
        onOpenDesigner={handleOpenDesigner}
        onOpenFlow={handleOpenFlow}
        onOpenRemote={handleOpenRemote}
      />
    );
  }

  if (route.slug === "live" && !route.remote) {
    return <RemoteMissing onExit={handleExit} />;
  }

  if (route.slug === "server-demo") {
    return <ServerFormPage onExit={handleExit} />;
  }

  if (isFormSlug(route.slug)) {
    if (route.view === "flow") {
      return (
        <Suspense
          fallback={
            <div style={{ padding: 24, fontFamily: "system-ui, sans-serif" }} role="status">
              Loading React Flow designer.
            </div>
          }
        >
          <FlowDesignerPage slug={route.slug} onExit={handleExit} />
        </Suspense>
      );
    }
    return <FormPage slug={route.slug} onExit={handleExit} />;
  }

  // Keep the workspace mounted across form/draft switches. AchieveFormPage reloads its
  // definition when the slug changes, which lets Fluent dialogs finish closing
  // cleanly instead of being abruptly unmounted during a modal transition.
  return (
    <AchieveFormPage
      slug={route.slug}
      mode={route.mode}
      view={route.view}
      remote={route.remote}
      onModeChange={handleModeChange}
      onViewChange={handleViewChange}
      onSelectCorpusForm={handleOpenDesigner}
      onPreviewSavedDraft={handlePreviewSavedDraft}
      onExit={handleExit}
    />
  );
}
