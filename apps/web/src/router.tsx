import { countryCode, countryName } from "@surge/shared/countries";
import { postStatusGroup } from "@surge/shared/posts";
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
import { ErrorAlert } from "@/components/ui";
import { Toaster } from "@/components/ui/sonner";
import { ApiError, api } from "@/lib/api";
import { authClient, type SessionData } from "@/lib/auth-client";
import { pageTitle, postTitle } from "@/lib/page-title";
import { clearPreferences, getPreferences } from "@/lib/preferences";
import { ExportsPage } from "./routes/exports";
import { LoginPage } from "./routes/login";
import { SettingsPage } from "./routes/placeholder";
import { PostPage } from "./routes/post";
import { loadPosts, PostsPage } from "./routes/posts";
import { TargetCountriesCard } from "./routes/settings";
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
  validateSearch: z.object({ redirect: z.string().optional(), error: z.string().optional() }),
  beforeLoad: redirectIfSignedIn,
  head: () => pageTitle("Sign in"),
  component: function Login() {
    const { redirect, error } = loginRoute.useSearch();
    return <LoginPage error={error} redirectTo={redirect} />;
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

const connectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connect",
  head: () => pageTitle("Buffer connection"),
  component: () => (
    <SettingsPage
      description={
        "Connected through Sign in with Buffer, with read-only access to your account and posts."
      }
    />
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

function LoadError() {
  return <ErrorAlert>Couldn't load this page. Check your connection and try again.</ErrorAlert>;
}

const postsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/posts",
  validateSearch: z.object({
    status: postStatusGroup.optional().catch(undefined),
    channel: z.uuid().optional().catch(undefined),
    post: z.uuid().optional().catch(undefined),
  }),
  // Selecting a post for the panel doesn't refetch the list.
  loaderDeps: ({ search }) => ({ status: search.status, channel: search.channel }),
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
  loader: ({ params, location }) =>
    authed(async () => {
      const [post, forecast, prefs] = await Promise.all([
        api.post(params.id),
        api.postForecast(params.id),
        getPreferences(),
      ]);
      return { post, forecast, recheck: prefs.recheck };
    }, location.href),
  errorComponent: function PostError({ error }) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <ErrorAlert>
          This post isn't in Forecast. It may belong to another account.{" "}
          <Link to="/posts">Back to posts</Link>
        </ErrorAlert>
      );
    }
    return <LoadError />;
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
    return <PostPage forecast={forecast} post={post} recheck={recheck} />;
  },
});
const trendsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/trends",
  validateSearch: z.object({ country: countryCode.optional().catch(undefined) }),
  loaderDeps: ({ search }) => search,
  // Trends are polled for target countries only: default to the first one.
  loader: ({ deps, context, location }) =>
    authed(() => api.trends(deps.country ?? context.targetCountries[0] ?? "US"), location.href),
  errorComponent: LoadError,
  head: ({ loaderData }) =>
    pageTitle(loaderData ? `Trends in ${countryName(loaderData.country)}` : "Trends"),
  component: function Trends() {
    return (
      <TrendsPage
        countries={trendsRoute.useRouteContext().targetCountries}
        data={trendsRoute.useLoaderData()}
      />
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
    postsRoute,
    postRoute,
    trendsRoute,
    exportsRoute,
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
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
