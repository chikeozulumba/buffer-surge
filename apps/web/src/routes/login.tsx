import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Form } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { type FieldErrors, parseForm, signInSchema } from "@/lib/auth-schemas";
import { AuthLayout } from "./auth-layout";

export function LoginPage({ redirectTo }: { redirectTo?: string | undefined }) {
  const navigate = useNavigate();
  const router = useRouter();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const parsed = parseForm(signInSchema, event.currentTarget);
    if (parsed.errors) return setErrors(parsed.errors);
    setErrors({});
    setLoading(true);
    const { error } = await authClient.signIn.email(parsed.data);
    setLoading(false);
    if (error) return setFormError("That email and password don't match an account.");
    await router.invalidate();
    await navigate({ to: redirectTo?.startsWith("/") ? redirectTo : "/posts" });
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Welcome back."
      footer={
        <>
          New to Pulse?{" "}
          <Link
            className="font-medium text-foreground underline-offset-4 hover:underline"
            to="/signup"
          >
            Create an account
          </Link>
        </>
      }
    >
      <Form className="flex flex-col gap-4" errors={errors} noValidate onSubmit={onSubmit}>
        {formError && (
          <Alert variant="error">
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}
        <Field className="w-full" name="email">
          <FieldLabel>Email</FieldLabel>
          <Input autoComplete="email" type="email" />
          <FieldError />
        </Field>
        <Field className="w-full" name="password">
          <FieldLabel>Password</FieldLabel>
          <Input autoComplete="current-password" type="password" />
          <FieldError />
        </Field>
        <Button className="mt-2 w-full" loading={loading} type="submit">
          Sign in
        </Button>
      </Form>
    </AuthLayout>
  );
}
