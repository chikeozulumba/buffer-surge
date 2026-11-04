import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { AuthCard } from "@/components/AuthCard";
import { BufferSignInButton, signInErrorMessage } from "@/components/BufferSignIn";
import { toast } from "@/components/ui/sonner";

const safePath = (p: string | undefined) =>
  p?.startsWith("/") && !p.startsWith("//") && !p.startsWith("/\\") ? p : "/posts";

export function LoginPage({
  redirectTo,
  error,
  mode = "sign-in",
}: {
  redirectTo?: string | undefined;
  error?: string | undefined;
  mode?: "sign-in" | "sign-up";
}) {
  const navigate = useNavigate();

  // Show a failed sign-in once, then drop ?error from the URL.
  useEffect(() => {
    if (!error) return;
    toast.error("Couldn't sign you in", {
      id: "sign-in-error",
      description: signInErrorMessage(error),
    });
    void navigate({
      to: "/login",
      search: (prev) => ({ ...prev, error: undefined }),
      replace: true,
    });
  }, [error, navigate]);

  return (
    <AuthCard
      footer="Forecast only reads your Buffer account and posts. It never posts or changes anything."
      subtitle={
        mode === "sign-up"
          ? "Use your Buffer account to get started. Forecast predicts how your posts will perform."
          : "Forecast how your Buffer posts will perform."
      }
      title={mode === "sign-up" ? "Create your Forecast account" : "Sign in to Forecast"}
    >
      <BufferSignInButton redirectTo={safePath(redirectTo)} />
    </AuthCard>
  );
}
