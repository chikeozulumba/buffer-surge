import { COMPARE_MAX_TRENDS } from "@surge/shared/compare";
import { countryCode, countryName } from "@surge/shared/countries";
import { postStatusGroup } from "@surge/shared/posts";
import { button, card } from "@surge/ui";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  HeadContent,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { AppShell } from "@/components/AppShell";
import { errorState, StateView } from "@/components/StateView";
import { Toaster } from "@/components/ui/sonner";
import { ApiError, api } from "@/lib/api";
import { authClient, type SessionData } from "@/lib/auth-client";
import { pageTitle, postTitle } from "@/lib/page-title";
import { clearPreferences, getPreferences } from "@/lib/preferences";
import { AlertAccuracySection } from "./components/alerts/AlertAccuracy";
import { AccuracyPage } from "./routes/accuracy";
import { AlertsPage } from "./routes/alerts";
import { ExportsPage } from "./routes/exports";
import { LoginPage } from "./routes/login";
import { SettingsPage } from "./routes/placeholder";
import { POST_TABS, PostPage } from "./routes/post";
import { loadPosts, PostsPage } from "./routes/posts";
import {
  AudienceCard,
  BenchmarksCard,
  BufferApiKeyCard,
  BufferConnectionCard,
  DeleteAccountCard,
  NotificationsCard,
  TargetCountriesCard,
} from "./routes/settings";
import { TrendsPage } from "./routes/trends";
import { WelcomePage } from "./routes/welcome";

type RouterContext = { getSession: () => Promise<SessionData | null> };

const rootRoute = createRootRouteWithContext<RouterContext>()({
  head: () => pageTitle(),
  component: () => (
    <>
      <HeadContent />
      <Outlet />
      <Toaster />
    </>
  ),
});

const redirectIfSignedIn = async ({ context }: { context: RouterContext }) => {
  if (await context.getSession()) throw redirect({ to: "/posts" });
};

const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signup",
  beforeLoad: redirectIfSignedIn,
  head: () => pageTitle("Create your account"),
  component: () => <LoginPage mode="sign-up" />,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: z.object({
    redirect: z.string().optional(),
    error: z.string().optional(),
    deleted: z.boolean().optional(),
  }),
  beforeLoad: redirectIfSignedIn,
  head: () => pageTitle("Sign in"),
  component: function Login() {
    const { redirect, error, deleted } = loginRoute.useSearch();
    return <LoginPage deleted={deleted} error={error} redirectTo={redirect} />;
  },
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ context, location }) => {
    const session = await context.getSession();
    if (!session) throw redirect({ to: "/login", search: { redirect: location.href } });
    // First run: pick target countries before anything else.
    const { targetCountries } = await authed(getPreferences, location.href);
    if (!targetCountries) throw redirect({ to: "/welcome", search: { redirect: location.href } });
    return { session, targetCountries };
  },
  component: function App() {
    const { session } = appRoute.useRouteContext();
    const navigate = useNavigate();
    const router = useRouter();
    async function signOut() {
      await authClient.signOut();
      clearPreferences();
      await router.invalidate();
      await navigate({ to: "/login" });
    }
    return (
      <AppShell onSignOut={signOut} user={session.user}>
        <Outlet />
      </AppShell>
    );
  },
});

// The first-run interstitial: signed in, but no target countries yet.
const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/welcome",
  validateSearch: z.object({ redirect: z.string().optional() }),
  beforeLoad: async ({ context, location }) => {
    if (!(await context.getSession())) {
      throw redirect({ to: "/login", search: { redirect: location.href } });
    }
    const { targetCountries } = await authed(getPreferences, location.href);
    if (targetCountries) throw redirect({ to: "/posts" });
  },
  head: () => pageTitle("Welcome"),
  component: function Welcome() {
    return <WelcomePage redirectTo={welcomeRoute.useSearch().redirect} />;
  },
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/posts" });
  },
});

