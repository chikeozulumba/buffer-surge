import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { AppShell } from "@/components/AppShell";
import { Toaster } from "@/components/ui/sonner";
import { authClient, type SessionData } from "@/lib/auth-client";
import { LoginPage } from "./routes/login";
import { PlaceholderPage, SettingsPage } from "./routes/placeholder";

type RouterContext = { getSession: () => Promise<SessionData | null> };

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <>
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
  component: () => <LoginPage mode="sign-up" />,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: z.object({ redirect: z.string().optional(), error: z.string().optional() }),
  beforeLoad: redirectIfSignedIn,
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
    return { session };
  },
  component: function App() {
    const { session } = appRoute.useRouteContext();
    const navigate = useNavigate();
    const router = useRouter();
    async function signOut() {
      await authClient.signOut();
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

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/posts" });
  },
});

const placeholder = (title: string, description: string) => () => (
  <PlaceholderPage description={description} title={title} />
);

const connectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connect",
  component: () => (
    <SettingsPage
      description={
        "Connected through Sign in with Buffer, with read-only access to your account and posts."
      }
    />
  ),
});
const postsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/posts",
  component: placeholder("Posts", "Drafts, scheduled and sent posts from Buffer will appear here."),
});
const postRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/posts/$id",
  component: placeholder("Post", "Forecast band, drivers, country map and best slots."),
});
const trendsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/trends",
  component: placeholder("Trends", "Trending searches by country, refreshed hourly."),
});
const exportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/exports",
  component: placeholder("Exports", "CSV and PDF exports of forecasts and results."),
});
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  component: () => (
    <SettingsPage description="Your name and email come from your Buffer account." />
  ),
});

const routeTree = rootRoute.addChildren([
  signupRoute,
  loginRoute,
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
