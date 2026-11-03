import { button } from "@pulse/ui";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthCard } from "@/components/AuthCard";
import { TextField } from "@/components/TextField";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { authClient } from "@/lib/auth-client";
import { type FieldErrors, parseForm, signInSchema } from "@/lib/auth-schemas";

export function LoginPage({ redirectTo }: { redirectTo?: string | undefined }) {
  const navigate = useNavigate();
  const router = useRouter();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseForm(signInSchema, event.currentTarget);
    if (parsed.errors) return setErrors(parsed.errors);
    setErrors({});
    setBusy(true);
    const { error } = await authClient.signIn.email(parsed.data);
    setBusy(false);
    if (error) {
      toast.error("Couldn't sign you in", {
        description: "That email and password don't match an account.",
      });
      return;
    }
    await router.invalidate();
    const safe = redirectTo?.startsWith("/") && !redirectTo.startsWith("//");
    await navigate({ to: safe ? redirectTo : "/posts" });
  }

  return (
    <AuthCard
      footer={
        <>
          New to Pulse? <Link to="/signup">Create an account</Link>
        </>
      }
      subtitle="Welcome back."
      title="Sign in"
    >
      <form className="flex flex-col gap-4" noValidate onSubmit={onSubmit}>
        <TextField
          autoComplete="email"
          error={errors.email?.[0]}
          label="Email"
          name="email"
          type="email"
        />
        <TextField
          autoComplete="current-password"
          error={errors.password?.[0]}
          label="Password"
          name="password"
          type="password"
        />
        <button
          className={button({ variant: "primary", block: true })}
          disabled={busy}
          type="submit"
        >
          {busy ? <Spinner /> : "Sign in"}
        </button>
      </form>
    </AuthCard>
  );
}