// The old address of the Integrations tab.
const connectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connect",
  beforeLoad: () => {
    throw redirect({ to: "/settings/integrations" });
  },
});
const integrationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings/integrations",
  head: () => pageTitle("Integrations"),
  component: () => (
    <SettingsPage description="The accounts Forecast reads from. Every connection is read-only: Forecast can't post, edit or delete anything.">
      <BufferConnectionCard />
      <BufferApiKeyCard />
      <AudienceCard />
    </SettingsPage>
  ),
});
// Loaders: a 401 means the session ended mid-visit, so go back to sign-in.
async function authed<T>(load: () => Promise<T>, href: string): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      throw redirect({ to: "/login", search: { redirect: href } });
    }
    throw err;
  }
}

/** A page that failed to load: what went wrong, and the next step that could fix it. */
function LoadError({ error, reset }: { error: unknown; reset?: () => void }) {
  const router = useRouter();
  const online = typeof navigator === "undefined" ? true : navigator.onLine;
  const e = errorState(error, online);
  return (
    <div className={card()}>
      <StateView
        actions={
          <>
            {e.retry && (
              <button
                className={button({ variant: "primary" })}
                onClick={() => {
                  reset?.();
                  void router.invalidate();
                }}
                type="button"
              >
                Try again
              </button>
            )}
            {e.reload && (
              <button
                className={button({ variant: e.retry ? "secondary" : "primary" })}
                onClick={() => window.location.reload()}
                type="button"
              >
                Reload page
              </button>
            )}
            <Link className={button()} to="/posts">
              Back to posts
            </Link>
          </>
        }
        alert
        art={e.art}
        title={e.title}
      >
        {e.body}
      </StateView>
    </div>
  );
}

function NotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <StateView
        actions={
          <Link className={button({ variant: "primary" })} to="/posts">
            Go to your posts
          </Link>
        }
        art="not-found"
        title="This page doesn't exist"
      >
        The link may be old or mistyped.
      </StateView>
    </div>
  );
}

const postsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/posts",
  validateSearch: z.object({
    status: postStatusGroup.optional().catch(undefined),
    channel: z.uuid().optional().catch(undefined),
    post: z.uuid().optional().catch(undefined),
    alerts: z.boolean().optional().catch(undefined),
  }),
  // Selecting a post for the panel doesn't refetch the list.
  loaderDeps: ({ search }) => ({
    status: search.status,
    channel: search.channel,
    alerts: search.alerts,
  }),
  loader: ({ deps, location }) => authed(() => loadPosts(deps), location.href),
  errorComponent: LoadError,
  head: () => pageTitle("Posts"),
  component: function Posts() {
    return (
      <PostsPage
        data={postsRoute.useLoaderData()}
        search={postsRoute.useSearch()}
        targetCountries={postsRoute.useRouteContext().targetCountries}
      />
    );
  },
});
const postRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/posts/$id",
  validateSearch: z.object({ tab: z.enum(POST_TABS).optional().catch(undefined) }),
  // Switching tabs changes only the search: keep the loaded post and forecast.
  loaderDeps: () => ({}),
  loader: ({ params, location }) =>
    authed(async () => {
      const [post, forecast, prefs] = await Promise.all([
        api.post(params.id),
        api.postForecast(params.id),
        getPreferences(),
      ]);
      return { post, forecast, recheck: prefs.recheck };
    }, location.href),
  errorComponent: function PostError({ error, reset }) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <div className={card()}>
          <StateView
            actions={
              <Link className={button({ variant: "primary" })} to="/posts">
                Back to posts
              </Link>
            }
            art="not-found"
            title="This post isn't in Forecast"
          >
            It may have been deleted in Buffer, or it belongs to another account.
          </StateView>
        </div>
      );
    }
    return <LoadError error={error} reset={reset} />;
  },
  head: ({ loaderData }) =>
    pageTitle(
      loaderData
        ? postTitle(
            loaderData.post.text,
            loaderData.post.channel.displayName || loaderData.post.channel.name,
          )
        : "Post",
    ),
  component: function Post() {
    const { post, forecast, recheck } = postRoute.useLoaderData();
    const { tab } = postRoute.useSearch();
    const { targetCountries } = postRoute.useRouteContext();
    const navigate = useNavigate();
    return (
      <PostPage
        forecast={forecast}
        onTabChange={(t) =>
          void navigate({
            to: ".",
            search: (prev) => ({ ...prev, tab: t === "overview" ? undefined : t }),
            replace: true,
            resetScroll: false,
          })
        }
        post={post}
        recheck={recheck}
        tab={tab ?? "overview"}
        targetCountries={targetCountries}
      />
    );
  },
});
const trendsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/trends",
  validateSearch: z.object({
    country: countryCode.optional().catch(undefined),
    view: z.enum(["trending", "compare"]).optional().catch(undefined),
    source: z.string().max(40).optional().catch(undefined),
    /** Trend ids picked for Compare, comma-separated. */
    pick: z.string().max(400).optional().catch(undefined),
    /** The post chosen for Compare. */
    post: z.uuid().optional().catch(undefined),
  }),
  // Only the country changes what's loaded; the rest is view state.
  loaderDeps: ({ search }) => ({ country: search.country }),
  // Trends are polled for target countries only: default to the first one.
  loader: ({ deps, context, location }) =>
    authed(() => api.trends(deps.country ?? context.targetCountries[0] ?? "US"), location.href),
  errorComponent: LoadError,
  head: ({ loaderData }) =>
    pageTitle(loaderData ? `Trends in ${countryName(loaderData.country)}` : "Trends"),
  component: function Trends() {
    const search = trendsRoute.useSearch();
    const navigate = useNavigate();
    const picked = (search.pick ?? "")
      .split(",")
      .filter((id) => z.uuid().safeParse(id).success)
      .slice(0, COMPARE_MAX_TRENDS);
    return (
      <TrendsPage
        countries={trendsRoute.useRouteContext().targetCountries}
        data={trendsRoute.useLoaderData()}
        onChange={(next) =>
          void navigate({
            to: "/trends",
            search: (prev) => ({
              ...prev,
              ...(next.view ? { view: next.view === "trending" ? undefined : next.view } : {}),
              ...(next.source ? { source: next.source === "all" ? undefined : next.source } : {}),
              ...(next.picked
                ? { pick: next.picked.length ? next.picked.join(",") : undefined }
                : {}),
              ...(next.post !== undefined ? { post: next.post ?? undefined } : {}),
            }),
            replace: !next.view,
            resetScroll: false,
          })
        }
        picked={picked}
        postId={search.post ?? null}
        source={search.source ?? "all"}
        view={search.view ?? "trending"}
      />
    );
  },
});
const alertsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/alerts",
  loader: ({ location }) => authed(() => api.alerts(), location.href),
  errorComponent: LoadError,
  head: () => pageTitle("Alerts"),
  component: function Alerts() {
    return <AlertsPage data={alertsRoute.useLoaderData()} />;
  },
});
const accuracyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/accuracy",
  loader: ({ location }) => authed(() => api.accuracy(), location.href),
  errorComponent: LoadError,
  head: () => pageTitle("Forecast accuracy"),
  component: function Accuracy() {
    const data = accuracyRoute.useLoaderData();
    return (
      <>
        <AccuracyPage data={data} />
        <AlertAccuracySection data={data.alerts} />
      </>
    );
  },
});
const exportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/exports",
  loader: ({ location }) => authed(() => api.channels(), location.href),
  errorComponent: LoadError,
  head: () => pageTitle("Exports"),
  component: function Exports() {
    return <ExportsPage channels={exportsRoute.useLoaderData().channels} />;
  },
});
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  head: () => pageTitle("Settings"),
  component: function Settings() {
    const { targetCountries } = settingsRoute.useRouteContext();
    return (
      <SettingsPage description="Your name and email come from your Buffer account.">
        <TargetCountriesCard initial={targetCountries} />
        <NotificationsCard />
        <BenchmarksCard />
        <DeleteAccountCard />
      </SettingsPage>
    );
  },
});

const routeTree = rootRoute.addChildren([
  signupRoute,
  loginRoute,
  welcomeRoute,
  appRoute.addChildren([
    indexRoute,
    connectRoute,
    integrationsRoute,
    postsRoute,
    postRoute,
    trendsRoute,
    exportsRoute,
    accuracyRoute,
    alertsRoute,
    settingsRoute,
  ]),
]);

export const router = createRouter({
  routeTree,
  context: {
    getSession: async () => {
      const { data } = await authClient.getSession();
      return data;
    },
  },
  defaultPreload: "intent",
  defaultErrorComponent: LoadError,
  defaultNotFoundComponent: NotFound,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
