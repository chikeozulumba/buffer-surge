import { button } from "@pulse/ui";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthCard } from "@/components/AuthCard";
import { TextField } from "@/components/TextField";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { authClient } from "@/lib/auth-client";
import { type FieldErrors, parseForm, signUpSchema } from "@/lib/auth-schemas";

export function SignUpPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseForm(signUpSchema, event.currentTarget);
    if (parsed.errors) return setErrors(parsed.errors);
    setErrors({});
    setBusy(true);
    const { error } = await authClient.signUp.email(parsed.data);
    setBusy(false);
    if (error) {
      toast.error("Couldn't create your account", {
        description: error.message ?? "Something went wrong. Try again.",
      });
      return;
    }
    await router.invalidate();
    await navigate({ to: "/connect" });
  }

  return (
    <AuthCard
      footer={
        <>
          Already have an account? <Link to="/login">Sign in</Link>
        </>
      }
      subtitle="Forecast how your Buffer posts will perform."
      title="Create your account"
    >
      <form className="flex flex-col gap-4" noValidate onSubmit={onSubmit}>
        <TextField
          autoComplete="name"
          error={errors.name?.[0]}
          label="Full name"
          name="name"
          type="text"
        />
        <TextField
          autoComplete="email"
          error={errors.email?.[0]}
          label="Email"
          name="email"
          type="email"
        />
        <TextField
          autoComplete="new-password"
          error={errors.password?.[0]}
          hint="8 to 128 characters."
          label="Password"
          name="password"
          type="password"
        />
        <button
          className={button({ variant: "primary", block: true })}
          disabled={busy}
          type="submit"
        >
          {busy ? <Spinner /> : "Create account"}
        </button>
      </form>
    </AuthCard>
  );
}
